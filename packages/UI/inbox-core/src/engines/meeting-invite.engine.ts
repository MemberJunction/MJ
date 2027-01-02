import { ValidateSafeMeetingJoinUrl } from '@memberjunction/calendar-core';
export { ValidateSafeMeetingJoinUrl };
/**
 * Pure L0 Unified Inbox Meeting Invite helpers: strict URL validation, conferencing provider
 * detection, payload normalization, Outlook-style local time/duration formatting, attendee
 * summarization, and optimistic RSVP transitions.
 * Zero DOM, Angular, React, or Node runtime dependencies.
 */

import type {
  InboxMeetingAttendeeModel,
  InboxMeetingAttendeeType,
  InboxMeetingInviteModel,
  InboxMeetingJoinProvider,
  InboxMeetingMessageType,
  InboxMeetingOrganizerModel,
  InboxMeetingResponseStatus,
  InboxMeetingResponseVerb,
  InboxMeetingRsvpAction,
} from '../types/inbox-models.js';

const MS_PER_MINUTE = 60_000; // milliseconds in one minute for meeting duration math
const MINUTES_PER_HOUR = 60; // minutes in one hour for hr/min duration formatting
const MINUTES_PER_DAY = 24 * 60; // minutes in one day for multi-day duration formatting
const MAX_JOIN_URL_LENGTH = 2048; // RFC-safe upper bound for meeting join URLs
const MAX_FREE_TEXT_SCAN_LENGTH = 100_000; // bounds free-text join URL scanning to 100k chars

/** Visual semantic tone for meeting status pills and card accent stripes. */
export type InboxMeetingStatusTone =
  | 'invite'
  | 'update'
  | 'accepted'
  | 'tentative'
  | 'declined'
  | 'cancelled';

/** Derived meeting status pill presentation metadata. */
export interface InboxMeetingStatusPillInfo {
  Label: string;
  CompactLabel: string;
  Tone: InboxMeetingStatusTone;
}

/** Aggregated attendee counts and concise human summary line. */
export interface InboxMeetingAttendeeSummary {
  TotalCount: number;
  HasOrganizer: boolean;
  AttendeeCount: number;
  Counts: Record<InboxMeetingResponseStatus, number>;
  SummaryText: string;
}

/** Options controlling date/time formatting (primarily for deterministic timezone tests). */
export interface FormatMeetingScheduleOptions {
  TimeZone?: string;
  Locale?: string;
}

/** Optional message envelope context used to infer response metadata on legacy Meeting Response rows. */
export interface InboxMeetingMessageContext {
  Subject?: string | null;
  SenderName?: string | null;
  SenderAddress?: string | null;
}

/**
 * Resolve the effective semantic meeting message type, healing legacy persisted rows where
 * Microsoft Graph's `meetingTenativelyAccepted` enum typo (or missing `@odata.type` check)
 * caused a non-respondable response notice (`Accepted:` / `Tentative:` / `Declined:`) to be
 * stored as `MeetingMessageType: 'Request'` with `CanRespond: false`.
 */
export function ResolveEffectiveMeetingMessageType(
  invite: {
    MeetingMessageType?: InboxMeetingMessageType | null;
    CanRespond?: boolean;
    Title?: string;
    ResponseVerb?: InboxMeetingResponseVerb;
  } | null | undefined,
  context?: InboxMeetingMessageContext,
): InboxMeetingMessageType {
  if (!invite) return 'Request';
  const raw = invite.MeetingMessageType ?? 'Request';
  if (raw === 'Cancellation' || raw === 'Response' || raw === 'Update') {
    return raw;
  }
  if (
    raw === 'Request' &&
    invite.CanRespond === false &&
    (Boolean(invite.ResponseVerb) ||
      InferMeetingResponseVerbFromSubject(context?.Subject ?? invite.Title) !== undefined)
  ) {
    return 'Response';
  }
  return raw;
}

/**
 * Returns `true` ONLY for actual meeting invitations (`Request`) or invite updates (`Update`).
 * Meeting Responses (`Accepted`/`Tentative`/`Declined`, including legacy misclassified rows)
 * and Cancellations must NEVER run calendar conflict checks, show conflict banners, or render
 * RSVP / "Propose New Time" actions.
 */
export function ShouldCheckMeetingInviteConflicts(
  invite: {
    MeetingMessageType?: InboxMeetingMessageType | null;
    CanRespond?: boolean;
    Title?: string;
    ResponseVerb?: InboxMeetingResponseVerb;
  } | null | undefined,
  context?: InboxMeetingMessageContext,
): boolean {
  if (!invite) return false;
  const kind = ResolveEffectiveMeetingMessageType(invite, context);
  return kind === 'Request' || kind === 'Update';
}

/**
 * Infer a Meeting Response verb (`Accepted`, `Tentative`, or `Declined`) from a standard
 * Outlook/Google response subject prefix (e.g. `"Accepted: Setup Call"`). Linear, ReDoS-safe.
 */
export function InferMeetingResponseVerbFromSubject(
  subject: string | null | undefined,
): InboxMeetingResponseVerb | undefined {
  const trimmed = (subject ?? '').trim().toLowerCase();
  if (!trimmed) return undefined;
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx <= 0) return undefined;
  const prefix = trimmed.slice(0, colonIdx).trim().replace(/\s+/g, ' ');
  if (prefix === 'accepted') return 'Accepted';
  if (prefix === 'tentative' || prefix === 'tentatively accepted') return 'Tentative';
  if (prefix === 'declined') return 'Declined';
  return undefined;
}

function normalizeResponseVerb(raw: unknown): InboxMeetingResponseVerb | undefined {
  switch (raw) {
    case 'Accepted':
    case 'Tentative':
    case 'Declined':
      return raw;
    default:
      return undefined;
  }
}

function meetingPeopleMatch(
  a: InboxMeetingOrganizerModel | undefined,
  b: InboxMeetingOrganizerModel | undefined,
): boolean {
  if (!a || !b) return false;
  const emailA = a.Email.trim().toLowerCase();
  const emailB = b.Email.trim().toLowerCase();
  if (emailA && emailB && emailA.includes('@') && emailB.includes('@')) {
    return emailA === emailB;
  }
  const nameA = (a.Name?.trim() || emailA).toLowerCase();
  const nameB = (b.Name?.trim() || emailB).toLowerCase();
  return Boolean(nameA && nameB && nameA === nameB);
}

/**
 * Resolve the responder (`Name` + `Email`) on a `MeetingMessageType === 'Response'` notice,
 * falling back cleanly to the message sender envelope when `invite.Responder` is absent.
 */
export function ResolveMeetingResponder(
  invite: InboxMeetingInviteModel,
  context?: InboxMeetingMessageContext,
): InboxMeetingOrganizerModel | undefined {
  if (ResolveEffectiveMeetingMessageType(invite, context) !== 'Response') return undefined;
  if (invite.Responder && (invite.Responder.Email.trim() || invite.Responder.Name?.trim())) {
    return invite.Responder;
  }
  const senderAddr = context?.SenderAddress?.trim() ?? '';
  const senderName = context?.SenderName?.trim() ?? '';
  if (!senderAddr && !senderName) return undefined;
  return {
    ...(senderName ? { Name: senderName } : {}),
    Email: senderAddr || senderName,
  };
}

/**
 * Resolve the specific RSVP decision (`Accepted` / `Tentative` / `Declined`) on a Meeting Response.
 * Prefers the explicit parser-extracted `ResponseVerb`, then matches the responder in `Attendees`,
 * and finally falls back to the subject prefix for legacy persisted rows.
 */
export function ResolveMeetingResponseVerb(
  invite: InboxMeetingInviteModel,
  context?: InboxMeetingMessageContext,
): InboxMeetingResponseVerb | undefined {
  if (ResolveEffectiveMeetingMessageType(invite, context) !== 'Response') return undefined;
  if (invite.ResponseVerb) return invite.ResponseVerb;

  const responder = ResolveMeetingResponder(invite, context);
  const responderEmail = responder?.Email.trim().toLowerCase() ?? '';
  if (responderEmail) {
    const matched = invite.Attendees.find(
      (a) => a.Email.trim().toLowerCase() === responderEmail,
    );
    const attVerb = normalizeResponseVerb(matched?.ResponseStatus);
    if (attVerb) return attVerb;
  }
  return InferMeetingResponseVerbFromSubject(context?.Subject ?? invite.Title);
}

/**
 * Resolve the true meeting Organizer for display.
 * On `MeetingMessageType === 'Response'` (including legacy misclassified rows), rejects any
 * polluted `Organizer` that matches the responder (e.g. legacy rows where `msg.from` was copied
 * into `Organizer`) so the UI never misattributes a responder as the meeting's organizer.
 */
export function ResolveMeetingOrganizer(
  invite: InboxMeetingInviteModel,
  context?: InboxMeetingMessageContext,
): InboxMeetingOrganizerModel | undefined {
  if (!invite.Organizer || (!invite.Organizer.Email.trim() && !invite.Organizer.Name?.trim())) {
    return undefined;
  }
  if (ResolveEffectiveMeetingMessageType(invite, context) !== 'Response') {
    return invite.Organizer;
  }
  const responder = ResolveMeetingResponder(invite, context);
  if (responder && meetingPeopleMatch(invite.Organizer, responder)) {
    return undefined;
  }
  return invite.Organizer;
}

function normalizeIntlSpaces(value: string): string {
  return value.replace(/[\u202f\u00a0]/g, ' ');
}

function resolveOptionalTimeZone(candidate: string | undefined): string | undefined {
  const trimmed = candidate?.trim();
  if (!trimmed) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    return undefined;
  }
}

function hostMatchesDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/**
 * Identify the conferencing provider strictly from the parsed URL hostname
 * (never via substring matching on the full URL string).
 */
export function DetectMeetingJoinProvider(url: string): InboxMeetingJoinProvider {
  const safeUrl = ValidateSafeMeetingJoinUrl(url);
  if (!safeUrl) return 'Other';
  try {
    const host = new URL(safeUrl).hostname.toLowerCase();
    if (
      hostMatchesDomain(host, 'teams.microsoft.com') ||
      hostMatchesDomain(host, 'teams.live.com') ||
      hostMatchesDomain(host, 'teams.microsoft.us')
    ) {
      return 'Teams';
    }
    if (hostMatchesDomain(host, 'zoom.us') || hostMatchesDomain(host, 'zoom.gov')) {
      return 'Zoom';
    }
    if (host === 'meet.google.com') {
      return 'GoogleMeet';
    }
    if (hostMatchesDomain(host, 'webex.com')) {
      return 'Webex';
    }
    return 'Other';
  } catch {
    return 'Other';
  }
}

function isUrlBoundaryChar(ch: string): boolean {
  return (
    ch === ' ' ||
    ch === '\t' ||
    ch === '\r' ||
    ch === '\n' ||
    ch === '<' ||
    ch === '>' ||
    ch === '"' ||
    ch === "'" ||
    ch === '[' ||
    ch === ']' ||
    ch === '{' ||
    ch === '}'
  );
}

/**
 * Linear O(n) scan extracting the first recognized conferencing join URL
 * (`Teams`, `Zoom`, `GoogleMeet`, `Webex`) from free text such as an `.ics`
 * `LOCATION` or `DESCRIPTION` field. Never returns arbitrary non-meeting links.
 */
export function ExtractMeetingJoinUrlFromText(
  text: string | null | undefined,
): { JoinUrl: string; JoinProvider: InboxMeetingJoinProvider } | null {
  if (!text) return null;
  const source = text.length > MAX_FREE_TEXT_SCAN_LENGTH ? text.slice(0, MAX_FREE_TEXT_SCAN_LENGTH) : text;
  const lower = source.toLowerCase();
  let searchFrom = 0;

  while (searchFrom < lower.length) {
    const idx = lower.indexOf('https://', searchFrom);
    if (idx === -1) break;
    let end = idx + 8;
    while (end < source.length && !isUrlBoundaryChar(source[end]!)) {
      end++;
    }
    const candidate = source.slice(idx, end);
    const validUrl = ValidateSafeMeetingJoinUrl(candidate);
    if (validUrl) {
      const provider = DetectMeetingJoinProvider(validUrl);
      if (provider !== 'Other') {
        return { JoinUrl: validUrl, JoinProvider: provider };
      }
    }
    searchFrom = end;
  }
  return null;
}

function normalizeResponseStatus(raw: unknown): InboxMeetingResponseStatus {
  switch (raw) {
    case 'Accepted':
    case 'Tentative':
    case 'Declined':
    case 'NotResponded':
    case 'Organizer':
      return raw;
    default:
      return 'NotResponded';
  }
}

function normalizeAttendeeType(raw: unknown): InboxMeetingAttendeeType | undefined {
  switch (raw) {
    case 'Required':
    case 'Optional':
    case 'Resource':
      return raw;
    default:
      return undefined;
  }
}

function normalizeMessageType(raw: unknown): InboxMeetingMessageType {
  switch (raw) {
    case 'Request':
    case 'Response':
    case 'Cancellation':
    case 'Update':
      return raw;
    default:
      return 'Request';
  }
}

function normalizeJoinProvider(raw: unknown, joinUrl: string | undefined): InboxMeetingJoinProvider | undefined {
  if (!joinUrl) return undefined;
  switch (raw) {
    case 'Teams':
    case 'Zoom':
    case 'GoogleMeet':
    case 'Webex':
    case 'Other':
      return raw;
    default:
      return DetectMeetingJoinProvider(joinUrl);
  }
}

function normalizeOrganizer(raw: unknown): InboxMeetingOrganizerModel | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const email = typeof rec['Email'] === 'string' ? rec['Email'].trim() : '';
  const name = typeof rec['Name'] === 'string' ? rec['Name'].trim() : '';
  if (!email && !name) return undefined;
  return {
    ...(name ? { Name: name } : {}),
    Email: email || name,
  };
}

function normalizeAttendees(raw: unknown): InboxMeetingAttendeeModel[] {
  if (!Array.isArray(raw)) return [];
  const out: InboxMeetingAttendeeModel[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const email = typeof rec['Email'] === 'string' ? rec['Email'].trim() : '';
    const name = typeof rec['Name'] === 'string' ? rec['Name'].trim() : '';
    if (!email && !name) continue;
    const key = (email || name).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const type = normalizeAttendeeType(rec['Type']);
    const status = rec['ResponseStatus'] !== undefined ? normalizeResponseStatus(rec['ResponseStatus']) : undefined;
    out.push({
      ...(name ? { Name: name } : {}),
      Email: email || name,
      ...(type ? { Type: type } : {}),
      ...(status ? { ResponseStatus: status } : {}),
    });
  }
  return out;
}

/**
 * Safely parse and normalize an untrusted `MetadataJSON.meetingInvite` object into a strict
 * {@link InboxMeetingInviteModel}, re-validating `JoinUrl` as strictly `https:`.
 */
export function NormalizeMeetingInvite(raw: unknown): InboxMeetingInviteModel | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const startIso = typeof rec['StartISO'] === 'string' ? rec['StartISO'].trim() : '';
  const endIso = typeof rec['EndISO'] === 'string' ? rec['EndISO'].trim() : '';
  const title = typeof rec['Title'] === 'string' ? rec['Title'].trim() : '';
  if (!startIso && !endIso && !title) return null;

  const eventId = typeof rec['EventID'] === 'string' && rec['EventID'].trim() ? rec['EventID'].trim() : undefined;
  const uid = typeof rec['UID'] === 'string' && rec['UID'].trim() ? rec['UID'].trim() : undefined;
  const timeZone = typeof rec['TimeZone'] === 'string' && rec['TimeZone'].trim() ? rec['TimeZone'].trim() : undefined;
  const recurrenceSummary =
    typeof rec['RecurrenceSummary'] === 'string' && rec['RecurrenceSummary'].trim()
      ? rec['RecurrenceSummary'].trim()
      : undefined;
  const location = typeof rec['Location'] === 'string' && rec['Location'].trim() ? rec['Location'].trim() : undefined;
  const joinUrl = ValidateSafeMeetingJoinUrl(rec['JoinUrl']);
  const joinProvider = normalizeJoinProvider(rec['JoinProvider'], joinUrl);
  const rawOrganizer = normalizeOrganizer(rec['Organizer']);
  const responder = normalizeOrganizer(rec['Responder']);
  const responseVerb = normalizeResponseVerb(rec['ResponseVerb']);
  const attendees = normalizeAttendees(rec['Attendees']);
  const myResponseStatus = normalizeResponseStatus(rec['MyResponseStatus']);
  const meetingMessageType = normalizeMessageType(rec['MeetingMessageType']);
  // Guard against responder-as-organizer pollution on Meeting Response payloads
  const organizer =
    meetingMessageType === 'Response' && rawOrganizer && responder && meetingPeopleMatch(rawOrganizer, responder)
      ? undefined
      : rawOrganizer;
  const canRespond =
    Boolean(rec['CanRespond']) &&
    meetingMessageType !== 'Cancellation' &&
    meetingMessageType !== 'Response' &&
    myResponseStatus !== 'Organizer';

  return {
    ...(eventId ? { EventID: eventId } : {}),
    ...(uid ? { UID: uid } : {}),
    Title: title || '(No Subject)',
    StartISO: startIso,
    EndISO: endIso || startIso,
    ...(timeZone ? { TimeZone: timeZone } : {}),
    ...(rec['IsAllDay'] === true ? { IsAllDay: true } : {}),
    ...(recurrenceSummary ? { RecurrenceSummary: recurrenceSummary } : {}),
    ...(location ? { Location: location } : {}),
    ...(joinUrl ? { JoinUrl: joinUrl } : {}),
    ...(joinProvider ? { JoinProvider: joinProvider } : {}),
    ...(organizer ? { Organizer: organizer } : {}),
    ...(responder ? { Responder: responder } : {}),
    ...(responseVerb ? { ResponseVerb: responseVerb } : {}),
    Attendees: attendees,
    MyResponseStatus: myResponseStatus,
    MeetingMessageType: meetingMessageType,
    CanRespond: canRespond,
  };
}

/** Map an RSVP action verb to its resulting {@link InboxMeetingResponseStatus}. */
export function MapRsvpActionToResponseStatus(action: InboxMeetingRsvpAction): InboxMeetingResponseStatus {
  switch (action) {
    case 'Accept':
      return 'Accepted';
    case 'TentativelyAccept':
      return 'Tentative';
    case 'Decline':
      return 'Declined';
  }
}

/**
 * Return a new {@link InboxMeetingInviteModel} reflecting an RSVP decision immediately
 * (both `MyResponseStatus` and any matching attendee entry by email).
 */
export function ApplyOptimisticMeetingRsvp(
  invite: InboxMeetingInviteModel,
  action: InboxMeetingRsvpAction,
  currentUserEmail?: string | null,
): InboxMeetingInviteModel {
  const nextStatus = MapRsvpActionToResponseStatus(action);
  const selfLower = (currentUserEmail ?? '').trim().toLowerCase();
  const nextAttendees = invite.Attendees.map((att) => {
    if (selfLower && att.Email.trim().toLowerCase() === selfLower) {
      return { ...att, ResponseStatus: nextStatus };
    }
    return { ...att };
  });
  return {
    ...invite,
    MyResponseStatus: nextStatus,
    Attendees: nextAttendees,
  };
}

/** Format the user-facing 1-click Join button label for a meeting provider. */
export function FormatMeetingJoinButtonLabel(provider?: InboxMeetingJoinProvider): string {
  switch (provider) {
    case 'Teams':
      return 'Join Teams Meeting';
    case 'Zoom':
      return 'Join Zoom';
    case 'GoogleMeet':
      return 'Join Google Meet';
    case 'Webex':
      return 'Join Webex';
    default:
      return 'Join Meeting';
  }
}

/** Derive the Meeting Status Pill label and semantic tone from the invite or response state. */
export function FormatMeetingStatusPill(
  invite: InboxMeetingInviteModel,
  context?: InboxMeetingMessageContext,
): InboxMeetingStatusPillInfo {
  const effectiveType = ResolveEffectiveMeetingMessageType(invite, context);
  if (effectiveType === 'Cancellation') {
    return { Label: 'Cancelled', CompactLabel: 'Cancelled', Tone: 'cancelled' };
  }
  if (effectiveType === 'Response') {
    const verb = ResolveMeetingResponseVerb(invite, context);
    const responder = ResolveMeetingResponder(invite, context);
    const responderName = responder?.Name?.trim() || responder?.Email?.trim() || '';
    if (verb === 'Accepted') {
      return {
        Label: responderName ? `Accepted by ${responderName}` : 'Accepted',
        CompactLabel: 'Accepted',
        Tone: 'accepted',
      };
    }
    if (verb === 'Tentative') {
      return {
        Label: responderName ? `Tentative by ${responderName}` : 'Tentative',
        CompactLabel: 'Tentative',
        Tone: 'tentative',
      };
    }
    if (verb === 'Declined') {
      return {
        Label: responderName ? `Declined by ${responderName}` : 'Declined',
        CompactLabel: 'Declined',
        Tone: 'declined',
      };
    }
    return {
      Label: responderName ? `Response from ${responderName}` : 'Meeting Response',
      CompactLabel: 'Response',
      Tone: 'invite',
    };
  }
  if (invite.MyResponseStatus === 'Accepted') {
    return { Label: 'Accepted', CompactLabel: 'Accepted', Tone: 'accepted' };
  }
  if (invite.MyResponseStatus === 'Tentative') {
    return { Label: 'Tentative', CompactLabel: 'Tentative', Tone: 'tentative' };
  }
  if (invite.MyResponseStatus === 'Declined') {
    return { Label: 'Declined', CompactLabel: 'Declined', Tone: 'declined' };
  }
  if (effectiveType === 'Update') {
    return { Label: 'Updated Invite', CompactLabel: 'Updated', Tone: 'update' };
  }
  return { Label: 'Meeting Invite', CompactLabel: 'Invite', Tone: 'invite' };
}

/** Format a positive meeting duration in milliseconds into a concise label (e.g. `30 min`, `1 hr 30 min`). */
export function FormatMeetingDuration(startMs: number, endMs: number): string {
  const diffMinutes = Math.round((endMs - startMs) / MS_PER_MINUTE);
  if (!Number.isFinite(diffMinutes) || diffMinutes <= 0) return '';
  if (diffMinutes < MINUTES_PER_HOUR) {
    return `${diffMinutes} min`;
  }
  if (diffMinutes >= MINUTES_PER_DAY && diffMinutes % MINUTES_PER_DAY === 0) {
    const days = diffMinutes / MINUTES_PER_DAY;
    return days === 1 ? '1 day' : `${days} days`;
  }
  const hours = Math.floor(diffMinutes / MINUTES_PER_HOUR);
  const mins = diffMinutes % MINUTES_PER_HOUR;
  const hrLabel = hours === 1 ? '1 hr' : `${hours} hrs`;
  return mins > 0 ? `${hrLabel} ${mins} min` : hrLabel;
}

function parseDateOnlyUtc(iso: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
}

function formatAllDaySchedule(
  startIso: string,
  endIso: string,
  locale: string | undefined,
): string {
  const startDate = parseDateOnlyUtc(startIso);
  if (!startDate) return 'All day';
  const endDate = parseDateOnlyUtc(endIso);
  const fmt = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const startText = normalizeIntlSpaces(fmt.format(startDate));
  if (!endDate) return `${startText} · All day`;

  // Per RFC 5545 and Microsoft Graph, all-day DTEND is exclusive midnight of the following day.
  const diffDays = Math.round((endDate.getTime() - startDate.getTime()) / (MINUTES_PER_DAY * MS_PER_MINUTE));
  if (diffDays <= 1) {
    return `${startText} · All day`;
  }
  const inclusiveEnd = new Date(endDate.getTime() - MINUTES_PER_DAY * MS_PER_MINUTE);
  const endText = normalizeIntlSpaces(fmt.format(inclusiveEnd));
  return `${startText} – ${endText} · All day`;
}

function extractDayPeriod(date: Date, locale: string | undefined, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat(locale, {
    ...(timeZone ? { timeZone } : {}),
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);
  return parts.find((p) => p.type === 'dayPeriod')?.value ?? '';
}

function formatTimeWithoutPeriod(date: Date, locale: string | undefined, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat(locale, {
    ...(timeZone ? { timeZone } : {}),
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '';
  return hour && minute ? `${hour}:${minute}` : normalizeIntlSpaces(date.toLocaleTimeString(locale));
}

function getLocalDayKey(date: Date, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Format an Outlook-style scheduling line in the user's local timezone (or explicit option timezone):
 * e.g., `Tue, Dec 29 · 2:00 – 2:30 PM CST (30 min)`.
 */
export function FormatMeetingScheduleLine(
  invite: InboxMeetingInviteModel,
  options: FormatMeetingScheduleOptions = {},
): string {
  const locale = options.Locale;
  const timeZone = resolveOptionalTimeZone(options.TimeZone);
  if (invite.IsAllDay) {
    return formatAllDaySchedule(invite.StartISO, invite.EndISO, locale);
  }

  const startDate = new Date(invite.StartISO);
  const endDate = new Date(invite.EndISO);
  if (Number.isNaN(startDate.getTime())) {
    return invite.StartISO || 'Time TBD';
  }

  const dateFmt = new Intl.DateTimeFormat(locale, {
    ...(timeZone ? { timeZone } : {}),
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const timeFmt = new Intl.DateTimeFormat(locale, {
    ...(timeZone ? { timeZone } : {}),
    hour: 'numeric',
    minute: '2-digit',
  });
  const tzParts = new Intl.DateTimeFormat(locale, {
    ...(timeZone ? { timeZone } : {}),
    timeZoneName: 'short',
  }).formatToParts(startDate);
  const tzShort = tzParts.find((p) => p.type === 'timeZoneName')?.value ?? '';
  const startDayStr = normalizeIntlSpaces(dateFmt.format(startDate));

  if (Number.isNaN(endDate.getTime()) || endDate.getTime() <= startDate.getTime()) {
    const startTimeStr = normalizeIntlSpaces(timeFmt.format(startDate));
    return tzShort ? `${startDayStr} · ${startTimeStr} ${tzShort}` : `${startDayStr} · ${startTimeStr}`;
  }

  const sameDay = getLocalDayKey(startDate, timeZone) === getLocalDayKey(endDate, timeZone);
  const duration = FormatMeetingDuration(startDate.getTime(), endDate.getTime());
  const durationSuffix = duration ? ` (${duration})` : '';
  const tzSuffix = tzShort ? ` ${tzShort}` : '';

  if (sameDay) {
    const startPeriod = extractDayPeriod(startDate, locale, timeZone);
    const endPeriod = extractDayPeriod(endDate, locale, timeZone);
    const startTimeText =
      startPeriod && startPeriod === endPeriod
        ? formatTimeWithoutPeriod(startDate, locale, timeZone)
        : normalizeIntlSpaces(timeFmt.format(startDate));
    const endTimeText = normalizeIntlSpaces(timeFmt.format(endDate));
    return `${startDayStr} · ${startTimeText} – ${endTimeText}${tzSuffix}${durationSuffix}`;
  }

  const endDayStr = normalizeIntlSpaces(dateFmt.format(endDate));
  const startTimeText = normalizeIntlSpaces(timeFmt.format(startDate));
  const endTimeText = normalizeIntlSpaces(timeFmt.format(endDate));
  return `${startDayStr}, ${startTimeText} – ${endDayStr}, ${endTimeText}${tzSuffix}${durationSuffix}`;
}

/**
 * Format a compact single-line scheduling preview for the middle thread list pane,
 * e.g., `Tue, Dec 29 · 2:00 PM` or `Tue, Dec 29 · All day`.
 */
export function FormatCompactMeetingPreview(
  invite: InboxMeetingInviteModel,
  options: FormatMeetingScheduleOptions = {},
): string {
  const locale = options.Locale;
  const timeZone = resolveOptionalTimeZone(options.TimeZone);
  if (invite.IsAllDay) {
    return formatAllDaySchedule(invite.StartISO, invite.EndISO, locale);
  }
  const startDate = new Date(invite.StartISO);
  if (Number.isNaN(startDate.getTime())) {
    return invite.StartISO || 'Meeting';
  }
  const dateFmt = new Intl.DateTimeFormat(locale, {
    ...(timeZone ? { timeZone } : {}),
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const timeFmt = new Intl.DateTimeFormat(locale, {
    ...(timeZone ? { timeZone } : {}),
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${normalizeIntlSpaces(dateFmt.format(startDate))} · ${normalizeIntlSpaces(timeFmt.format(startDate))}`;
}

/**
 * Summarize organizer + attendees and response counts into a crisp collapsed disclosure header
 * (e.g., `Organizer + 4 attendees · 2 accepted, 1 tentative`).
 */
export function SummarizeMeetingAttendees(invite: InboxMeetingInviteModel): InboxMeetingAttendeeSummary {
  const organizerEmailLower = (invite.Organizer?.Email ?? '').trim().toLowerCase();
  const hasOrganizer = Boolean(invite.Organizer && (invite.Organizer.Email || invite.Organizer.Name));
  const nonOrganizerAttendees = invite.Attendees.filter((att) => {
    const emailLower = att.Email.trim().toLowerCase();
    return !organizerEmailLower || emailLower !== organizerEmailLower;
  });

  const counts: Record<InboxMeetingResponseStatus, number> = {
    Accepted: 0,
    Tentative: 0,
    Declined: 0,
    NotResponded: 0,
    Organizer: hasOrganizer ? 1 : 0,
  };

  for (const att of nonOrganizerAttendees) {
    const status = att.ResponseStatus ?? 'NotResponded';
    counts[status] = (counts[status] ?? 0) + 1;
  }

  const attendeeCount = nonOrganizerAttendees.length;
  const totalCount = attendeeCount + (hasOrganizer ? 1 : 0);

  let peoplePart = '';
  if (hasOrganizer && attendeeCount > 0) {
    peoplePart = `Organizer + ${attendeeCount} ${attendeeCount === 1 ? 'attendee' : 'attendees'}`;
  } else if (hasOrganizer) {
    peoplePart = 'Organizer only';
  } else if (attendeeCount > 0) {
    peoplePart = `${attendeeCount} ${attendeeCount === 1 ? 'attendee' : 'attendees'}`;
  }

  const breakdownParts: string[] = [];
  if (counts.Accepted > 0) breakdownParts.push(`${counts.Accepted} accepted`);
  if (counts.Tentative > 0) breakdownParts.push(`${counts.Tentative} tentative`);
  if (counts.Declined > 0) breakdownParts.push(`${counts.Declined} declined`);
  if (counts.NotResponded > 0) breakdownParts.push(`${counts.NotResponded} awaiting reply`);

  const summaryText =
    breakdownParts.length > 0 && peoplePart
      ? `${peoplePart} · ${breakdownParts.join(', ')}`
      : peoplePart || 'No attendees listed';

  return {
    TotalCount: totalCount,
    HasOrganizer: hasOrganizer,
    AttendeeCount: attendeeCount,
    Counts: counts,
    SummaryText: summaryText,
  };
}
