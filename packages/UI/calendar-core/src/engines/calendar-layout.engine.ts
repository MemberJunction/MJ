/**
 * Pure L0 calendar layout, date-key, workweek, agenda grouping, and My Day summary engines.
 * Zero DOM, Angular, React, or MJ runtime dependencies — shared across Web (L1/L2R/L3A) and Mobile.
 *
 * Uses local calendar arithmetic (`new Date(y, m, d + 1, 0, 0, 0, 0)`) and local wall-clock
 * hours/minutes so Spring Forward (23h) and Fall Back (25h) DST transitions never shift cards
 * or double-include midnight boundary events.
 */

import type { CalendarEventModel } from '../types/calendar-models.js';
import { CalendarIdsEqual } from './calendar-ids.js';

/** Default start hour of the visible calendar time grid (7:00 AM). */
export const DEFAULT_CALENDAR_GRID_START_HOUR = 7; // standard business day opening hour for executive schedules
/** Default end hour of the visible calendar time grid (7:00 PM / 19:00). */
export const DEFAULT_CALENDAR_GRID_END_HOUR = 19; // covers early evening wrap-up meetings without excessive scrolling
/** Minimum rendered height in minutes so 15-minute cards stay legible & tappable. */
export const MIN_VISUAL_EVENT_DURATION_MINUTES = 28; // ensures subject + time fit cleanly without clipping
/** Maximum duration (in minutes) rendered as a single horizontal row (15-min & 30-min events). */
export const CALENDAR_SHORT_EVENT_MAX_MINUTES = 40; // prevents vertical text clipping on short timed cards
/** Maximum duration (in minutes) rendered as a compact two-line card before using spacious layout. */
export const CALENDAR_COMPACT_EVENT_MAX_MINUTES = 59; // 45-59 min cards use compact 2-line padding; >= 60 min uses spacious layout
/** Default number of days displayed in Agenda mode. */
export const DEFAULT_AGENDA_DAYS = 7; // full rolling week lookahead in Agenda view
/** Milliseconds in one minute. */
const MS_PER_MINUTE = 60_000; // SI conversion constant
/** Total nominal minutes in a 24-hour wall-clock day. */
const MINUTES_PER_DAY = 1_440; // 24 * 60 wall-clock minutes per day

/** Adaptive visual density tier for a timed calendar event card. */
export type CalendarEventCardDensity = 'short' | 'compact' | 'standard';

/** Resolve the adaptive density tier for a timed event card based on its rendered duration in minutes. */
export function ResolveCalendarEventCardDensity(durationMinutes: number): CalendarEventCardDensity {
  if (durationMinutes <= CALENDAR_SHORT_EVENT_MAX_MINUTES) {
    return 'short';
  }
  if (durationMinutes <= CALENDAR_COMPACT_EVENT_MAX_MINUTES) {
    return 'compact';
  }
  return 'standard';
}

/** Positioned timed event rectangle within a single day column (0..100 percentages). */
export interface PositionedCalendarEvent {
  Event: CalendarEventModel;
  TopPercent: number;
  HeightPercent: number;
  ColumnIndex: number;
  ColumnCount: number;
  DurationMinutes: number;
  StartMinuteOfDay: number;
  EndMinuteOfDay: number;
  IsClampedBefore: boolean;
  IsClampedAfter: boolean;
  /** Adaptive visual density tier (`short` <= 40m, `compact` 41-59m, `standard` >= 60m). */
  CardDensity: CalendarEventCardDensity;
}

/** One date column header in a Week or Day view. */
export interface CalendarDayColumn {
  DateKey: string;
  WeekdayShort: string;
  DayNumber: number;
  IsToday: boolean;
  IsWeekend: boolean;
}

/** One cell in a 6x7 (42-cell) mini-month calendar grid. */
export interface CalendarMiniMonthCell {
  DateKey: string;
  DayNumber: number;
  DayOfMonth: number;
  IsCurrentMonth: boolean;
  IsToday: boolean;
  IsSelected: boolean;
  EventCount: number;
}

/** Grouped events for one day in Agenda view. */
export interface CalendarAgendaDayGroup {
  DateKey: string;
  DayLabel: string;
  HeaderLabel: string;
  IsToday: boolean;
  AllDayEvents: CalendarEventModel[];
  TimedEvents: CalendarEventModel[];
}

/** Summary powering the collapsible "My Day" split rail beside the Inbox reader. */
export interface CalendarMyDaySummary {
  DateKey: string;
  CurrentEvent: CalendarEventModel | null;
  UpNextEvent: CalendarEventModel | null;
  MinutesUntilUpNext: number | null;
  SpotlightEvent: CalendarEventModel | null;
  SpotlightLabel: string | null;
  SpotlightRelativeLabel: string | null;
  AllDayEvents: CalendarEventModel[];
  LaterTodayEvents: CalendarEventModel[];
  EarlierTodayEvents: CalendarEventModel[];
  TotalTodayCount: number;
}

/** Format a local Date into a `YYYY-MM-DD` civil date key. */
export function FormatCalendarDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Extract a civil `YYYY-MM-DD` date key from an ISO string (preserving UTC civil date for all-day midnight timestamps). */
export function ExtractAllDayCivilDateKey(isoOrDate: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(isoOrDate.trim());
  return match ? match[1]! : null;
}

/** Parse a `YYYY-MM-DD` date key into a local-midnight `Date` (DST-safe). */
export function ParseCalendarDateKey(dateKey: string): Date {
  const parts = dateKey.split('-').map((n) => Number.parseInt(n, 10));
  const y = Number.isFinite(parts[0]) ? parts[0]! : new Date().getFullYear();
  const m = Number.isFinite(parts[1]) ? parts[1]! - 1 : 0;
  const d = Number.isFinite(parts[2]) ? parts[2]! : 1;
  return new Date(y, m, d, 0, 0, 0, 0);
}

/** Return exact local-midnight bounds `[startMs, nextMidnightMs)` using calendar arithmetic (DST-safe!). */
export function GetLocalDayBoundsMs(dateKey: string): { StartMs: number; EndMs: number } {
  const d = ParseCalendarDateKey(dateKey);
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0);
  return { StartMs: d.getTime(), EndMs: next.getTime() };
}

const MAX_CACHED_TZ_FORMATTERS = 64; // bounds cached Intl.DateTimeFormat instances across multi-tenant IANA zones
const ZONED_PARTS_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const DST_SEARCH_WINDOW_MS = 3 * 3_600_000; // +-3h covers every IANA DST transition (including 2h shifts)
const DST_SEARCH_RESOLUTION_MS = 1_000; // 1-second resolution for exact DST transition boundary

function getCachedZonedPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = ZONED_PARTS_FORMATTER_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    if (ZONED_PARTS_FORMATTER_CACHE.size >= MAX_CACHED_TZ_FORMATTERS) {
      const oldest = ZONED_PARTS_FORMATTER_CACHE.keys().next().value;
      if (oldest !== undefined) ZONED_PARTS_FORMATTER_CACHE.delete(oldest);
    }
    ZONED_PARTS_FORMATTER_CACHE.set(timeZone, fmt);
  }
  return fmt;
}

function getZonedDateAndWallMs(epochMs: number, fmt: Intl.DateTimeFormat): { DateKey: string; WallUtcMs: number } {
  const parts = fmt.formatToParts(new Date(epochMs));
  let y = 0;
  let m = 1;
  let d = 1;
  let hr = 0;
  let min = 0;
  let sec = 0;
  let yStr = '0000';
  let mStr = '01';
  let dStr = '01';
  for (const p of parts) {
    switch (p.type) {
      case 'year':
        yStr = p.value;
        y = Number.parseInt(p.value, 10);
        break;
      case 'month':
        mStr = p.value;
        m = Number.parseInt(p.value, 10);
        break;
      case 'day':
        dStr = p.value;
        d = Number.parseInt(p.value, 10);
        break;
      case 'hour':
        hr = Number.parseInt(p.value, 10);
        if (hr === 24) hr = 0;
        break;
      case 'minute':
        min = Number.parseInt(p.value, 10);
        break;
      case 'second':
        sec = Number.parseInt(p.value, 10);
        break;
    }
  }
  return {
    DateKey: `${yStr}-${mStr}-${dStr}`,
    WallUtcMs: Date.UTC(y, m - 1, d, hr, min, sec),
  };
}

function zonedMidnightToUtcMs(dateKey: string, timeZone: string): number | null {
  const parts = dateKey.split('-').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const targetWallMs = Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!, 0, 0, 0);
  try {
    const fmt = getCachedZonedPartsFormatter(timeZone);
    const pass1 = getZonedDateAndWallMs(targetWallMs, fmt);
    const candidate1 = targetWallMs - (pass1.WallUtcMs - targetWallMs);
    const pass2 = getZonedDateAndWallMs(candidate1, fmt);
    let candidate = targetWallMs - (pass2.WallUtcMs - candidate1);

    // Verify exact civil-day start: handles midnight DST spring-forward transitions where 00:00 does
    // not exist (e.g., America/Santiago 2026-09-06 jumping from 23:59:59 -> 01:00:00) and fall-back.
    const check = getZonedDateAndWallMs(candidate, fmt);
    const prevCheck = getZonedDateAndWallMs(candidate - DST_SEARCH_RESOLUTION_MS, fmt);
    if (check.DateKey === dateKey && prevCheck.DateKey < dateKey) {
      return candidate;
    }

    // Binary-search exact first whole second whose zoned civil date >= dateKey within +-3h
    let loSec = Math.floor((candidate - DST_SEARCH_WINDOW_MS) / DST_SEARCH_RESOLUTION_MS);
    let hiSec = Math.ceil((candidate + DST_SEARCH_WINDOW_MS) / DST_SEARCH_RESOLUTION_MS);
    while (loSec < hiSec) {
      const midSec = loSec + Math.floor((hiSec - loSec) / 2);
      const midDate = getZonedDateAndWallMs(midSec * DST_SEARCH_RESOLUTION_MS, fmt).DateKey;
      if (midDate < dateKey) {
        loSec = midSec + 1;
      } else {
        hiSec = midSec;
      }
    }
    return loSec * DST_SEARCH_RESOLUTION_MS;
  } catch {
    return null;
  }
}

/**
 * Return exact midnight-to-midnight bounds `[StartMs, EndMs)` for `dateKey` in an explicit IANA
 * `timeZone` (e.g., `'America/Los_Angeles'`), falling back to local midnight when omitted/invalid.
 * Uses 2-pass offset convergence so DST transitions never shift civil-day all-day boundaries.
 */
export function GetZonedDayBoundsMs(dateKey: string, timeZone?: string): { StartMs: number; EndMs: number } {
  const tz = timeZone?.trim();
  if (!tz) return GetLocalDayBoundsMs(dateKey);
  const startMs = zonedMidnightToUtcMs(dateKey, tz);
  const endMs = zonedMidnightToUtcMs(AddCalendarDays(dateKey, 1), tz);
  if (startMs !== null && endMs !== null && endMs > startMs) {
    return { StartMs: startMs, EndMs: endMs };
  }
  return GetLocalDayBoundsMs(dateKey);
}

/** Add `deltaDays` calendar days to a `YYYY-MM-DD` date key (DST-safe). */
export function AddCalendarDays(dateKey: string, deltaDays: number): string {
  const d = ParseCalendarDateKey(dateKey);
  d.setDate(d.getDate() + deltaDays);
  return FormatCalendarDateKey(d);
}

/** Return the Monday `YYYY-MM-DD` date key for the week containing `dateKey`. */
export function GetWeekStartMondayKey(dateKey: string): string {
  const d = ParseCalendarDateKey(dateKey);
  const dow = d.getDay(); // 0=Sun, 1=Mon, ...
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diffToMonday);
  return FormatCalendarDateKey(d);
}

/** Build the ordered column metadata for a 5-day workweek, 7-day full week, or 1-day view. */
export function BuildCalendarDayColumns(
  anchorDateKey: string,
  dayCount: 1 | 5 | 7,
  todayDateKey: string,
): CalendarDayColumn[] {
  const startKey = dayCount === 1 ? anchorDateKey : GetWeekStartMondayKey(anchorDateKey);
  const weekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const columns: CalendarDayColumn[] = [];
  for (let i = 0; i < dayCount; i++) {
    const key = AddCalendarDays(startKey, i);
    const d = ParseCalendarDateKey(key);
    const dow = d.getDay();
    columns.push({
      DateKey: key,
      WeekdayShort: weekdays[dow] ?? '',
      DayNumber: d.getDate(),
      IsToday: key === todayDateKey,
      IsWeekend: dow === 0 || dow === 6,
    });
  }
  return columns;
}

/** Build a 6x7 (42-cell) Monday-first mini-month grid with per-day event counts. */
export function BuildMiniMonthGrid(
  year: number,
  monthZeroBased: number,
  todayDateKey: string,
  selectedDateKey: string,
  events: ReadonlyArray<CalendarEventModel>,
): CalendarMiniMonthCell[] {
  const firstOfMonth = new Date(year, monthZeroBased, 1, 0, 0, 0, 0);
  const firstDow = firstOfMonth.getDay();
  const offsetToMonday = firstDow === 0 ? -6 : 1 - firstDow;
  const gridStart = new Date(year, monthZeroBased, 1 + offsetToMonday, 0, 0, 0, 0);

  const countByDay = new Map<string, number>();
  for (const evt of events) {
    if (evt.IsCancelled) continue;
    if (evt.IsAllDay) {
      const startKey = ExtractAllDayCivilDateKey(evt.StartIso);
      const endKey = ExtractAllDayCivilDateKey(evt.EndIso);
      if (!startKey) continue;
      const exclusiveEnd = endKey && endKey > startKey ? endKey : AddCalendarDays(startKey, 1);
      let cursor = startKey;
      let guard = 0;
      const maxSpanDays = 60; // bounded expansion for multi-day all-day events on mini-month
      while (cursor < exclusiveEnd && guard < maxSpanDays) {
        countByDay.set(cursor, (countByDay.get(cursor) ?? 0) + 1);
        cursor = AddCalendarDays(cursor, 1);
        guard++;
      }
      continue;
    }
    const start = new Date(evt.StartIso);
    if (Number.isNaN(start.getTime())) continue;
    const key = FormatCalendarDateKey(start);
    countByDay.set(key, (countByDay.get(key) ?? 0) + 1);
  }

  const cells: CalendarMiniMonthCell[] = [];
  const totalGridCells = 42; // 6 rows * 7 weekdays
  for (let i = 0; i < totalGridCells; i++) {
    const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i, 0, 0, 0, 0);
    const key = FormatCalendarDateKey(cellDate);
    cells.push({
      DateKey: key,
      DayNumber: cellDate.getDate(),
      DayOfMonth: cellDate.getDate(),
      IsCurrentMonth: cellDate.getMonth() === monthZeroBased && cellDate.getFullYear() === year,
      IsToday: key === todayDateKey,
      IsSelected: key === selectedDateKey,
      EventCount: countByDay.get(key) ?? 0,
    });
  }
  return cells;
}

/** Return true if an all-day event covers the civil `dateKey` (`[startDateKey, exclusiveEndDateKey)`). */
export function DoesAllDayEventCoverDate(evt: CalendarEventModel, dateKey: string): boolean {
  if (!evt.IsAllDay || evt.IsCancelled) return false;
  const startKey = ExtractAllDayCivilDateKey(evt.StartIso);
  if (!startKey) return false;
  const rawEndKey = ExtractAllDayCivilDateKey(evt.EndIso);
  const exclusiveEndKey = rawEndKey && rawEndKey > startKey ? rawEndKey : AddCalendarDays(startKey, 1);
  return dateKey >= startKey && dateKey < exclusiveEndKey;
}

/** Filter all-day events covering `dateKey`. */
export function GetAllDayEventsForDate(
  events: ReadonlyArray<CalendarEventModel>,
  dateKey: string,
): CalendarEventModel[] {
  return events.filter((evt) => DoesAllDayEventCoverDate(evt, dateKey));
}

/**
 * Lay out timed events for a single day into non-overlapping visual columns using DST-safe
 * local calendar day bounds (`[dayStart, nextDayStart)`) and wall-clock minutes.
 *
 * Column allocation uses `VisualEndMin` so consecutive 15-minute cards rendered with
 * `MIN_VISUAL_EVENT_DURATION_MINUTES` never overlap visually, while actual conflict detection
 * remains strictly on exact interval timestamps.
 */
export function LayoutTimedEventsForDay(
  events: ReadonlyArray<CalendarEventModel>,
  dateKey: string,
  startHour: number = DEFAULT_CALENDAR_GRID_START_HOUR,
  endHour: number = DEFAULT_CALENDAR_GRID_END_HOUR,
): PositionedCalendarEvent[] {
  const { StartMs: dayStartMs, EndMs: dayEndMs } = GetLocalDayBoundsMs(dateKey);
  const gridStartMin = Math.max(0, startHour * 60);
  const gridEndMin = Math.min(MINUTES_PER_DAY, Math.max(gridStartMin + 60, endHour * 60));
  const totalGridMinutes = gridEndMin - gridStartMin;

  interface Candidate {
    Event: CalendarEventModel;
    StartMin: number;
    EndMin: number;
    VisualEndMin: number;
    DurationMinutes: number;
    IsClampedBefore: boolean;
    IsClampedAfter: boolean;
  }

  const candidates: Candidate[] = [];
  for (const evt of events) {
    if (evt.IsCancelled || evt.IsAllDay) continue;
    const s = new Date(evt.StartIso).getTime();
    const e = new Date(evt.EndIso).getTime();
    if (Number.isNaN(s) || Number.isNaN(e) || e <= s) continue;
    // Exact half-open overlap with [dayStartMs, dayEndMs)
    if (s >= dayEndMs || e <= dayStartMs) continue;

    const clippedStart = Math.max(s, dayStartMs);
    const clippedEnd = Math.min(e, dayEndMs);

    // Wall-clock minutes (DST-safe: 9:00 AM on Mar 8 & Nov 1 always maps to 540 min)
    const startDt = new Date(clippedStart);
    const startMin =
      clippedStart <= dayStartMs
        ? 0
        : startDt.getHours() * 60 + startDt.getMinutes() + startDt.getSeconds() / 60;
    const endDt = new Date(clippedEnd);
    const endMin =
      clippedEnd >= dayEndMs
        ? MINUTES_PER_DAY
        : endDt.getHours() * 60 + endDt.getMinutes() + endDt.getSeconds() / 60;
    const durationMin = Math.max(1, Math.round((clippedEnd - clippedStart) / MS_PER_MINUTE));

    if (endMin <= gridStartMin || startMin >= gridEndMin) continue;

    const clampedStart = Math.max(gridStartMin, startMin);
    const clampedEnd = Math.min(gridEndMin, Math.max(clampedStart + 1, endMin));
    const visualEnd = Math.min(gridEndMin, Math.max(clampedEnd, clampedStart + MIN_VISUAL_EVENT_DURATION_MINUTES));

    candidates.push({
      Event: evt,
      StartMin: clampedStart,
      EndMin: clampedEnd,
      VisualEndMin: visualEnd,
      DurationMinutes: durationMin,
      IsClampedBefore: startMin < gridStartMin,
      IsClampedAfter: endMin > gridEndMin,
    });
  }

  candidates.sort((a, b) => a.StartMin - b.StartMin || b.VisualEndMin - a.VisualEndMin || a.Event.ID.localeCompare(b.Event.ID));

  // Partition into visually connected clusters using VisualEndMin so short adjacent cards never collide visually
  const clusters: Candidate[][] = [];
  let currentCluster: Candidate[] = [];
  let clusterMaxVisualEnd = -1;

  for (const item of candidates) {
    if (currentCluster.length === 0 || item.StartMin < clusterMaxVisualEnd) {
      currentCluster.push(item);
      clusterMaxVisualEnd = Math.max(clusterMaxVisualEnd, item.VisualEndMin);
    } else {
      clusters.push(currentCluster);
      currentCluster = [item];
      clusterMaxVisualEnd = item.VisualEndMin;
    }
  }
  if (currentCluster.length > 0) clusters.push(currentCluster);

  const positioned: PositionedCalendarEvent[] = [];
  for (const cluster of clusters) {
    const columnVisualEndTimes: number[] = [];
    const assignedCols: number[] = [];

    for (const item of cluster) {
      let colIndex = -1;
      for (let c = 0; c < columnVisualEndTimes.length; c++) {
        if ((columnVisualEndTimes[c] ?? Number.POSITIVE_INFINITY) <= item.StartMin) {
          colIndex = c;
          break;
        }
      }
      if (colIndex === -1) {
        colIndex = columnVisualEndTimes.length;
        columnVisualEndTimes.push(item.VisualEndMin);
      } else {
        columnVisualEndTimes[colIndex] = item.VisualEndMin;
      }
      assignedCols.push(colIndex);
    }

    const totalCols = Math.max(1, columnVisualEndTimes.length);
    for (let i = 0; i < cluster.length; i++) {
      const item = cluster[i]!;
      const topPct = ((item.StartMin - gridStartMin) / totalGridMinutes) * 100;
      const heightPct = ((item.VisualEndMin - item.StartMin) / totalGridMinutes) * 100;
      const visibleMinutes = Math.max(1, Math.round(item.EndMin - item.StartMin));
      const effectiveDensityMinutes = Math.min(item.DurationMinutes, visibleMinutes);
      positioned.push({
        Event: item.Event,
        TopPercent: Math.max(0, Math.min(100, topPct)),
        HeightPercent: Math.max(2, Math.min(100 - topPct, heightPct)),
        ColumnIndex: assignedCols[i]!,
        ColumnCount: totalCols,
        DurationMinutes: item.DurationMinutes,
        StartMinuteOfDay: Math.round(item.StartMin),
        EndMinuteOfDay: Math.round(item.EndMin),
        IsClampedBefore: item.IsClampedBefore,
        IsClampedAfter: item.IsClampedAfter,
        CardDensity: ResolveCalendarEventCardDensity(effectiveDensityMinutes),
      });
    }
  }

  return positioned;
}

/**
 * Compute current-time indicator vertical percentage (0..100) for a given day using wall-clock minutes
 * (DST-safe), or `null` if `now` is outside the visible grid window or on a different date.
 */
export function ComputeCurrentTimePercent(
  dateKey: string,
  now: Date,
  startHour: number = DEFAULT_CALENDAR_GRID_START_HOUR,
  endHour: number = DEFAULT_CALENDAR_GRID_END_HOUR,
): number | null {
  if (FormatCalendarDateKey(now) !== dateKey) return null;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const gridStartMin = startHour * 60;
  const gridEndMin = endHour * 60;
  if (nowMinutes < gridStartMin || nowMinutes > gridEndMin) return null;
  return ((nowMinutes - gridStartMin) / (gridEndMin - gridStartMin)) * 100;
}

/** Group events into chronologically ordered Agenda days starting at `startDateKey` (DST-safe half-open bounds). */
export function BuildAgendaDayGroups(
  events: ReadonlyArray<CalendarEventModel>,
  startDateKey: string,
  dayCount: number,
  todayDateKey: string,
): CalendarAgendaDayGroup[] {
  const groups: CalendarAgendaDayGroup[] = [];
  for (let i = 0; i < dayCount; i++) {
    const key = AddCalendarDays(startDateKey, i);
    const d = ParseCalendarDateKey(key);
    const { StartMs: dayStartMs, EndMs: dayEndMs } = GetLocalDayBoundsMs(key);
    const allDay = GetAllDayEventsForDate(events, key);
    const timed = events
      .filter((evt) => {
        if (evt.IsCancelled || evt.IsAllDay) return false;
        const s = new Date(evt.StartIso).getTime();
        const e = new Date(evt.EndIso).getTime();
        return !Number.isNaN(s) && !Number.isNaN(e) && e > s && s < dayEndMs && e > dayStartMs;
      })
      .sort((a, b) => new Date(a.StartIso).getTime() - new Date(b.StartIso).getTime());

    const label = d.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
    groups.push({
      DateKey: key,
      DayLabel: key === todayDateKey ? `Today · ${label}` : label,
      HeaderLabel: key === todayDateKey ? `Today · ${label}` : label,
      IsToday: key === todayDateKey,
      AllDayEvents: allDay,
      TimedEvents: timed,
    });
  }
  return groups;
}

/** Compute the My Day split-rail summary for a given day (DST-safe half-open bounds). */
export function ComputeMyDaySummary(
  events: ReadonlyArray<CalendarEventModel>,
  dateKey: string,
  now: Date,
): CalendarMyDaySummary {
  const { StartMs: dayStartMs, EndMs: dayEndMs } = GetLocalDayBoundsMs(dateKey);
  const nowMs = now.getTime();
  const isToday = FormatCalendarDateKey(now) === dateKey;

  const allDay = GetAllDayEventsForDate(events, dateKey);
  const timedToday = events
    .filter((evt) => {
      if (evt.IsCancelled || evt.IsAllDay) return false;
      const s = new Date(evt.StartIso).getTime();
      const e = new Date(evt.EndIso).getTime();
      return !Number.isNaN(s) && !Number.isNaN(e) && e > s && s < dayEndMs && e > dayStartMs;
    })
    .sort((a, b) => new Date(a.StartIso).getTime() - new Date(b.StartIso).getTime());

  let currentEvent: CalendarEventModel | null = null;
  let upNextEvent: CalendarEventModel | null = null;
  let minutesUntilUpNext: number | null = null;
  let spotlight: CalendarEventModel | null = null;
  let spotlightLabel: string | null = null;
  let spotlightRel: string | null = null;

  if (isToday) {
    const inProgress = timedToday.find((evt) => {
      const s = new Date(evt.StartIso).getTime();
      const e = new Date(evt.EndIso).getTime();
      return s <= nowMs && nowMs < e;
    });
    const upcoming = timedToday.find((evt) => new Date(evt.StartIso).getTime() > nowMs) ?? null;
    currentEvent = inProgress ?? null;
    upNextEvent = upcoming;
    if (upcoming) {
      minutesUntilUpNext = Math.max(1, Math.round((new Date(upcoming.StartIso).getTime() - nowMs) / MS_PER_MINUTE));
    }
    if (inProgress) {
      spotlight = inProgress;
      spotlightLabel = 'NOW';
      const remainingMin = Math.max(1, Math.round((new Date(inProgress.EndIso).getTime() - nowMs) / MS_PER_MINUTE));
      spotlightRel = `${remainingMin} min left`;
    } else if (upcoming) {
      spotlight = upcoming;
      spotlightLabel = 'UP NEXT';
      const minsUntil = minutesUntilUpNext ?? 1;
      spotlightRel = minsUntil < 60 ? `in ${minsUntil} min` : `in ${Math.floor(minsUntil / 60)}h ${minsUntil % 60}m`;
    }
  } else if (timedToday.length > 0) {
    upNextEvent = timedToday[0] ?? null;
    spotlight = upNextEvent;
    spotlightLabel = 'FIRST UP';
    spotlightRel = null;
  }

  const spotlightId = spotlight?.ID ?? null;
  const earlier: CalendarEventModel[] = [];
  const later: CalendarEventModel[] = [];
  for (const evt of timedToday) {
    if (spotlightId && CalendarIdsEqual(evt.ID, spotlightId)) continue;
    const endMs = new Date(evt.EndIso).getTime();
    if (isToday && endMs <= nowMs) {
      earlier.push(evt);
    } else {
      later.push(evt);
    }
  }

  return {
    DateKey: dateKey,
    CurrentEvent: currentEvent,
    UpNextEvent: upNextEvent,
    MinutesUntilUpNext: minutesUntilUpNext,
    SpotlightEvent: spotlight,
    SpotlightLabel: spotlightLabel,
    SpotlightRelativeLabel: spotlightRel,
    AllDayEvents: allDay,
    LaterTodayEvents: later,
    EarlierTodayEvents: earlier,
    TotalTodayCount: allDay.length + timedToday.length,
  };
}

/** Format a civil date range header (e.g. `Oct 12 – 16, 2026` or `Oct 29 – Nov 4, 2026`). */
export function FormatCalendarDateRangeLabel(startDateKey: string, endDateKey: string): string {
  const s = ParseCalendarDateKey(startDateKey);
  const e = ParseCalendarDateKey(endDateKey);
  if (startDateKey === endDateKey) {
    return s.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  }
  if (s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth()) {
    const month = s.toLocaleDateString('en-US', { month: 'long' });
    return `${month} ${s.getDate()} – ${e.getDate()}, ${s.getFullYear()}`;
  }
  const sText = s.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const eText = e.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${sText} – ${eText}`;
}

/** Return the ordered Monday–Friday (or 7-day) date keys for the week containing `anchorDateKey`. */
export function ComputeWorkweekDateKeys(anchorDateKey: string, includeWeekends: boolean = false): string[] {
  const monday = GetWeekStartMondayKey(anchorDateKey);
  const count = includeWeekends ? 7 : 5;
  const keys: string[] = [];
  for (let i = 0; i < count; i++) {
    keys.push(AddCalendarDays(monday, i));
  }
  return keys;
}

/** Compute 42-cell mini-month grid centered on the month of `anchorDateKey`. */
export function ComputeMiniMonthGrid(
  anchorDateKey: string,
  selectedDateKey: string,
  todayDateKey: string,
  events: ReadonlyArray<CalendarEventModel>,
  _weekStartDay: number = 1,
): CalendarMiniMonthCell[] {
  const anchor = ParseCalendarDateKey(anchorDateKey);
  return BuildMiniMonthGrid(anchor.getFullYear(), anchor.getMonth(), todayDateKey, selectedDateKey, events);
}

/** Alias of {@link GetAllDayEventsForDate} preserving existing L1/test consumers. */
export function ExtractAllDayEventsForDay(
  events: ReadonlyArray<CalendarEventModel>,
  dateKey: string,
): CalendarEventModel[] {
  return GetAllDayEventsForDate(events, dateKey);
}

/** Return 7 ordered date keys for the week containing `anchorDateKey` starting on `weekStartDay` (0=Sun, 1=Mon). */
export function ComputeWeekDateKeys(anchorDateKey: string, weekStartDay: number = 1): string[] {
  const d = ParseCalendarDateKey(anchorDateKey);
  const dow = d.getDay();
  const diff = (dow - weekStartDay + 7) % 7;
  const start = AddCalendarDays(anchorDateKey, -diff);
  const keys: string[] = [];
  for (let i = 0; i < 7; i++) {
    keys.push(AddCalendarDays(start, i));
  }
  return keys;
}
