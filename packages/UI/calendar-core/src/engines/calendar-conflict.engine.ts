/**
 * Pure L0 cross-calendar conflict detection, self-invite exclusion, and timezone-aware
 * available-time slot suggestion engine.
 *
 * Half-open interval semantics `[start, end)`: back-to-back meetings (e.g., 1:00–2:00 and
 * 2:00–3:00) do NOT conflict. All-day events with `ShowAs` = `'busy'` or `'oof'` block
 * availability across their exact civil-day bounds.
 */

import type {
  CalendarConflictCheckResult,
  CalendarEventModel,
  CalendarFreeBusyInterval,
  CalendarShowAsKind,
  CalendarSuggestedTimeSlot,
} from '../types/calendar-models.js';
import { CalendarIdsEqual } from './calendar-ids.js';
import { ExtractAllDayCivilDateKey, GetZonedDayBoundsMs, AddCalendarDays } from './calendar-layout.engine.js';

/** Milliseconds in one minute. */
const MS_PER_MINUTE = 60_000; // SI conversion constant
/** Default working-day start hour in user's timezone for suggested meeting times (8:00 AM). */
const DEFAULT_WORK_START_HOUR = 8; // standard weekday business morning boundary
/** Default working-day end hour in user's timezone for suggested meeting times (6:00 PM / 18:00). */
const DEFAULT_WORK_END_HOUR = 18; // standard weekday business evening boundary
/** Default slot step increment in minutes when searching for free slots. */
const DEFAULT_SUGGEST_STEP_MINUTES = 30; // half-hour cadence matching Outlook & Google Calendar pickers
/** Default meeting duration in minutes when unspecified. */
const DEFAULT_SUGGEST_DURATION_MINUTES = 30; // standard quick-meeting length
/** Default maximum number of alternative slots returned to the UI. */
const DEFAULT_MAX_SUGGESTED_SLOTS = 3; // concise top-3 choices for Propose New Time & Create modal

/** Returns `true` when two half-open intervals `[aStart, aEnd)` and `[bStart, bEnd)` overlap. */
export function IntervalsOverlapHalfOpen(
  aStartMs: number,
  aEndMs: number,
  bStartMs: number,
  bEndMs: number,
): boolean {
  if (aEndMs <= aStartMs || bEndMs <= bStartMs) return false;
  return aStartMs < bEndMs && bStartMs < aEndMs;
}

/** Returns `true` when a `ShowAs` status blocks availability. */
export function DoesShowAsBlock(showAs: CalendarShowAsKind): boolean {
  return showAs === 'busy' || showAs === 'oof';
}

/** Returns `true` when a `ShowAs` status raises a non-blocking tentative warning. */
export function DoesShowAsWarnTentative(showAs: CalendarShowAsKind): boolean {
  return showAs === 'tentative';
}

/** Resolve effective epoch `[startMs, endMs)` for an event (using civil-day bounds in `timeZone` for all-day events). */
export function ResolveEventEffectiveBoundsMs(
  evt: CalendarEventModel,
  timeZone?: string,
): { StartMs: number; EndMs: number } | null {
  if (evt.IsAllDay) {
    const startKey = ExtractAllDayCivilDateKey(evt.StartIso);
    if (!startKey) return null;
    const rawEndKey = ExtractAllDayCivilDateKey(evt.EndIso);
    const exclusiveEndKey = rawEndKey && rawEndKey > startKey ? rawEndKey : AddCalendarDays(startKey, 1);
    const startBounds = GetZonedDayBoundsMs(startKey, timeZone);
    const endBounds = GetZonedDayBoundsMs(exclusiveEndKey, timeZone);
    return { StartMs: startBounds.StartMs, EndMs: endBounds.StartMs };
  }
  const s = new Date(evt.StartIso).getTime();
  const e = new Date(evt.EndIso).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return null;
  return { StartMs: s, EndMs: e };
}

/** Subject prefixes stripped iteratively when normalizing event titles for self-conflict deduplication. */
const MEETING_SUBJECT_PREFIX_WORDS: readonly string[] = [
  'updated invitation',
  'tentatively accepted',
  'invitation',
  'accepted',
  'declined',
  'tentative',
  'cancelled',
  'canceled',
  'fwd',
  'fw',
  're',
];

/** Masked or empty placeholder subjects that must never trigger subject-based self-exclusion. */
const GENERIC_NON_MATCHABLE_SUBJECTS = new Set([
  '(no subject)',
  '(no title)',
  'busy',
  'private',
]);

/**
 * Normalize an event or invite subject for self-conflict deduplication.
 * Strips leading mail/meeting prefixes (`Re:`, `Accepted:`, `Updated invitation:`, etc.)
 * in strict linear O(n) time, collapses whitespace, lowercases, and returns `''` for empty
 * or masked placeholders.
 */
export function NormalizeCalendarSubjectForSelfMatch(subject: string | null | undefined): string {
  const lowered = (subject ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  let start = 0;
  while (start < lowered.length) {
    while (start < lowered.length && lowered[start] === ' ') start++;
    const colonIdx = lowered.indexOf(':', start);
    if (colonIdx <= start) break;
    const prefix = lowered.slice(start, colonIdx).trim();
    if (!MEETING_SUBJECT_PREFIX_WORDS.includes(prefix)) break;
    start = colonIdx + 1;
  }
  const normalized = lowered.slice(start).trim();
  if (!normalized || GENERIC_NON_MATCHABLE_SUBJECTS.has(normalized)) {
    return '';
  }
  return normalized;
}

/** Target interval + scoped identity markers used to exclude the verified self-copy when checking invite conflicts. */
export interface ConflictTargetSpec {
  StartIso: string;
  EndIso: string;
  ExcludeEventID?: string | null;
  ExcludeExternalEventID?: string | null;
  /** Account ID scoping `ExcludeExternalEventID` so colliding provider IDs across accounts are never suppressed. */
  ExcludeAccountID?: string | null;
  /** Source ID scoping `ExcludeExternalEventID` to the exact calendar source. */
  ExcludeSourceID?: string | null;
  ExcludeICalUID?: string | null;
  /** Optional occurrence start timestamp paired with `ExcludeICalUID` so distinct occurrences of a series stay separate. */
  ExcludeOccurrenceStartIso?: string | null;
  /**
   * Optional event/invite title used as a fallback self-exclusion when combined with an exact
   * start+end timestamp match (prevents an invite or invite update without matching provider IDs
   * from conflicting with itself).
   */
  ExcludeSubject?: string | null;
  /** Optional set of blocking `SourceID` values (non-blocking shared calendars are ignored when provided). */
  BlockingSourceIDs?: ReadonlySet<string> | null;
  /** Optional caller IANA timezone used to resolve civil-day all-day boundaries consistently across server/client. */
  TimeZone?: string;
  /** Set true when the target interval itself is an all-day civil range. */
  IsAllDay?: boolean;
}

/** Result of evaluating a target window against a set of candidate calendar events. */
export interface EventConflictEvaluation {
  Conflicts: CalendarFreeBusyInterval[];
  TentativeWarnings: CalendarFreeBusyInterval[];
  HasBlockingConflict: boolean;
}

function isSameOccurrenceIcal(
  aIcal: string | null | undefined,
  aStartIso: string | null | undefined,
  bIcal: string | null | undefined,
  bStartIso: string | null | undefined,
): boolean {
  const normA = aIcal?.trim().toLowerCase();
  const normB = bIcal?.trim().toLowerCase();
  if (!normA || !normB || normA !== normB) return false;
  // When both start timestamps are parseable, verify they refer to the same occurrence instant
  if (aStartIso && bStartIso) {
    const msA = new Date(aStartIso).getTime();
    const msB = new Date(bStartIso).getTime();
    if (!Number.isNaN(msA) && !Number.isNaN(msB)) {
      return msA === msB;
    }
  }
  return true;
}

interface ResolvedSelfExclusionCriteria {
  ExcludeId: string | null;
  ExcludeExtId: string | null;
  ExcludeAccountId: string | null;
  ExcludeSourceId: string | null;
  ExcludeIcal: string | null;
  ExcludeOccStart: string;
  ExcludeNormSubject: string;
  TargetStartMs: number;
  TargetEndMs: number;
}

function matchesSelfExclusionByIdentity(
  evt: CalendarEventModel,
  criteria: ResolvedSelfExclusionCriteria,
): boolean {
  if (criteria.ExcludeId && CalendarIdsEqual(evt.ID, criteria.ExcludeId)) {
    return true;
  }
  const evtExtId = evt.ExternalEventID?.trim() || '';
  if (criteria.ExcludeExtId && evtExtId === criteria.ExcludeExtId) {
    const sourceMatches = criteria.ExcludeSourceId
      ? evt.SourceID === criteria.ExcludeSourceId
      : criteria.ExcludeAccountId
        ? CalendarIdsEqual(evt.AccountID, criteria.ExcludeAccountId)
        : true;
    // Never suppress a distinct event on another account/source or with a different non-empty ICalUID
    const distinctIcal = Boolean(
      criteria.ExcludeIcal && evt.ICalUID && evt.ICalUID.trim().toLowerCase() !== criteria.ExcludeIcal,
    );
    if (sourceMatches && !distinctIcal) return true;
  }
  const evtIcal = evt.ICalUID?.trim().toLowerCase() || '';
  if (criteria.ExcludeIcal && evtIcal === criteria.ExcludeIcal) {
    // Non-recurring single events with the same ICalUID are the same meeting even if rescheduled by an update.
    // Providers populate `SeriesID` on recurring instances (Graph `seriesMasterId`, Google `recurringEventId`),
    // so recurring occurrences require matching occurrence start to keep distinct occurrences separate.
    if (!evt.SeriesID) return true;
    if (isSameOccurrenceIcal(criteria.ExcludeIcal, criteria.ExcludeOccStart, evt.ICalUID, evt.StartIso)) {
      return true;
    }
  }
  return false;
}

function matchesSelfExclusionBySubjectAndWindow(
  evt: CalendarEventModel,
  bounds: { StartMs: number; EndMs: number },
  criteria: ResolvedSelfExclusionCriteria,
): boolean {
  if (!criteria.ExcludeNormSubject || evt.IsPrivate) return false;
  if (bounds.StartMs !== criteria.TargetStartMs || bounds.EndMs !== criteria.TargetEndMs) {
    return false;
  }
  // Never suppress two provably distinct events on the same calendar/account that carry different non-empty ICalUIDs
  // (e.g., two separate "Interview" meetings scheduled at the same 10:00-10:30 slot).
  const sourceMatches = criteria.ExcludeSourceId
    ? evt.SourceID === criteria.ExcludeSourceId
    : criteria.ExcludeAccountId
      ? CalendarIdsEqual(evt.AccountID, criteria.ExcludeAccountId)
      : true;
  const distinctIcal = Boolean(
    criteria.ExcludeIcal && evt.ICalUID && evt.ICalUID.trim().toLowerCase() !== criteria.ExcludeIcal,
  );
  if (sourceMatches && distinctIcal) {
    return false;
  }
  return NormalizeCalendarSubjectForSelfMatch(evt.Subject) === criteria.ExcludeNormSubject;
}

/**
 * Evaluate blocking conflicts and tentative warnings for `target` against `candidates`.
 * Respects `BlockingSourceIDs`, includes all-day `busy`/`oof` events, excludes cancelled/declined/free events,
 * and scopes self-invite exclusion by source/account, `ICalUID`, and normalized subject + exact time window.
 */
export function DetectEventConflicts(
  target: ConflictTargetSpec,
  candidates: ReadonlyArray<CalendarEventModel>,
): EventConflictEvaluation {
  let targetStart = new Date(target.StartIso).getTime();
  let targetEnd = new Date(target.EndIso).getTime();
  if (target.IsAllDay) {
    const sk = ExtractAllDayCivilDateKey(target.StartIso);
    if (sk) {
      const ekRaw = ExtractAllDayCivilDateKey(target.EndIso);
      const ek = ekRaw && ekRaw > sk ? ekRaw : AddCalendarDays(sk, 1);
      targetStart = GetZonedDayBoundsMs(sk, target.TimeZone).StartMs;
      targetEnd = GetZonedDayBoundsMs(ek, target.TimeZone).StartMs;
    }
  }
  if (Number.isNaN(targetStart) || Number.isNaN(targetEnd) || targetEnd <= targetStart) {
    return { Conflicts: [], TentativeWarnings: [], HasBlockingConflict: false };
  }

  const criteria: ResolvedSelfExclusionCriteria = {
    ExcludeId: target.ExcludeEventID?.trim() || null,
    ExcludeExtId: target.ExcludeExternalEventID?.trim() || null,
    ExcludeAccountId: target.ExcludeAccountID?.trim() || null,
    ExcludeSourceId: target.ExcludeSourceID?.trim() || null,
    ExcludeIcal: target.ExcludeICalUID?.trim().toLowerCase() || null,
    ExcludeOccStart: target.ExcludeOccurrenceStartIso ?? target.StartIso,
    ExcludeNormSubject: NormalizeCalendarSubjectForSelfMatch(target.ExcludeSubject),
    TargetStartMs: targetStart,
    TargetEndMs: targetEnd,
  };
  const blockingSet = target.BlockingSourceIDs ?? null;

  const conflicts: CalendarFreeBusyInterval[] = [];
  const tentativeWarnings: CalendarFreeBusyInterval[] = [];

  for (const evt of candidates) {
    if (evt.IsCancelled) continue;
    if (evt.ResponseStatus === 'Declined') continue;
    if (blockingSet && !blockingSet.has(evt.SourceID)) continue;
    // Skip transparent/free all-day events; keep busy & oof all-day events!
    if (evt.IsAllDay && !DoesShowAsBlock(evt.ShowAs)) continue;

    if (matchesSelfExclusionByIdentity(evt, criteria)) continue;

    const bounds = ResolveEventEffectiveBoundsMs(evt, target.TimeZone);
    if (!bounds || !IntervalsOverlapHalfOpen(targetStart, targetEnd, bounds.StartMs, bounds.EndMs)) {
      continue;
    }
    if (matchesSelfExclusionBySubjectAndWindow(evt, bounds, criteria)) continue;

    const interval: CalendarFreeBusyInterval = {
      SourceID: evt.SourceID,
      SourceLabel: evt.ProviderLabel,
      StartIso: new Date(bounds.StartMs).toISOString(),
      EndIso: new Date(bounds.EndMs).toISOString(),
      Status: evt.ShowAs,
      Subject: evt.IsPrivate ? 'Busy' : evt.Subject,
      EventID: evt.ID,
    };

    if (DoesShowAsBlock(evt.ShowAs)) {
      conflicts.push(interval);
    } else if (DoesShowAsWarnTentative(evt.ShowAs)) {
      tentativeWarnings.push(interval);
    }
  }

  return {
    Conflicts: conflicts,
    TentativeWarnings: tentativeWarnings,
    HasBlockingConflict: conflicts.length > 0,
  };
}

/**
 * Annotate a list of calendar events with `ConflictEventIDs` whenever two blocking events overlap
 * in time. Respects optional `blockingSourceIDs` and includes blocking all-day (`busy`/`oof`) events.
 * Returns new shallow-cloned objects without mutating inputs.
 */
export function AnnotateEventsWithConflicts(
  events: ReadonlyArray<CalendarEventModel>,
  blockingSourceIDs?: ReadonlySet<string> | null,
  timeZone?: string,
): CalendarEventModel[] {
  const activeBlocking = events.filter(
    (e) =>
      !e.IsCancelled &&
      e.ResponseStatus !== 'Declined' &&
      DoesShowAsBlock(e.ShowAs) &&
      (!blockingSourceIDs || blockingSourceIDs.has(e.SourceID)),
  );
  const conflictMap = new Map<string, string[]>();
  const precomputedBounds = activeBlocking.map((evt) => ResolveEventEffectiveBoundsMs(evt, timeZone));

  for (let i = 0; i < activeBlocking.length; i++) {
    const a = activeBlocking[i]!;
    const aBounds = precomputedBounds[i];
    if (!aBounds) continue;

    for (let j = i + 1; j < activeBlocking.length; j++) {
      const b = activeBlocking[j]!;
      const bBounds = precomputedBounds[j];
      if (!bBounds) continue;
      if (isSameOccurrenceIcal(a.ICalUID, a.StartIso, b.ICalUID, b.StartIso)) {
        continue; // Same occurrence mirrored across synced accounts is not a double-booking
      }

      if (IntervalsOverlapHalfOpen(aBounds.StartMs, aBounds.EndMs, bBounds.StartMs, bBounds.EndMs)) {
        conflictMap.set(a.ID, [...(conflictMap.get(a.ID) ?? []), b.ID]);
        conflictMap.set(b.ID, [...(conflictMap.get(b.ID) ?? []), a.ID]);
      }
    }
  }

  return events.map((evt) => {
    const ids = conflictMap.get(evt.ID);
    return ids && ids.length > 0 ? { ...evt, ConflictEventIDs: ids } : { ...evt, ConflictEventIDs: [] };
  });
}

/** Input options for computing cross-calendar suggested meeting times. */
export interface SuggestTimeSlotsOptions {
  WindowStartIso: string;
  WindowEndIso: string;
  BusyIntervals: ReadonlyArray<CalendarFreeBusyInterval>;
  DurationMinutes?: number;
  BufferMinutes?: number;
  StepMinutes?: number;
  WorkStartHour?: number;
  WorkEndHour?: number;
  MaxSlots?: number;
  AllSourcesComplete?: boolean;
  /** User's IANA timezone (e.g. `'America/Chicago'`) for working-hours evaluation and formatted labels. */
  TimeZone?: string;
}

function resolveValidTimeZone(tz?: string): string | undefined {
  const trimmed = tz?.trim();
  if (!trimmed) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format(new Date(0));
    return trimmed;
  } catch {
    return undefined;
  }
}

interface ZonedWallClock {
  Weekday: string;
  DayKey: string;
  MinutesOfDay: number;
}

function extractZonedWallClock(date: Date, formatter: Intl.DateTimeFormat): ZonedWallClock {
  const parts = formatter.formatToParts(date);
  let weekday = '';
  let year = '';
  let month = '';
  let day = '';
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    if (part.type === 'weekday') weekday = part.value;
    else if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'hour') hour = Number.parseInt(part.value, 10) % 24;
    else if (part.type === 'minute') minute = Number.parseInt(part.value, 10);
  }
  return {
    Weekday: weekday,
    DayKey: `${year}-${month}-${day}`,
    MinutesOfDay: hour * 60 + minute,
  };
}

/**
 * Compute ranked available meeting slots across ALL blocking calendars by subtracting the union of
 * busy/oof/tentative intervals (expanded by `BufferMinutes`) from weekday working hours evaluated
 * in the caller's IANA `TimeZone` (never assuming the server's runtime timezone).
 */
export function ComputeSuggestedTimeSlots(
  options: SuggestTimeSlotsOptions,
): CalendarSuggestedTimeSlot[] {
  const startMs = new Date(options.WindowStartIso).getTime();
  const endMs = new Date(options.WindowEndIso).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) return [];

  const timeZone = resolveValidTimeZone(options.TimeZone);
  const partsFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const dayLabelFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const timeLabelFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  });

  const durationMin = Math.max(15, options.DurationMinutes ?? DEFAULT_SUGGEST_DURATION_MINUTES);
  const bufferMs = Math.max(0, options.BufferMinutes ?? 0) * MS_PER_MINUTE;
  const stepMin = Math.max(15, options.StepMinutes ?? DEFAULT_SUGGEST_STEP_MINUTES);
  const workStartHour = options.WorkStartHour ?? DEFAULT_WORK_START_HOUR;
  const workEndHour = options.WorkEndHour ?? DEFAULT_WORK_END_HOUR;
  const maxSlots = Math.max(1, options.MaxSlots ?? DEFAULT_MAX_SUGGESTED_SLOTS);
  const durationMs = durationMin * MS_PER_MINUTE;
  const stepMs = stepMin * MS_PER_MINUTE;

  const blocked = options.BusyIntervals
    .filter((b) => DoesShowAsBlock(b.Status) || DoesShowAsWarnTentative(b.Status))
    .map((b) => ({
      start: new Date(b.StartIso).getTime() - bufferMs,
      end: new Date(b.EndIso).getTime() + bufferMs,
    }))
    .filter((b) => !Number.isNaN(b.start) && !Number.isNaN(b.end) && b.end > b.start);

  const slots: CalendarSuggestedTimeSlot[] = [];
  const firstCursor = Math.ceil(startMs / stepMs) * stepMs;

  for (let cursor = firstCursor; cursor + durationMs <= endMs && slots.length < maxSlots; cursor += stepMs) {
    const slotStart = new Date(cursor);
    const slotEnd = new Date(cursor + durationMs);
    const startClock = extractZonedWallClock(slotStart, partsFmt);
    const endClock = extractZonedWallClock(slotEnd, partsFmt);

    if (startClock.Weekday === 'Sat' || startClock.Weekday === 'Sun') continue;
    const crossesMidnight = startClock.DayKey !== endClock.DayKey;
    if (
      crossesMidnight ||
      startClock.MinutesOfDay < workStartHour * 60 ||
      endClock.MinutesOfDay > workEndHour * 60
    ) {
      continue;
    }

    const overlapsAny = blocked.some((b) => IntervalsOverlapHalfOpen(cursor, cursor + durationMs, b.start, b.end));
    if (!overlapsAny) {
      const dayText = dayLabelFmt.format(slotStart);
      const startTimeText = timeLabelFmt.format(slotStart);
      const endTimeText = timeLabelFmt.format(slotEnd);
      slots.push({
        StartIso: slotStart.toISOString(),
        EndIso: slotEnd.toISOString(),
        DurationMinutes: durationMin,
        Label: `${dayText}, ${startTimeText} – ${endTimeText}`,
        AllSourcesFree: options.AllSourcesComplete !== false,
      });
    }
  }

  return slots;
}

/**
 * Format a clear, honest status summary for a live invite conflict check.
 * NEVER claims "No conflicts" when `UncheckedSources` is non-empty or `IsComplete` is false.
 */
export function BuildInviteConflictSummaryLabel(
  result: CalendarConflictCheckResult,
  checkedSourceCount: number,
): { Tone: 'conflict' | 'warning' | 'clear' | 'incomplete'; Text: string } {
  const unchecked = result.UncheckedSources ?? [];
  const conflicts = result.Conflicts ?? [];
  const tentative = result.TentativeWarnings ?? [];
  const uncheckedSuffix =
    unchecked.length > 0
      ? ` · ${unchecked.length} calendar${unchecked.length === 1 ? '' : 's'} unchecked`
      : '';

  if (conflicts.length > 0) {
    const first = conflicts[0]!;
    const title = first.Subject?.trim() || 'Busy event';
    const extra = conflicts.length > 1 ? ` (+${conflicts.length - 1} more)` : '';
    return {
      Tone: 'conflict',
      Text: `Conflicts with ${title}${extra}${uncheckedSuffix}`,
    };
  }

  if (tentative.length > 0) {
    const first = tentative[0]!;
    const title = first.Subject?.trim() || 'Tentative event';
    return {
      Tone: 'warning',
      Text: `Overlaps tentative: ${title}${uncheckedSuffix}`,
    };
  }

  if (!result.IsComplete || unchecked.length > 0) {
    return {
      Tone: 'incomplete',
      Text: `No conflicts on checked calendars${uncheckedSuffix || ' · coverage incomplete'}`,
    };
  }

  return {
    Tone: 'clear',
    Text:
      checkedSourceCount > 1
        ? `No conflicts across ${checkedSourceCount} calendars`
        : 'No conflicts on your calendar',
  };
}
