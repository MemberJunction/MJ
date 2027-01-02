/**
 * Generic, strictly linear O(n) RFC 5545 iCalendar (`.ics` / `text/calendar`) parser
 * normalizing VEVENT invites into `@memberjunction/inbox-core`'s `InboxMeetingInviteModel`.
 *
 * Security & performance guarantees:
 * - Zero backtracking regular expressions (CodeQL ReDoS-clean).
 * - Bounded input size (`MAX_ICS_INPUT_BYTES`) to prevent memory/CPU DoS on malicious payloads.
 * - Strict `https:` validation for all extracted join URLs via `ValidateSafeMeetingJoinUrl`.
 * - Ignores nested `VTIMEZONE` / `VALARM` blocks so alarm titles never overwrite event fields.
 */

import {
  DetectMeetingJoinProvider,
  ExtractMeetingJoinUrlFromText,
  InferMeetingResponseVerbFromSubject,
  ValidateSafeMeetingJoinUrl,
  type InboxMeetingAttendeeModel,
  type InboxMeetingAttendeeType,
  type InboxMeetingInviteModel,
  type InboxMeetingMessageType,
  type InboxMeetingOrganizerModel,
  type InboxMeetingResponseStatus,
  type InboxMeetingResponseVerb,
} from '@memberjunction/inbox-core';

/** Maximum `.ics` text size parsed in memory (512 KiB). */
export const MAX_ICS_INPUT_BYTES = 512 * 1024; // bounds memory and CPU when parsing untrusted .ics attachments

const DEFAULT_TIMED_DURATION_MS = 30 * 60 * 1000; // 30-minute RFC fallback when DTEND and DURATION are absent
const MS_PER_DAY = 24 * 60 * 60 * 1000; // milliseconds in one calendar day for all-day DTEND fallback

/** Comprehensive CLDR Windows timezone names mapped to canonical IANA identifiers. */
const WINDOWS_TO_IANA_TIMEZONE: Readonly<Record<string, string>> = {
  utc: 'UTC',
  'coordinated universal time': 'UTC',
  'dateline standard time': 'Etc/GMT+12',
  'utc-11': 'Etc/GMT+11',
  'aleutian standard time': 'America/Adak',
  'hawaiian standard time': 'Pacific/Honolulu',
  'marquesas standard time': 'Pacific/Marquesas',
  'alaskan standard time': 'America/Anchorage',
  'utc-09': 'Etc/GMT+9',
  'pacific standard time (mexico)': 'America/Tijuana',
  'utc-08': 'Etc/GMT+8',
  'pacific standard time': 'America/Los_Angeles',
  'us mountain standard time': 'America/Phoenix',
  'mountain standard time (mexico)': 'America/Mazatlan',
  'mountain standard time': 'America/Denver',
  'yukon standard time': 'America/Whitehorse',
  'central america standard time': 'America/Guatemala',
  'central standard time': 'America/Chicago',
  'easter island standard time': 'Pacific/Easter',
  'central standard time (mexico)': 'America/Mexico_City',
  'canada central standard time': 'America/Regina',
  'sa pacific standard time': 'America/Bogota',
  'eastern standard time (mexico)': 'America/Cancun',
  'eastern standard time': 'America/New_York',
  'haiti standard time': 'America/Port-au-Prince',
  'cuba standard time': 'America/Havana',
  'us eastern standard time': 'America/Indiana/Indianapolis',
  'turks and caicos standard time': 'America/Grand_Turk',
  'paraguay standard time': 'America/Asuncion',
  'atlantic standard time': 'America/Halifax',
  'venezuela standard time': 'America/Caracas',
  'central brazilian standard time': 'America/Cuiaba',
  'sa western standard time': 'America/La_Paz',
  'pacific sa standard time': 'America/Santiago',
  'newfoundland standard time': 'America/St_Johns',
  'tocantins standard time': 'America/Araguaina',
  'e. south america standard time': 'America/Sao_Paulo',
  'sa eastern standard time': 'America/Cayenne',
  'argentina standard time': 'America/Buenos_Aires',
  'greenland standard time': 'America/Godthab',
  'montevideo standard time': 'America/Montevideo',
  'magallanes standard time': 'America/Punta_Arenas',
  'saint pierre standard time': 'America/Miquelon',
  'bahia standard time': 'America/Bahia',
  'utc-02': 'Etc/GMT+2',
  'azores standard time': 'Atlantic/Azores',
  'cape verde standard time': 'Atlantic/Cape_Verde',
  'gmt standard time': 'Europe/London',
  'greenwich standard time': 'Atlantic/Reykjavik',
  'sao tome standard time': 'Africa/Sao_Tome',
  'morocco standard time': 'Africa/Casablanca',
  'w. europe standard time': 'Europe/Berlin',
  'central europe standard time': 'Europe/Budapest',
  'romance standard time': 'Europe/Paris',
  'central european standard time': 'Europe/Warsaw',
  'w. central africa standard time': 'Africa/Lagos',
  'jordan standard time': 'Asia/Amman',
  'gtb standard time': 'Europe/Bucharest',
  'middle east standard time': 'Asia/Beirut',
  'egypt standard time': 'Africa/Cairo',
  'e. europe standard time': 'Europe/Chisinau',
  'syria standard time': 'Asia/Damascus',
  'west bank standard time': 'Asia/Hebron',
  'south africa standard time': 'Africa/Johannesburg',
  'fle standard time': 'Europe/Kiev',
  'israel standard time': 'Asia/Jerusalem',
  'south sudan standard time': 'Africa/Juba',
  'kaliningrad standard time': 'Europe/Kaliningrad',
  'sudan standard time': 'Africa/Khartoum',
  'libya standard time': 'Africa/Tripoli',
  'namibia standard time': 'Africa/Windhoek',
  'arabic standard time': 'Asia/Baghdad',
  'turkey standard time': 'Europe/Istanbul',
  'arab standard time': 'Asia/Riyadh',
  'belarus standard time': 'Europe/Minsk',
  'russian standard time': 'Europe/Moscow',
  'e. africa standard time': 'Africa/Nairobi',
  'volgograd standard time': 'Europe/Volgograd',
  'iran standard time': 'Asia/Tehran',
  'arabian standard time': 'Asia/Dubai',
  'astrakhan standard time': 'Europe/Astrakhan',
  'azerbaijan standard time': 'Asia/Baku',
  'russia time zone 3': 'Europe/Samara',
  'mauritius standard time': 'Indian/Mauritius',
  'saratov standard time': 'Europe/Saratov',
  'georgian standard time': 'Asia/Tbilisi',
  'caucasus standard time': 'Asia/Yerevan',
  'afghanistan standard time': 'Asia/Kabul',
  'west asia standard time': 'Asia/Tashkent',
  'ekaterinburg standard time': 'Asia/Yekaterinburg',
  'pakistan standard time': 'Asia/Karachi',
  'qyzylorda standard time': 'Asia/Qyzylorda',
  'india standard time': 'Asia/Kolkata',
  'sri lanka standard time': 'Asia/Colombo',
  'nepal standard time': 'Asia/Katmandu',
  'central asia standard time': 'Asia/Almaty',
  'bangladesh standard time': 'Asia/Dhaka',
  'omsk standard time': 'Asia/Omsk',
  'myanmar standard time': 'Asia/Rangoon',
  'se asia standard time': 'Asia/Bangkok',
  'altai standard time': 'Asia/Barnaul',
  'w. mongolia standard time': 'Asia/Hovd',
  'north asia standard time': 'Asia/Krasnoyarsk',
  'n. central asia standard time': 'Asia/Novosibirsk',
  'tomsk standard time': 'Asia/Tomsk',
  'china standard time': 'Asia/Shanghai',
  'north asia east standard time': 'Asia/Irkutsk',
  'singapore standard time': 'Asia/Singapore',
  'w. australia standard time': 'Australia/Perth',
  'taipei standard time': 'Asia/Taipei',
  'ulaanbaatar standard time': 'Asia/Ulaanbaatar',
  'aus central w. standard time': 'Australia/Eucla',
  'transbaikal standard time': 'Asia/Chita',
  'tokyo standard time': 'Asia/Tokyo',
  'north korea standard time': 'Asia/Pyongyang',
  'korea standard time': 'Asia/Seoul',
  'yakutsk standard time': 'Asia/Yakutsk',
  'cen. australia standard time': 'Australia/Adelaide',
  'aus central standard time': 'Australia/Darwin',
  'e. australia standard time': 'Australia/Brisbane',
  'aus eastern standard time': 'Australia/Sydney',
  'west pacific standard time': 'Pacific/Port_Moresby',
  'tasmania standard time': 'Australia/Hobart',
  'vladivostok standard time': 'Asia/Vladivostok',
  'lord howe standard time': 'Australia/Lord_Howe',
  'bougainville standard time': 'Pacific/Bougainville',
  'russia time zone 10': 'Asia/Srednekolymsk',
  'magadan standard time': 'Asia/Magadan',
  'norfolk standard time': 'Pacific/Norfolk',
  'sakhalin standard time': 'Asia/Sakhalin',
  'central pacific standard time': 'Pacific/Guadalcanal',
  'russia time zone 11': 'Asia/Kamchatka',
  'new zealand standard time': 'Pacific/Auckland',
  'utc+12': 'Etc/GMT-12',
  'fiji standard time': 'Pacific/Fiji',
  'chatham islands standard time': 'Pacific/Chatham',
  'utc+13': 'Etc/GMT-13',
  'tonga standard time': 'Pacific/Tongatapu',
  'samoa standard time': 'Pacific/Apia',
  'line islands standard time': 'Pacific/Kiritimati',
};

const ICS_DAY_LABELS: Readonly<Record<string, string>> = {
  SU: 'Sunday',
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
};

/** Options passed into {@link ParseIcsCalendarInvite}. */
export interface ParseIcsCalendarInviteOptions {
  /** Signed-in mailbox address used to resolve `MyResponseStatus` from organizer/attendees. */
  SelfEmail?: string | null;
  /** Optional provider calendar event ID when known alongside an `.ics` payload. */
  EventID?: string | null;
  /** True only when the owning channel provider supports live RSVP submission for this invite. */
  CanRespond?: boolean;
  /** Optional email sender address for attributing the responder on `METHOD:REPLY` responses. */
  SenderEmail?: string | null;
  /** Optional email sender display name for attributing the responder on `METHOD:REPLY` responses. */
  SenderName?: string | null;
  /** Optional email subject used as a fallback for inferring response verbs on `METHOD:REPLY`. */
  FallbackSubject?: string | null;
}

interface ParsedIcsProperty {
  Name: string;
  Params: Record<string, string>;
  Value: string;
}

interface ParsedIcsDateTime {
  ISO: string;
  IsAllDay: boolean;
  TimeZone?: string;
  IsFloating?: boolean;
}

interface VTimeZoneOffsetEntry {
  StandardOffsetMs?: number;
  DaylightOffsetMs?: number;
}

/**
 * Resolve either an IANA timezone name (`America/Chicago`) or a Microsoft Windows timezone
 * display identifier (`Central Standard Time`) to a validated IANA timezone string.
 */
export function ResolveWindowsOrIanaTimeZone(rawTz: string | null | undefined): string | undefined {
  if (!rawTz) return undefined;
  const cleaned = rawTz.trim().replace(/^["']|["']$/g, '').trim();
  if (!cleaned) return undefined;
  const mapped = WINDOWS_TO_IANA_TIMEZONE[cleaned.toLowerCase()];
  const candidate = mapped ?? cleaned;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return undefined;
  }
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const read = (type: string): number => {
    const raw = parts.find((p) => p.type === type)?.value ?? '0';
    return Number.parseInt(raw, 10);
  };
  const hour = read('hour') === 24 ? 0 : read('hour');
  const asUtc = Date.UTC(read('year'), read('month') - 1, read('day'), hour, read('minute'), read('second'));
  return asUtc - utcMs;
}

/**
 * Convert wall-clock date/time components in a validated IANA timezone into a UTC ISO-8601
 * string using a DST-safe two-pass `Intl.DateTimeFormat` offset calculation.
 */
export function ConvertLocalWallTimeToUtcIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string | undefined,
): string {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!timeZone || timeZone === 'UTC') {
    return new Date(wallAsUtc).toISOString();
  }
  try {
    const offset1 = getTimeZoneOffsetMs(wallAsUtc, timeZone);
    const estimate1 = wallAsUtc - offset1;
    const offset2 = getTimeZoneOffsetMs(estimate1, timeZone);
    return new Date(wallAsUtc - offset2).toISOString();
  } catch {
    return new Date(wallAsUtc).toISOString();
  }
}

function unfoldIcsLines(rawIcs: string): string[] {
  const bounded = rawIcs.length > MAX_ICS_INPUT_BYTES ? rawIcs.slice(0, MAX_ICS_INPUT_BYTES) : rawIcs;
  const rawLines = bounded.split(/\r\n|\n|\r/);
  const unfolded: string[] = [];
  for (const line of rawLines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      unfolded.push(line);
    }
  }
  return unfolded;
}

function parseIcsPropertyLine(line: string): ParsedIcsProperty | null {
  let inQuotes = false;
  let colonIdx = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ':' && !inQuotes) {
      colonIdx = i;
      break;
    }
  }
  if (colonIdx <= 0) return null;

  const headerPart = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);
  const segments = splitUnquoted(headerPart, ';');
  const name = (segments[0] ?? '').trim().toUpperCase();
  if (!name) return null;

  const params: Record<string, string> = {};
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i]!;
    const eqIdx = seg.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = seg.slice(0, eqIdx).trim().toUpperCase();
    const rawVal = seg.slice(eqIdx + 1).trim();
    params[key] = stripOuterQuotes(rawVal);
  }
  return { Name: name, Params: params, Value: value };
}

function splitUnquoted(input: string, delimiter: string): string[] {
  const out: string[] = [];
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      out.push(input.slice(start, i));
      start = i + 1;
    }
  }
  out.push(input.slice(start));
  return out;
}

function stripOuterQuotes(val: string): string {
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    return val.slice(1, -1);
  }
  return val;
}

function unescapeIcsText(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === '\\' && i + 1 < value.length) {
      const next = value[i + 1]!;
      if (next === 'n' || next === 'N') {
        out += '\n';
        i++;
        continue;
      }
      if (next === ',' || next === ';' || next === '\\') {
        out += next;
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function isDigits(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function parseIcsUtcOffsetMs(rawOffset: string | undefined): number | null {
  if (!rawOffset) return null;
  const s = rawOffset.trim();
  if (s.length !== 5 && s.length !== 7) return null;
  const signChar = s[0];
  if (signChar !== '+' && signChar !== '-') return null;
  const digits = s.slice(1);
  if (!isDigits(digits)) return null;
  const hours = Number.parseInt(digits.slice(0, 2), 10);
  const minutes = Number.parseInt(digits.slice(2, 4), 10);
  const seconds = digits.length === 6 ? Number.parseInt(digits.slice(4, 6), 10) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const sign = signChar === '-' ? -1 : 1;
  return sign * (hours * 3_600_000 + minutes * 60_000 + seconds * 1000);
}

function normalizeTzidKey(rawTzid: string | undefined): string {
  if (!rawTzid) return '';
  return rawTzid.trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
}

function collectVTimeZoneOffsets(lines: ReadonlyArray<string>): Map<string, VTimeZoneOffsetEntry> {
  const offsets = new Map<string, VTimeZoneOffsetEntry>();
  let inVTimeZone = false;
  let subBlock: 'NONE' | 'STANDARD' | 'DAYLIGHT' = 'NONE';
  let currentTzid = '';
  let currentEntry: VTimeZoneOffsetEntry = {};

  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VTIMEZONE') {
      inVTimeZone = true;
      subBlock = 'NONE';
      currentTzid = '';
      currentEntry = {};
      continue;
    }
    if (upper === 'END:VTIMEZONE') {
      if (inVTimeZone && currentTzid) {
        offsets.set(currentTzid, currentEntry);
      }
      inVTimeZone = false;
      subBlock = 'NONE';
      continue;
    }
    if (!inVTimeZone) continue;

    if (upper === 'BEGIN:STANDARD') {
      subBlock = 'STANDARD';
      continue;
    }
    if (upper === 'BEGIN:DAYLIGHT') {
      subBlock = 'DAYLIGHT';
      continue;
    }
    if (upper === 'END:STANDARD' || upper === 'END:DAYLIGHT') {
      subBlock = 'NONE';
      continue;
    }

    const prop = parseIcsPropertyLine(line);
    if (!prop) continue;
    if (subBlock === 'NONE' && prop.Name === 'TZID') {
      currentTzid = normalizeTzidKey(prop.Value);
    } else if (prop.Name === 'TZOFFSETTO') {
      const offsetMs = parseIcsUtcOffsetMs(prop.Value);
      if (offsetMs !== null) {
        if (subBlock === 'STANDARD' && currentEntry.StandardOffsetMs === undefined) {
          currentEntry.StandardOffsetMs = offsetMs;
        } else if (subBlock === 'DAYLIGHT' && currentEntry.DaylightOffsetMs === undefined) {
          currentEntry.DaylightOffsetMs = offsetMs;
        }
      }
    }
  }
  return offsets;
}

function parseIcsDateTime(
  value: string,
  params: Record<string, string>,
  vtzOffsets: ReadonlyMap<string, VTimeZoneOffsetEntry>,
): ParsedIcsDateTime | null {
  const trimmed = value.trim();
  const rawTzid = params['TZID'];
  const tzParam = ResolveWindowsOrIanaTimeZone(rawTzid);
  const isDateParam = (params['VALUE'] ?? '').toUpperCase() === 'DATE';

  if (trimmed.length === 8 && isDigits(trimmed)) {
    const y = trimmed.slice(0, 4);
    const m = trimmed.slice(4, 6);
    const d = trimmed.slice(6, 8);
    return { ISO: `${y}-${m}-${d}`, IsAllDay: true, ...(tzParam ? { TimeZone: tzParam } : {}) };
  }

  if (trimmed.length >= 15 && trimmed[8] === 'T') {
    const datePart = trimmed.slice(0, 8);
    const timePart = trimmed.slice(9, 15);
    if (!isDigits(datePart) || !isDigits(timePart)) return null;
    const year = Number.parseInt(datePart.slice(0, 4), 10);
    const month = Number.parseInt(datePart.slice(4, 6), 10);
    const day = Number.parseInt(datePart.slice(6, 8), 10);
    const hour = Number.parseInt(timePart.slice(0, 2), 10);
    const minute = Number.parseInt(timePart.slice(2, 4), 10);
    const second = Number.parseInt(timePart.slice(4, 6), 10);

    if (isDateParam) {
      return {
        ISO: `${datePart.slice(0, 4)}-${datePart.slice(4, 6)}-${datePart.slice(6, 8)}`,
        IsAllDay: true,
        ...(tzParam ? { TimeZone: tzParam } : {}),
      };
    }

    const isUtc = trimmed.endsWith('Z') || trimmed.endsWith('z');
    if (isUtc) {
      return {
        ISO: new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString(),
        IsAllDay: false,
        TimeZone: 'UTC',
      };
    }
    if (tzParam) {
      return {
        ISO: ConvertLocalWallTimeToUtcIso(year, month, day, hour, minute, second, tzParam),
        IsAllDay: false,
        TimeZone: tzParam,
      };
    }
    const vtzKey = normalizeTzidKey(rawTzid);
    if (vtzKey) {
      const vtzEntry = vtzOffsets.get(vtzKey);
      const fallbackOffsetMs = vtzEntry?.StandardOffsetMs ?? vtzEntry?.DaylightOffsetMs;
      if (fallbackOffsetMs !== undefined) {
        const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
        return {
          ISO: new Date(wallAsUtc - fallbackOffsetMs).toISOString(),
          IsAllDay: false,
        };
      }
    }
    // Floating local timestamp (RFC 5545 §3.3.5) — emit ISO local format without 'Z'.
    return {
      ISO: `${datePart.slice(0, 4)}-${datePart.slice(4, 6)}-${datePart.slice(6, 8)}T${timePart.slice(0, 2)}:${timePart.slice(2, 4)}:${timePart.slice(4, 6)}`,
      IsAllDay: false,
      IsFloating: true,
    };
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    return {
      ISO: new Date(parsedMs).toISOString(),
      IsAllDay: isDateParam,
      ...(tzParam ? { TimeZone: tzParam } : {}),
    };
  }
  return null;
}

function parseIcsDurationMs(rawDuration: string): number | null {
  const s = rawDuration.trim().toUpperCase();
  if (!s) return null;
  let idx = 0;
  let sign = 1;
  if (s[idx] === '+') idx++;
  else if (s[idx] === '-') {
    sign = -1;
    idx++;
  }
  if (s[idx] !== 'P') return null;
  idx++;

  let inTime = false;
  let totalMs = 0;
  let numStart = -1;
  let foundUnit = false;

  for (; idx < s.length; idx++) {
    const ch = s[idx]!;
    if (ch === 'T') {
      inTime = true;
      numStart = -1;
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      if (numStart === -1) numStart = idx;
      continue;
    }
    if (numStart === -1) return null;
    const amount = Number.parseInt(s.slice(numStart, idx), 10);
    numStart = -1;
    foundUnit = true;
    if (ch === 'W') totalMs += amount * 7 * MS_PER_DAY;
    else if (ch === 'D') totalMs += amount * MS_PER_DAY;
    else if (ch === 'H' && inTime) totalMs += amount * 3_600_000;
    else if (ch === 'M' && inTime) totalMs += amount * 60_000;
    else if (ch === 'S' && inTime) totalMs += amount * 1000;
    else return null;
  }

  return foundUnit && totalMs > 0 ? sign * totalMs : null;
}

function extractMailtoAddress(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith('mailto:')) {
    return trimmed.slice(7).trim();
  }
  return trimmed;
}

function mapIcsPartStat(raw: string | undefined): InboxMeetingResponseStatus {
  switch ((raw ?? '').trim().toUpperCase()) {
    case 'ACCEPTED':
      return 'Accepted';
    case 'TENTATIVE':
      return 'Tentative';
    case 'DECLINED':
      return 'Declined';
    case 'NEEDS-ACTION':
    default:
      return 'NotResponded';
  }
}

function mapIcsAttendeeType(params: Record<string, string>): InboxMeetingAttendeeType {
  const cuType = (params['CUTYPE'] ?? '').toUpperCase();
  if (cuType === 'RESOURCE' || cuType === 'ROOM') return 'Resource';
  const role = (params['ROLE'] ?? '').toUpperCase();
  if (role === 'OPT-PARTICIPANT' || role === 'NON-PARTICIPANT') return 'Optional';
  return 'Required';
}

function parseByDayLabels(rawByDay: string): string[] {
  const codes = rawByDay.split(',').map((t) => t.trim().toUpperCase()).filter(Boolean);
  const out: string[] = [];
  for (const token of codes) {
    const suffix = token.length >= 2 ? token.slice(-2) : token;
    const label = ICS_DAY_LABELS[suffix];
    if (label && !out.includes(label)) {
      out.push(label);
    }
  }
  return out;
}

/**
 * Format an RFC 5545 `RRULE` value into a concise human-readable recurrence summary
 * (e.g., `"Every Monday"`, `"Every weekday"`, `"Every 2 weeks on Tuesday"`, `"Monthly"`).
 */
export function FormatIcsRruleSummary(rrule: string): string | undefined {
  const trimmed = rrule.trim();
  if (!trimmed) return undefined;
  const map: Record<string, string> = {};
  for (const part of trimmed.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    map[part.slice(0, eq).trim().toUpperCase()] = part.slice(eq + 1).trim().toUpperCase();
  }
  const freq = map['FREQ'];
  if (!freq) return undefined;
  const intervalRaw = map['INTERVAL'] ? Number.parseInt(map['INTERVAL'], 10) : 1;
  const interval = Number.isFinite(intervalRaw) && intervalRaw > 1 ? intervalRaw : 1;
  const days = map['BYDAY'] ? parseByDayLabels(map['BYDAY']) : [];

  if (freq === 'DAILY') {
    return interval === 1 ? 'Daily' : `Every ${interval} days`;
  }
  if (freq === 'WEEKLY') {
    const isWeekdays =
      interval === 1 &&
      days.length === 5 &&
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].every((d) => days.includes(d));
    if (isWeekdays) return 'Every weekday';
    if (interval === 1 && days.length > 0) {
      return `Every ${days.join(', ')}`;
    }
    if (interval > 1 && days.length > 0) {
      return `Every ${interval} weeks on ${days.join(', ')}`;
    }
    return interval === 1 ? 'Weekly' : `Every ${interval} weeks`;
  }
  if (freq === 'MONTHLY') {
    return interval === 1 ? 'Monthly' : `Every ${interval} months`;
  }
  if (freq === 'YEARLY') {
    return interval === 1 ? 'Yearly' : `Every ${interval} years`;
  }
  return undefined;
}

function computeFallbackEndIso(start: ParsedIcsDateTime, durationRaw: string | null): string {
  const durationMs = durationRaw ? parseIcsDurationMs(durationRaw) : null;
  if (start.IsAllDay) {
    const startMs = Date.parse(`${start.ISO}T00:00:00Z`);
    if (Number.isFinite(startMs)) {
      const addMs = durationMs && durationMs >= MS_PER_DAY ? durationMs : MS_PER_DAY;
      return new Date(startMs + addMs).toISOString().slice(0, 10);
    }
    return start.ISO;
  }
  if (start.IsFloating) {
    // Keep floating wall-clock arithmetic independent of the server's local timezone.
    const wallUtcMs = Date.parse(`${start.ISO}Z`);
    if (Number.isFinite(wallUtcMs)) {
      return new Date(wallUtcMs + (durationMs ?? DEFAULT_TIMED_DURATION_MS)).toISOString().slice(0, 19);
    }
    return start.ISO;
  }
  const startMs = Date.parse(start.ISO);
  if (Number.isFinite(startMs)) {
    return new Date(startMs + (durationMs ?? DEFAULT_TIMED_DURATION_MS)).toISOString();
  }
  return start.ISO;
}

function resolveIcsMessageType(method: string, status: string, sequence: number): InboxMeetingMessageType {
  if (method === 'CANCEL' || status === 'CANCELLED') return 'Cancellation';
  if (method === 'REPLY') return 'Response';
  if (sequence > 0) return 'Update';
  return 'Request';
}

function resolveIcsMyResponseStatus(
  selfEmail: string | null | undefined,
  organizer: InboxMeetingOrganizerModel | undefined,
  attendees: ReadonlyArray<InboxMeetingAttendeeModel>,
): InboxMeetingResponseStatus {
  const selfLower = (selfEmail ?? '').trim().toLowerCase();
  if (!selfLower) return 'NotResponded';
  if (organizer && organizer.Email.trim().toLowerCase() === selfLower) {
    return 'Organizer';
  }
  const match = attendees.find((a) => a.Email.trim().toLowerCase() === selfLower);
  return match?.ResponseStatus ?? 'NotResponded';
}

interface RawVEventFields {
  Method: string;
  Uid?: string;
  Summary?: string;
  DtStart?: ParsedIcsDateTime;
  DtEnd?: ParsedIcsDateTime;
  Duration?: string;
  Location?: string;
  Description?: string;
  Rrule?: string;
  Status: string;
  Sequence: number;
  ExplicitJoinUrl?: string;
  Organizer?: InboxMeetingOrganizerModel;
  Attendees: InboxMeetingAttendeeModel[];
}

function scanFirstVEvent(
  lines: ReadonlyArray<string>,
  vtzOffsets: ReadonlyMap<string, VTimeZoneOffsetEntry>,
): RawVEventFields | null {
  const fields: RawVEventFields = {
    Method: '',
    Status: '',
    Sequence: 0,
    Attendees: [],
  };
  let inVEvent = false;
  let foundVEvent = false;
  let nestedDepth = 0;
  let inSkippedRootBlock = false;
  const seenAttendees = new Set<string>();

  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      if (!foundVEvent) {
        inVEvent = true;
        foundVEvent = true;
        nestedDepth = 0;
      }
      continue;
    }
    if (upper === 'END:VEVENT') {
      if (inVEvent) {
        inVEvent = false;
        break;
      }
      continue;
    }
    if (!inVEvent) {
      if (upper === 'BEGIN:VTIMEZONE' || upper === 'BEGIN:VTODO' || upper === 'BEGIN:VJOURNAL') {
        inSkippedRootBlock = true;
        continue;
      }
      if (upper === 'END:VTIMEZONE' || upper === 'END:VTODO' || upper === 'END:VJOURNAL') {
        inSkippedRootBlock = false;
        continue;
      }
      if (!inSkippedRootBlock) {
        const prop = parseIcsPropertyLine(line);
        if (prop && prop.Name === 'METHOD') {
          fields.Method = prop.Value.trim().toUpperCase();
        }
      }
      continue;
    }

    if (upper.startsWith('BEGIN:')) {
      nestedDepth++;
      continue;
    }
    if (upper.startsWith('END:')) {
      if (nestedDepth > 0) nestedDepth--;
      continue;
    }
    if (nestedDepth > 0) continue;

    applyVEventProperty(fields, line, seenAttendees, vtzOffsets);
  }

  return foundVEvent ? fields : null;
}

function applyVEventProperty(
  fields: RawVEventFields,
  line: string,
  seenAttendees: Set<string>,
  vtzOffsets: ReadonlyMap<string, VTimeZoneOffsetEntry>,
): void {
  const prop = parseIcsPropertyLine(line);
  if (!prop) return;

  switch (prop.Name) {
    case 'UID':
      fields.Uid = prop.Value.trim() || undefined;
      break;
    case 'SUMMARY':
      fields.Summary = unescapeIcsText(prop.Value).trim() || undefined;
      break;
    case 'DTSTART':
      fields.DtStart = parseIcsDateTime(prop.Value, prop.Params, vtzOffsets) ?? undefined;
      break;
    case 'DTEND':
      fields.DtEnd = parseIcsDateTime(prop.Value, prop.Params, vtzOffsets) ?? undefined;
      break;
    case 'DURATION':
      fields.Duration = prop.Value.trim() || undefined;
      break;
    case 'LOCATION':
      fields.Location = unescapeIcsText(prop.Value).trim() || undefined;
      break;
    case 'DESCRIPTION':
      fields.Description = unescapeIcsText(prop.Value) || undefined;
      break;
    case 'RRULE':
      fields.Rrule = prop.Value.trim() || undefined;
      break;
    case 'STATUS':
      fields.Status = prop.Value.trim().toUpperCase();
      break;
    case 'SEQUENCE': {
      const seq = Number.parseInt(prop.Value.trim(), 10);
      if (Number.isFinite(seq) && seq >= 0) fields.Sequence = seq;
      break;
    }
    case 'X-MICROSOFT-SKYPETEAMSMEETINGURL':
    case 'X-GOOGLE-CONFERENCE':
    case 'CONFERENCE': {
      if (!fields.ExplicitJoinUrl) {
        const safe = ValidateSafeMeetingJoinUrl(unescapeIcsText(prop.Value));
        if (safe) fields.ExplicitJoinUrl = safe;
      }
      break;
    }
    case 'ORGANIZER': {
      const email = extractMailtoAddress(prop.Value);
      const cn = prop.Params['CN'] ? unescapeIcsText(prop.Params['CN']).trim() : '';
      if (email || cn) {
        fields.Organizer = { ...(cn ? { Name: cn } : {}), Email: email || cn };
      }
      break;
    }
    case 'ATTENDEE': {
      const email = extractMailtoAddress(prop.Value);
      const cn = prop.Params['CN'] ? unescapeIcsText(prop.Params['CN']).trim() : '';
      if (!email && !cn) break;
      const key = (email || cn).toLowerCase();
      if (seenAttendees.has(key)) break;
      seenAttendees.add(key);
      fields.Attendees.push({
        ...(cn ? { Name: cn } : {}),
        Email: email || cn,
        Type: mapIcsAttendeeType(prop.Params),
        ResponseStatus: mapIcsPartStat(prop.Params['PARTSTAT']),
      });
      break;
    }
  }
}

function mapResponseStatusToVerb(
  status: InboxMeetingResponseStatus | undefined,
): InboxMeetingResponseVerb | undefined {
  if (status === 'Accepted' || status === 'Tentative' || status === 'Declined') {
    return status;
  }
  return undefined;
}

function resolveIcsResponseDetails(
  fields: RawVEventFields,
  options: ParseIcsCalendarInviteOptions,
): { Responder?: InboxMeetingOrganizerModel; ResponseVerb?: InboxMeetingResponseVerb } {
  const senderLower = (options.SenderEmail ?? '').trim().toLowerCase();
  const selfLower = (options.SelfEmail ?? '').trim().toLowerCase();
  let matchedAttendee: InboxMeetingAttendeeModel | undefined;

  if (senderLower) {
    matchedAttendee = fields.Attendees.find((a) => a.Email.trim().toLowerCase() === senderLower);
  }
  if (!matchedAttendee && fields.Attendees.length === 1) {
    matchedAttendee = fields.Attendees[0];
  }
  if (!matchedAttendee) {
    matchedAttendee = fields.Attendees.find(
      (a) =>
        mapResponseStatusToVerb(a.ResponseStatus) !== undefined &&
        (!selfLower || a.Email.trim().toLowerCase() !== selfLower),
    );
  }

  const responder: InboxMeetingOrganizerModel | undefined = matchedAttendee
    ? { ...(matchedAttendee.Name ? { Name: matchedAttendee.Name } : {}), Email: matchedAttendee.Email }
    : options.SenderEmail?.trim() || options.SenderName?.trim()
      ? {
          ...(options.SenderName?.trim() ? { Name: options.SenderName.trim() } : {}),
          Email: options.SenderEmail?.trim() || options.SenderName!.trim(),
        }
      : undefined;

  const responseVerb =
    mapResponseStatusToVerb(matchedAttendee?.ResponseStatus) ??
    InferMeetingResponseVerbFromSubject(options.FallbackSubject ?? fields.Summary);

  return {
    ...(responder ? { Responder: responder } : {}),
    ...(responseVerb ? { ResponseVerb: responseVerb } : {}),
  };
}

/**
 * Parse an RFC 5545 `.ics` / `text/calendar` payload into a normalized {@link InboxMeetingInviteModel}.
 * Returns `null` when the payload contains no valid `VEVENT` with a `DTSTART`.
 */
export function ParseIcsCalendarInvite(
  rawIcs: string | null | undefined,
  options: ParseIcsCalendarInviteOptions = {},
): InboxMeetingInviteModel | null {
  if (!rawIcs || !rawIcs.includes('VEVENT')) {
    return null;
  }
  const lines = unfoldIcsLines(rawIcs);
  const vtzOffsets = collectVTimeZoneOffsets(lines);
  const fields = scanFirstVEvent(lines, vtzOffsets);
  if (!fields || !fields.DtStart) {
    return null;
  }

  const startIso = fields.DtStart.ISO;
  const endIso = fields.DtEnd?.ISO ?? computeFallbackEndIso(fields.DtStart, fields.Duration ?? null);
  const timeZone = fields.DtStart.TimeZone ?? fields.DtEnd?.TimeZone;
  const recurrenceSummary = fields.Rrule ? FormatIcsRruleSummary(fields.Rrule) : undefined;

  const fallbackJoin =
    ExtractMeetingJoinUrlFromText(fields.Location) ?? ExtractMeetingJoinUrlFromText(fields.Description);
  const joinUrl = fields.ExplicitJoinUrl ?? fallbackJoin?.JoinUrl;
  const joinProvider = joinUrl ? DetectMeetingJoinProvider(joinUrl) : undefined;

  const meetingMessageType = resolveIcsMessageType(fields.Method, fields.Status, fields.Sequence);
  const responseDetails =
    meetingMessageType === 'Response' ? resolveIcsResponseDetails(fields, options) : {};
  // Never attribute the responder as the meeting's Organizer on METHOD:REPLY payloads
  const organizer =
    meetingMessageType === 'Response' &&
    fields.Organizer &&
    responseDetails.Responder &&
    fields.Organizer.Email.trim().toLowerCase() === responseDetails.Responder.Email.trim().toLowerCase()
      ? undefined
      : fields.Organizer;
  const myResponseStatus = resolveIcsMyResponseStatus(
    options.SelfEmail,
    organizer,
    fields.Attendees,
  );
  const eventId = options.EventID?.trim() || undefined;
  const canRespond =
    Boolean(options.CanRespond && eventId) &&
    meetingMessageType !== 'Cancellation' &&
    meetingMessageType !== 'Response' &&
    myResponseStatus !== 'Organizer';

  return {
    ...(eventId ? { EventID: eventId } : {}),
    ...(fields.Uid ? { UID: fields.Uid } : {}),
    Title: fields.Summary || '(No Subject)',
    StartISO: startIso,
    EndISO: endIso,
    ...(timeZone ? { TimeZone: timeZone } : {}),
    ...(fields.DtStart.IsAllDay ? { IsAllDay: true } : {}),
    ...(recurrenceSummary ? { RecurrenceSummary: recurrenceSummary } : {}),
    ...(fields.Location ? { Location: fields.Location } : {}),
    ...(joinUrl ? { JoinUrl: joinUrl } : {}),
    ...(joinProvider ? { JoinProvider: joinProvider } : {}),
    ...(organizer ? { Organizer: organizer } : {}),
    ...(responseDetails.Responder ? { Responder: responseDetails.Responder } : {}),
    ...(responseDetails.ResponseVerb ? { ResponseVerb: responseDetails.ResponseVerb } : {}),
    Attendees: fields.Attendees,
    MyResponseStatus: myResponseStatus,
    MeetingMessageType: meetingMessageType,
    CanRespond: canRespond,
  };
}
