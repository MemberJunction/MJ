/**
 * Microsoft Graph `eventMessage` / `eventMessageRequest` / `eventMessageResponse` parser
 * normalizing Outlook calendar invites into `@memberjunction/inbox-core`'s `InboxMeetingInviteModel`.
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
import {
  ConvertLocalWallTimeToUtcIso,
  ResolveWindowsOrIanaTimeZone,
} from './ics-parser.js';

interface GraphDateTimeZone {
  dateTime?: unknown;
  timeZone?: unknown;
}

interface GraphEmailAddress {
  name?: unknown;
  address?: unknown;
}

interface GraphLocation {
  displayName?: unknown;
  locationUri?: unknown;
}

interface GraphAttendee {
  type?: unknown;
  status?: { response?: unknown } | null;
  emailAddress?: GraphEmailAddress | null;
}

interface GraphEventPayload {
  id?: unknown;
  iCalUId?: unknown;
  subject?: unknown;
  start?: GraphDateTimeZone | null;
  end?: GraphDateTimeZone | null;
  isAllDay?: unknown;
  isCancelled?: unknown;
  location?: GraphLocation | null;
  onlineMeeting?: { joinUrl?: unknown } | null;
  onlineMeetingUrl?: unknown;
  organizer?: { emailAddress?: GraphEmailAddress | null } | null;
  attendees?: unknown;
  responseStatus?: { response?: unknown } | null;
  recurrence?: unknown;
}

interface GraphEventMessagePayload {
  '@odata.type'?: unknown;
  subject?: unknown;
  meetingMessageType?: unknown;
  meetingRequestType?: unknown;
  responseType?: unknown;
  startDateTime?: GraphDateTimeZone | null;
  endDateTime?: GraphDateTimeZone | null;
  isAllDay?: unknown;
  location?: GraphLocation | null;
  recurrence?: unknown;
  from?: { emailAddress?: GraphEmailAddress | null } | null;
  event?: GraphEventPayload | null;
}

const GRAPH_DAY_NAME_MAP: Readonly<Record<string, string>> = {
  sunday: 'Sunday',
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
};

/** Options passed into {@link ParseOutlookGraphEventMessage}. */
export interface ParseOutlookGraphEventOptions {
  SelfEmail?: string | null;
  FallbackSubject?: string | null;
  FallbackBodyText?: string | null;
  /** Optional message sender envelope fallback when Graph's `$select` omits `from`. */
  FallbackFrom?: InboxMeetingOrganizerModel | null;
}

/**
 * Return `true` when a raw Microsoft Graph message object represents an Outlook calendar
 * event message (`eventMessage`, `eventMessageRequest`, `eventMessageResponse`, or carries
 * a `meetingMessageType` field).
 */
export function IsOutlookEventMessageSource(sourceItem: unknown): boolean {
  if (!sourceItem || typeof sourceItem !== 'object' || Array.isArray(sourceItem)) {
    return false;
  }
  const obj = sourceItem as Record<string, unknown>;
  const odataType = typeof obj['@odata.type'] === 'string' ? obj['@odata.type'].trim().toLowerCase() : '';
  if (
    odataType === '#microsoft.graph.eventmessage' ||
    odataType === '#microsoft.graph.eventmessagerequest' ||
    odataType === '#microsoft.graph.eventmessageresponse' ||
    odataType.endsWith('.eventmessage') ||
    odataType.endsWith('.eventmessagerequest') ||
    odataType.endsWith('.eventmessageresponse')
  ) {
    return true;
  }
  const mmt = typeof obj['meetingMessageType'] === 'string' ? obj['meetingMessageType'].trim().toLowerCase() : '';
  return mmt.length > 0 && mmt !== 'none';
}

function parseGraphDateTimeZone(
  dtz: GraphDateTimeZone | null | undefined,
  isAllDay: boolean,
): { ISO: string; TimeZone?: string } | null {
  if (!dtz || typeof dtz !== 'object') return null;
  const rawDt = typeof dtz.dateTime === 'string' ? dtz.dateTime.trim() : '';
  if (!rawDt) return null;
  const rawTz = typeof dtz.timeZone === 'string' ? dtz.timeZone.trim() : '';
  const resolvedTz = ResolveWindowsOrIanaTimeZone(rawTz);

  if (isAllDay && rawDt.length >= 10 && rawDt[4] === '-' && rawDt[7] === '-') {
    return { ISO: rawDt.slice(0, 10), ...(resolvedTz ? { TimeZone: resolvedTz } : {}) };
  }

  // Already carries an explicit offset (`Z` or `±HH:MM`)
  const hasExplicitOffset =
    rawDt.endsWith('Z') ||
    rawDt.endsWith('z') ||
    (rawDt.length >= 19 && (rawDt.includes('+', 10) || rawDt.lastIndexOf('-') >= 16));
  if (hasExplicitOffset) {
    const ms = Date.parse(rawDt);
    if (Number.isFinite(ms)) {
      return { ISO: new Date(ms).toISOString(), ...(resolvedTz ? { TimeZone: resolvedTz } : {}) };
    }
  }

  // Graph returns `YYYY-MM-DDTHH:mm:ss.0000000` paired with a `timeZone` field (often `'UTC'` or Windows name).
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(rawDt);
  if (match) {
    const iso = ConvertLocalWallTimeToUtcIso(
      Number.parseInt(match[1]!, 10),
      Number.parseInt(match[2]!, 10),
      Number.parseInt(match[3]!, 10),
      Number.parseInt(match[4]!, 10),
      Number.parseInt(match[5]!, 10),
      Number.parseInt(match[6]!, 10),
      resolvedTz ?? 'UTC',
    );
    return { ISO: iso, ...(resolvedTz ? { TimeZone: resolvedTz } : {}) };
  }

  const fallbackMs = Date.parse(rawDt);
  return Number.isFinite(fallbackMs)
    ? { ISO: new Date(fallbackMs).toISOString(), ...(resolvedTz ? { TimeZone: resolvedTz } : {}) }
    : null;
}

function mapGraphResponseStatus(raw: unknown): InboxMeetingResponseStatus {
  const lower = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (lower) {
    case 'organizer':
      return 'Organizer';
    case 'accepted':
      return 'Accepted';
    case 'tentativelyaccepted':
    case 'tentative':
      return 'Tentative';
    case 'declined':
      return 'Declined';
    case 'none':
    case 'notresponded':
    default:
      return 'NotResponded';
  }
}

function mapGraphAttendeeType(raw: unknown): InboxMeetingAttendeeType {
  const lower = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (lower === 'optional') return 'Optional';
  if (lower === 'resource') return 'Resource';
  return 'Required';
}

function mapGraphMessageType(
  rawMeetingMessageType: unknown,
  rawRequestType: unknown,
  isCancelled: boolean,
  rawOdataType?: unknown,
  rawResponseType?: unknown,
): InboxMeetingMessageType {
  if (isCancelled) return 'Cancellation';
  const mmt = typeof rawMeetingMessageType === 'string' ? rawMeetingMessageType.trim().toLowerCase() : '';
  if (mmt === 'meetingcancelled') return 'Cancellation';
  if (
    mmt === 'meetingaccepted' ||
    mmt === 'meetingtentativelyaccepted' ||
    mmt === 'meetingtenativelyaccepted' ||
    mmt === 'meetingdeclined'
  ) {
    return 'Response';
  }
  const odata = typeof rawOdataType === 'string' ? rawOdataType.trim().toLowerCase() : '';
  if (odata === '#microsoft.graph.eventmessageresponse' || odata.endsWith('.eventmessageresponse')) {
    return 'Response';
  }
  const rt = typeof rawResponseType === 'string' ? rawResponseType.trim().toLowerCase() : '';
  if (rt === 'accepted' || rt === 'tentativelyaccepted' || rt === 'tentative' || rt === 'declined') {
    return 'Response';
  }
  const reqType = typeof rawRequestType === 'string' ? rawRequestType.trim().toLowerCase() : '';
  if (
    reqType === 'fullupdate' ||
    reqType === 'informationalupdate' ||
    reqType === 'outdated'
  ) {
    return 'Update';
  }
  return 'Request';
}

function mapGraphResponseVerb(
  rawMeetingMessageType: unknown,
  rawResponseType: unknown,
  fallbackSubject: string | null | undefined,
): InboxMeetingResponseVerb | undefined {
  const mmt = typeof rawMeetingMessageType === 'string' ? rawMeetingMessageType.trim().toLowerCase() : '';
  if (mmt === 'meetingaccepted') return 'Accepted';
  if (mmt === 'meetingtentativelyaccepted' || mmt === 'meetingtenativelyaccepted') return 'Tentative';
  if (mmt === 'meetingdeclined') return 'Declined';

  const rt = typeof rawResponseType === 'string' ? rawResponseType.trim().toLowerCase() : '';
  if (rt === 'accepted') return 'Accepted';
  if (rt === 'tentativelyaccepted' || rt === 'tenativelyaccepted' || rt === 'tentative') return 'Tentative';
  if (rt === 'declined') return 'Declined';

  return InferMeetingResponseVerbFromSubject(fallbackSubject);
}

function normalizeFallbackPerson(
  person: InboxMeetingOrganizerModel | null | undefined,
): InboxMeetingOrganizerModel | undefined {
  if (!person) return undefined;
  const email = person.Email?.trim() ?? '';
  const name = person.Name?.trim() ?? '';
  if (!email && !name) return undefined;
  return { ...(name ? { Name: name } : {}), Email: email || name };
}

function personsHaveSameEmail(
  a: InboxMeetingOrganizerModel | undefined,
  b: InboxMeetingOrganizerModel | undefined,
): boolean {
  if (!a || !b) return false;
  const emailA = a.Email.trim().toLowerCase();
  const emailB = b.Email.trim().toLowerCase();
  return Boolean(emailA && emailB && emailA === emailB);
}

/**
 * Format a Microsoft Graph `patternedRecurrence` object into a concise human summary
 * (e.g., `"Every Monday"`, `"Every weekday"`, `"Every 2 weeks on Tuesday"`, `"Monthly"`).
 */
export function FormatGraphRecurrenceSummary(recurrence: unknown): string | undefined {
  if (!recurrence || typeof recurrence !== 'object' || Array.isArray(recurrence)) {
    return undefined;
  }
  const pattern = (recurrence as { pattern?: unknown }).pattern;
  if (!pattern || typeof pattern !== 'object' || Array.isArray(pattern)) {
    return undefined;
  }
  const p = pattern as { type?: unknown; interval?: unknown; daysOfWeek?: unknown };
  const type = typeof p.type === 'string' ? p.type.trim().toLowerCase() : '';
  if (!type) return undefined;
  const intervalRaw = typeof p.interval === 'number' && Number.isFinite(p.interval) ? Math.floor(p.interval) : 1;
  const interval = intervalRaw > 1 ? intervalRaw : 1;
  const days = Array.isArray(p.daysOfWeek)
    ? p.daysOfWeek
        .map((d) => (typeof d === 'string' ? GRAPH_DAY_NAME_MAP[d.trim().toLowerCase()] : undefined))
        .filter((d): d is string => Boolean(d))
    : [];

  if (type === 'daily') {
    return interval === 1 ? 'Daily' : `Every ${interval} days`;
  }
  if (type === 'weekly') {
    const isWeekdays =
      interval === 1 &&
      days.length === 5 &&
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].every((d) => days.includes(d));
    if (isWeekdays) return 'Every weekday';
    if (interval === 1 && days.length > 0) return `Every ${days.join(', ')}`;
    if (interval > 1 && days.length > 0) return `Every ${interval} weeks on ${days.join(', ')}`;
    return interval === 1 ? 'Weekly' : `Every ${interval} weeks`;
  }
  if (type === 'absolutemonthly' || type === 'relativemonthly') {
    return interval === 1 ? 'Monthly' : `Every ${interval} months`;
  }
  if (type === 'absoluteyearly' || type === 'relativeyearly') {
    return interval === 1 ? 'Yearly' : `Every ${interval} years`;
  }
  return undefined;
}

function mapGraphEmailToOrganizer(raw: GraphEmailAddress | null | undefined): InboxMeetingOrganizerModel | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const email = typeof raw.address === 'string' ? raw.address.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!email && !name) return undefined;
  return { ...(name ? { Name: name } : {}), Email: email || name };
}

function mapGraphAttendees(rawList: unknown): InboxMeetingAttendeeModel[] {
  if (!Array.isArray(rawList)) return [];
  const out: InboxMeetingAttendeeModel[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const att = item as GraphAttendee;
    const email = typeof att.emailAddress?.address === 'string' ? att.emailAddress.address.trim() : '';
    const name = typeof att.emailAddress?.name === 'string' ? att.emailAddress.name.trim() : '';
    if (!email && !name) continue;
    const key = (email || name).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...(name ? { Name: name } : {}),
      Email: email || name,
      Type: mapGraphAttendeeType(att.type),
      ResponseStatus: mapGraphResponseStatus(att.status?.response),
    });
  }
  return out;
}

function resolveGraphMyResponseStatus(
  event: GraphEventPayload | null | undefined,
  organizer: InboxMeetingOrganizerModel | undefined,
  attendees: ReadonlyArray<InboxMeetingAttendeeModel>,
  selfEmail: string | null | undefined,
): InboxMeetingResponseStatus {
  const fromEvent = event?.responseStatus?.response;
  if (typeof fromEvent === 'string' && fromEvent.trim()) {
    const mapped = mapGraphResponseStatus(fromEvent);
    if (mapped !== 'NotResponded' || fromEvent.trim().toLowerCase() === 'notresponded') {
      return mapped;
    }
  }
  const selfLower = (selfEmail ?? '').trim().toLowerCase();
  if (selfLower) {
    if (organizer && organizer.Email.trim().toLowerCase() === selfLower) {
      return 'Organizer';
    }
    const matchingAttendee = attendees.find((a) => a.Email.trim().toLowerCase() === selfLower);
    if (matchingAttendee?.ResponseStatus) {
      return matchingAttendee.ResponseStatus;
    }
  }
  return 'NotResponded';
}

function resolveGraphJoinUrl(
  event: GraphEventPayload | null | undefined,
  locationText: string | undefined,
  locationUri: string | undefined,
  fallbackBodyText: string | null | undefined,
): string | undefined {
  const explicitCandidates: unknown[] = [
    event?.onlineMeeting?.joinUrl,
    event?.onlineMeetingUrl,
    locationUri,
  ];
  for (const candidate of explicitCandidates) {
    const valid = ValidateSafeMeetingJoinUrl(candidate);
    if (valid) return valid;
  }
  const fromText =
    ExtractMeetingJoinUrlFromText(locationText) ?? ExtractMeetingJoinUrlFromText(fallbackBodyText);
  return fromText?.JoinUrl;
}

/**
 * Parse a Microsoft Graph `eventMessage` response (with optional `$expand=event`) into a
 * normalized {@link InboxMeetingInviteModel}. Gracefully handles partial payloads when Graph
 * omits `event` (e.g., deleted event or base eventMessage fallback).
 */
export function ParseOutlookGraphEventMessage(
  payload: unknown,
  options: ParseOutlookGraphEventOptions = {},
): InboxMeetingInviteModel | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const msg = payload as GraphEventMessagePayload;
  const event = msg.event && typeof msg.event === 'object' ? msg.event : null;
  const isAllDay = event?.isAllDay === true || msg.isAllDay === true;

  const parsedStart =
    parseGraphDateTimeZone(event?.start, isAllDay) ??
    parseGraphDateTimeZone(msg.startDateTime, isAllDay);
  const parsedEnd =
    parseGraphDateTimeZone(event?.end, isAllDay) ??
    parseGraphDateTimeZone(msg.endDateTime, isAllDay);

  if (!parsedStart) {
    return null;
  }

  const eventId = typeof event?.id === 'string' && event.id.trim() ? event.id.trim() : undefined;
  const uid = typeof event?.iCalUId === 'string' && event.iCalUId.trim() ? event.iCalUId.trim() : undefined;
  const title =
    (typeof event?.subject === 'string' && event.subject.trim()) ||
    (typeof msg.subject === 'string' && msg.subject.trim()) ||
    (options.FallbackSubject?.trim() || '(No Subject)');

  const locationObj = event?.location ?? msg.location;
  const locationText =
    typeof locationObj?.displayName === 'string' && locationObj.displayName.trim()
      ? locationObj.displayName.trim()
      : undefined;
  const locationUri =
    typeof locationObj?.locationUri === 'string' && locationObj.locationUri.trim()
      ? locationObj.locationUri.trim()
      : undefined;

  const joinUrl = resolveGraphJoinUrl(event, locationText, locationUri, options.FallbackBodyText);
  const joinProvider = joinUrl ? DetectMeetingJoinProvider(joinUrl) : undefined;
  const recurrenceSummary = FormatGraphRecurrenceSummary(event?.recurrence ?? msg.recurrence);
  const isCancelled = event?.isCancelled === true;
  const meetingMessageType = mapGraphMessageType(
    msg.meetingMessageType,
    msg.meetingRequestType,
    isCancelled,
    msg['@odata.type'],
    msg.responseType,
  );
  const eventOrganizer = mapGraphEmailToOrganizer(event?.organizer?.emailAddress);
  const fromPerson =
    mapGraphEmailToOrganizer(msg.from?.emailAddress) ?? normalizeFallbackPerson(options.FallbackFrom);
  const responder = meetingMessageType === 'Response' ? fromPerson : undefined;
  const responseVerb =
    meetingMessageType === 'Response'
      ? mapGraphResponseVerb(
          msg.meetingMessageType,
          msg.responseType,
          typeof msg.subject === 'string' && msg.subject.trim()
            ? msg.subject
            : options.FallbackSubject,
        )
      : undefined;
  // On Meeting Responses, `msg.from` is the responder — NEVER fall back to it as Organizer!
  const organizer =
    meetingMessageType === 'Response'
      ? eventOrganizer && !personsHaveSameEmail(eventOrganizer, responder)
        ? eventOrganizer
        : undefined
      : eventOrganizer ?? fromPerson;
  const attendees = mapGraphAttendees(event?.attendees);
  const myResponseStatus = resolveGraphMyResponseStatus(
    event,
    organizer,
    attendees,
    options.SelfEmail,
  );
  const canRespond =
    Boolean(eventId) &&
    meetingMessageType !== 'Cancellation' &&
    meetingMessageType !== 'Response' &&
    myResponseStatus !== 'Organizer';

  return {
    ...(eventId ? { EventID: eventId } : {}),
    ...(uid ? { UID: uid } : {}),
    Title: title,
    StartISO: parsedStart.ISO,
    EndISO: parsedEnd?.ISO ?? parsedStart.ISO,
    ...(parsedStart.TimeZone ? { TimeZone: parsedStart.TimeZone } : {}),
    ...(isAllDay ? { IsAllDay: true } : {}),
    ...(recurrenceSummary ? { RecurrenceSummary: recurrenceSummary } : {}),
    ...(locationText ? { Location: locationText } : {}),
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
