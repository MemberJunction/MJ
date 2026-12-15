/**
 * RFC-5545 compliant iCalendar (`.ics`) builder for MJ Meet invitations and cancellations.
 *
 * Guarantees:
 * - CRLF (`\r\n`) line endings throughout
 * - 75-octet UTF-8 line folding (`\r\n ` continuation) without splitting multibyte UTF-8 characters
 * - RFC-5545 §3.3.11 TEXT escaping (`\\`, `\;`, `\,`, `\n`)
 * - UTC timestamps (`YYYYMMDDTHHMMSSZ`)
 * - Valid `BEGIN:VCALENDAR` / `BEGIN:VEVENT`, `METHOD:REQUEST | CANCEL`, `UID`, `DTSTAMP`,
 *   `DTSTART`, `DTEND`, `SUMMARY`, `DESCRIPTION`, `LOCATION`, `ORGANIZER`, `ATTENDEE`, `SEQUENCE`, `STATUS`
 */

import { FormatDialInDisplay, FormatDialInTelUri } from './meeting-dial-in';

/** Supported iTIP calendar transport methods emitted in `METHOD:`. */
export type MeetingIcsMethod = 'REQUEST' | 'CANCEL';

/** Supported RFC-5545 `VEVENT` status values. */
export type MeetingIcsStatus = 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';

/** Organizer metadata for the `ORGANIZER` iCalendar property. */
export interface MeetingIcsOrganizer {
  Email: string;
  DisplayName?: string | null;
}

/** Attendee metadata for each `ATTENDEE` iCalendar property. */
export interface MeetingIcsAttendee {
  Email: string;
  DisplayName?: string | null;
  Role?: 'REQ-PARTICIPANT' | 'OPT-PARTICIPANT' | 'CHAIR';
  Rsvp?: boolean;
}

/** Input payload for {@link BuildMeetingIcs}. */
export interface MeetingIcsInput {
  /** Globally unique event identifier (e.g. `<meetingId>@mj-meet`). */
  Uid: string;
  /** Event subject emitted as `SUMMARY`. */
  Title: string;
  /** Meeting start timestamp. */
  StartsAt: Date | string;
  /** Meeting end timestamp (must be after `StartsAt`). */
  EndsAt: Date | string;
  /** Optional agenda / description text. */
  Description?: string | null;
  /** Optional MJ Meet join URL (used for `LOCATION` fallback and appended to `DESCRIPTION`). */
  JoinUrl?: string | null;
  /** Optional explicit location (defaults to `JoinUrl`). */
  Location?: string | null;
  /** Optional dial-in phone number included in `DESCRIPTION`. */
  DialInPhoneNumber?: string | null;
  /** Optional numeric dial-in PIN included in `DESCRIPTION`. */
  DialInCode?: string | null;
  /** Optional passcode hint (never leak hashes; pass user-facing hint or passcode text only when intended). */
  PasscodeHint?: string | null;
  /** Optional organizer email and display name. */
  Organizer?: MeetingIcsOrganizer | null;
  /** Optional list of invited attendees. */
  Attendees?: readonly MeetingIcsAttendee[];
  /** iTIP method (`'REQUEST'` for invite/update, `'CANCEL'` for cancellation). Defaults to `'REQUEST'`. */
  Method?: MeetingIcsMethod;
  /** Event status (defaults to `'CANCELLED'` when `Method === 'CANCEL'`, otherwise `'CONFIRMED'`). */
  Status?: MeetingIcsStatus;
  /** Monotonic revision sequence number (default `0`). */
  Sequence?: number;
  /** Generation timestamp for `DTSTAMP` (defaults to current UTC time). */
  DtStamp?: Date | string;
  /** Optional custom `PRODID` (defaults to `'-//MemberJunction//MJ Meet//EN'`). */
  ProdId?: string;
}

/** RFC-5545 §3.1 maximum line length in UTF-8 octets before folding. */
export const ICS_MAX_LINE_OCTETS = 75; // RFC-5545 §3.1 mandatory 75-octet content line limit
const ICS_CRLF = '\r\n';
const DEFAULT_ICS_PROD_ID = '-//MemberJunction//MJ Meet//EN';
const utf8Encoder = new TextEncoder();

/**
 * Formats a `Date` or ISO timestamp string as an RFC-5545 UTC date-time (`YYYYMMDDTHHMMSSZ`).
 */
export function FormatIcsUtcTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error('Invalid date provided to FormatIcsUtcTimestamp.');
  }
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  const seconds = String(date.getUTCSeconds()).padStart(2, '0');
  return `${year}${month}${day}T${hours}${minutes}${seconds}Z`;
}

/**
 * Escapes RFC-5545 §3.3.11 TEXT values (`\`, `;`, `,`, and line breaks).
 */
export function EscapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Folds a single iCalendar content line so no folded segment exceeds 75 UTF-8 octets
 * (including the leading space on continuation lines per RFC-5545 §3.1).
 */
export function FoldIcsLine(line: string): string {
  if (utf8Encoder.encode(line).length <= ICS_MAX_LINE_OCTETS) {
    return line;
  }

  const segments: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = ICS_MAX_LINE_OCTETS;

  for (const char of line) {
    const charBytes = utf8Encoder.encode(char).length;
    if (currentBytes + charBytes > limit && current.length > 0) {
      segments.push(current);
      current = ` ${char}`;
      currentBytes = 1 + charBytes;
      limit = ICS_MAX_LINE_OCTETS;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }

  if (current.length > 0) {
    segments.push(current);
  }
  return segments.join(ICS_CRLF);
}

/**
 * Builds an RFC-5545 compliant `.ics` iCalendar document for an MJ Meet event.
 */
export function BuildMeetingIcs(input: MeetingIcsInput): string {
  const uid = input.Uid.trim();
  if (!uid) {
    throw new Error('MeetingIcsInput.Uid is required.');
  }
  const title = input.Title.trim();
  if (!title) {
    throw new Error('MeetingIcsInput.Title is required.');
  }

  const startsAt = input.StartsAt instanceof Date ? input.StartsAt : new Date(input.StartsAt);
  const endsAt = input.EndsAt instanceof Date ? input.EndsAt : new Date(input.EndsAt);
  if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime())) {
    throw new Error('MeetingIcsInput.StartsAt and EndsAt must be valid dates.');
  }
  if (endsAt.getTime() <= startsAt.getTime()) {
    throw new Error('MeetingIcsInput.EndsAt must be strictly after StartsAt.');
  }

  const method: MeetingIcsMethod = input.Method ?? 'REQUEST';
  const status: MeetingIcsStatus = input.Status ?? (method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED');
  const rawSeq = input.Sequence;
  const sequence =
    typeof rawSeq === 'number' && Number.isFinite(rawSeq) ? Math.max(0, Math.floor(rawSeq)) : 0;
  const dtStamp = input.DtStamp ? FormatIcsUtcTimestamp(input.DtStamp) : FormatIcsUtcTimestamp(new Date());
  const prodId = sanitizeHeaderToken(input.ProdId ?? '') || DEFAULT_ICS_PROD_ID;
  const location = (input.Location ?? input.JoinUrl ?? '').trim();
  const description = composeIcsDescription(input);
  const hasOrganizer = Boolean(input.Organizer?.Email?.trim());

  const rawLines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
  ];
  // RFC-5546 §3.2.2 / §3.2.5: iTIP METHOD:REQUEST and METHOD:CANCEL require ORGANIZER.
  if (hasOrganizer) {
    rawLines.push(`METHOD:${method}`);
  }
  rawLines.push(
    'BEGIN:VEVENT',
    `UID:${EscapeIcsText(sanitizeHeaderToken(uid))}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${FormatIcsUtcTimestamp(startsAt)}`,
    `DTEND:${FormatIcsUtcTimestamp(endsAt)}`,
    `SUMMARY:${EscapeIcsText(title)}`,
  );

  if (description) {
    rawLines.push(`DESCRIPTION:${EscapeIcsText(description)}`);
  }
  if (location) {
    rawLines.push(`LOCATION:${EscapeIcsText(location)}`);
  }
  if (input.JoinUrl?.trim()) {
    rawLines.push(`URL:${sanitizeHeaderToken(input.JoinUrl.trim())}`);
  }
  if (input.Organizer?.Email?.trim()) {
    rawLines.push(formatOrganizerLine(input.Organizer));
  }
  for (const attendee of input.Attendees ?? []) {
    if (attendee?.Email?.trim()) {
      rawLines.push(formatAttendeeLine(attendee));
    }
  }

  rawLines.push(`SEQUENCE:${sequence}`);
  rawLines.push(`STATUS:${status}`);
  rawLines.push('END:VEVENT');
  rawLines.push('END:VCALENDAR');

  return `${rawLines.map(FoldIcsLine).join(ICS_CRLF)}${ICS_CRLF}`;
}

function composeIcsDescription(input: MeetingIcsInput): string {
  const parts: string[] = [];
  const baseDesc = input.Description?.trim();
  if (baseDesc) {
    parts.push(baseDesc);
  }
  const joinUrl = input.JoinUrl?.trim();
  if (joinUrl) {
    parts.push(`Join MJ Meet: ${joinUrl}`);
  }
  const dialInDisplay = FormatDialInDisplay(input.DialInPhoneNumber, input.DialInCode);
  const dialInTel = FormatDialInTelUri(input.DialInPhoneNumber, input.DialInCode);
  if (dialInDisplay) {
    parts.push(`Dial-In: ${dialInDisplay}`);
  }
  if (dialInTel) {
    parts.push(`One-Tap Dial-In: ${dialInTel}`);
  }
  const passcodeHint = input.PasscodeHint?.trim();
  if (passcodeHint) {
    parts.push(`Passcode: ${passcodeHint}`);
  }
  return parts.join('\n');
}

function formatOrganizerLine(organizer: MeetingIcsOrganizer): string {
  const email = sanitizeHeaderToken(organizer.Email.trim());
  const cn = sanitizeParamValue(organizer.DisplayName);
  return cn ? `ORGANIZER;CN="${cn}":mailto:${email}` : `ORGANIZER:mailto:${email}`;
}

function formatAttendeeLine(attendee: MeetingIcsAttendee): string {
  const email = sanitizeHeaderToken(attendee.Email.trim());
  const role = attendee.Role ?? 'REQ-PARTICIPANT';
  const rsvp = attendee.Rsvp === false ? 'FALSE' : 'TRUE';
  const cn = sanitizeParamValue(attendee.DisplayName);
  const cnParam = cn ? `;CN="${cn}"` : '';
  return `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=${role};PARTSTAT=NEEDS-ACTION;RSVP=${rsvp}${cnParam}:mailto:${email}`;
}

function sanitizeParamValue(value: string | null | undefined): string {
  if (!value) {
    return '';
  }
  return value.replace(/[\r\n"]/g, ' ').trim();
}

function sanitizeHeaderToken(value: string): string {
  return value.replace(/[\r\n\u0000-\u001F\u007F]/g, '').trim();
}
