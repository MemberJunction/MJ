import { EntityFieldInfo, EntityFieldTSType, EntityInfo, IsDateOnlySQLType } from '@memberjunction/core';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/**
 * Calendar view type — placement, continuous multi-day span-bar lane packing, and Agenda grouping.
 *
 * Pure L0 functions (no Angular or DOM dependency) that turn plain record rows into items on
 * calendar days. Weeks start on Monday (ISO 8601). Days are local-time midnights: a timestamp
 * field is an instant shown in the viewer's zone; a SQL `date` field is a calendar day and stays
 * on that day in every zone.
 */

/** Number of days in a standard calendar week. */
const DAYS_IN_WEEK = 7; // Calendar invariant: 7 days per week
/** Maximum number of week rows displayed in a Gregorian month grid. */
const MAX_MONTH_WEEKS = 6; // Calendar invariant: at most 6 week rows span any month
/** Default visible event lanes per week row before collapsing extras into "+N more". */
const DEFAULT_MAX_VISIBLE_LANES = 3; // UX density: fits comfortably inside standard month-cell height
/** Default number of days displayed forward in Agenda mode. */
const DEFAULT_AGENDA_WINDOW_DAYS = 30; // UX balance: one month horizon for chronological agenda scan

const WEEK_DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

/** The four calendar layouts. */
export type CalendarMode = 'day' | 'week' | 'month' | 'agenda';

/**
 * The persisted configuration for the Calendar view type.
 */
export interface CalendarViewConfig {
  /** The date field a record starts on. Defaults to the entity's first date field. */
  startFieldName?: string; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
  /** Optional date field a record ends on; with it a record spans its days. */
  endFieldName?: string; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
  /** The layout the view opens in. Defaults to `'month'`. */
  mode?: CalendarMode; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
  /** Optional categorical field used to color-code event pills. */
  colorByField?: string; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
  /** Optional explicit title field rendered on event pills. */
  titleField?: string; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
  /** Show collapsible Mini-Month jump navigator sidebar. */
  showMiniMonth?: boolean; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
  /** Enable FLS-guarded drag-to-reschedule across day cells. */
  allowDragReschedule?: boolean; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
  /** Enable clicking empty slots to quick-create records. */
  enableQuickCreate?: boolean; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
  /** Maximum visible stacked lanes per month day cell before showing `+N more`. */
  maxEventsPerDayCell?: number; // case-violation-ok-legacy-back-compat: persisted view-type config keys are camelCase in DisplayState.viewTypeConfigs
}

/** A date field resolved for placement: its name and whether it holds a calendar day. */
export interface CalendarField {
  Name: string;
  DateOnly: boolean;
}

/** A record resolved to the days it covers. */
export interface CalendarItem {
  /** The raw row, emitted as-is on select/open. */
  Record: ViewingRecord;
  /** The start: an instant, or local midnight of the stored day for a date-only field. */
  Start: Date;
  /** Local midnight of the first day the item sits on. */
  FirstDay: Date;
  /** Local midnight of the last day the item sits on (inclusive). */
  LastDay: Date;
  /** True when the start field is date-only, so the item has no time of day. */
  AllDay: boolean;
}

/** A single continuous horizontal bar placed inside a 7-day calendar week row. */
export interface CalendarWeekSpanSegment {
  Item: CalendarItem;
  /** Zero-based start column inside the week (`0..6`). */
  StartCol: number;
  /** Number of columns spanned inside this week (`1..7`). */
  SpanCols: number;
  /** Zero-based vertical stacking lane index (`0..maxVisibleLanes-1`). */
  LaneIndex: number;
  /** True if the event started before Monday of this week. */
  ContinuesBefore: boolean;
  /** True if the event continues past Sunday of this week. */
  ContinuesAfter: boolean;
}

/** Result of {@link PackWeekSpanLanes} for a single week row. */
export interface CalendarWeekSpanLayout {
  /** Visible continuous bar segments positioned in CSS Grid columns. */
  VisibleSegments: CalendarWeekSpanSegment[];
  /** Hidden overflow items grouped by {@link DayKey} for the `+N more` popover. */
  OverflowByDay: Map<number, CalendarItem[]>;
}

/** Single day group inside Agenda mode. */
export interface CalendarAgendaDayGroup {
  Day: Date;
  DayKey: number;
  Items: CalendarItem[];
}

/** Day-of-week labels in Monday-first order. */
export const CALENDAR_WEEK_DAYS: string[] = [...WEEK_DAYS.slice(1), WEEK_DAYS[0]];

/** Local midnight of `date`'s day. */
export function StartOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** `date`'s day moved by `days` (DST-safe: works on the calendar fields, not milliseconds). */
export function AddDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Local midnight of the Monday that starts `date`'s week. */
export function StartOfWeek(date: Date): Date {
  return AddDays(date, -((date.getDay() + (DAYS_IN_WEEK - 1)) % DAYS_IN_WEEK));
}

/** A number unique to a local calendar day (`yyyymmdd`), used to key days in maps. */
export function DayKey(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

/**
 * Parses a field value into a `Date`. A date-only value arrives as UTC midnight (or a bare
 * `yyyy-mm-dd` string); its UTC calendar day becomes local midnight. Returns `null` for empty
 * or invalid values.
 */
export function ToCalendarDate(value: ViewingFieldValue, dateOnly: boolean): Date | null {
  if (value == null || value === '') {
    return null;
  }
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : null;
  if (!date || Number.isNaN(date.getTime())) {
    return null;
  }
  return dateOnly ? new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) : date;
}

/**
 * True for a date field a calendar can place records by (excludes `__mj_` audit stamps and `time`-only columns).
 */
export function IsCalendarDateField(field: EntityFieldInfo): boolean {
  const type = (field.Type ?? '').trim().toLowerCase();
  const isTimeOnly = type === 'time' || type.startsWith('time with');
  return (
    field.TSType === EntityFieldTSType.Date &&
    !isTimeOnly &&
    !field.Name.toLowerCase().startsWith('__mj_')
  );
}

/** The entity's date fields: `DefaultInView` ones first, each group ordered by `Sequence`. */
export function GetCalendarDateFields(entity: EntityInfo | null): EntityFieldInfo[] {
  const dateFields = entity?.Fields.filter(IsCalendarDateField) ?? [];
  const bySequence = (a: EntityFieldInfo, b: EntityFieldInfo) => a.Sequence - b.Sequence;
  return [
    ...dateFields.filter((f) => f.DefaultInView).sort(bySequence),
    ...dateFields.filter((f) => !f.DefaultInView).sort(bySequence),
  ];
}

/**
 * Resolves the configured start and end fields against the entity.
 */
export function ResolveCalendarFields(
  entity: EntityInfo | null,
  config: CalendarViewConfig
): { Start: CalendarField | null; End: CalendarField | null } {
  const dateFields = GetCalendarDateFields(entity);
  const find = (name?: string) =>
    name ? dateFields.find((f) => f.Name.toLowerCase() === name.toLowerCase()) : undefined;
  const start = find(config.startFieldName) ?? dateFields[0];
  const end = find(config.endFieldName);
  const toField = (f: EntityFieldInfo | undefined): CalendarField | null =>
    f ? { Name: f.Name, DateOnly: IsDateOnlySQLType(f.Type) } : null;
  return { Start: toField(start), End: end && end !== start ? toField(end) : null };
}

/**
 * Places one record. Returns `null` when it has no valid start.
 */
export function BuildCalendarItem(
  record: ViewingRecord,
  start: CalendarField,
  end: CalendarField | null
): CalendarItem | null {
  const startDate = ToCalendarDate(record[start.Name], start.DateOnly);
  if (!startDate) {
    return null;
  }
  const firstDay = StartOfDay(startDate);
  const endDate = end ? ToCalendarDate(record[end.Name], end.DateOnly) : null;
  let lastDay = firstDay;
  if (end && endDate && endDate.getTime() > startDate.getTime()) {
    lastDay = end.DateOnly ? StartOfDay(endDate) : StartOfDay(new Date(endDate.getTime() - 1));
  }
  return {
    Record: record,
    Start: startDate,
    FirstDay: firstDay,
    LastDay: lastDay,
    AllDay: start.DateOnly,
  };
}

/** Places every record that has a valid start; records without one are omitted. */
export function BuildCalendarItems(
  records: ViewingRecord[],
  start: CalendarField | null,
  end: CalendarField | null
): CalendarItem[] {
  if (!start) {
    return [];
  }
  const items: CalendarItem[] = [];
  for (const record of records) {
    const item = BuildCalendarItem(record, start, end);
    if (item) {
      items.push(item);
    }
  }
  return items;
}

/** The month grid's weeks (Monday-first) around `anchor`. */
export function GetMonthWeeks(anchor: Date): Date[][] {
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  const weekStartsOn = 1;
  const startDate = new Date(year, month, 1);
  startDate.setDate(
    startDate.getDate() - ((startDate.getDay() - weekStartsOn + DAYS_IN_WEEK) % DAYS_IN_WEEK)
  );
  const weeks: Date[][] = [];
  const current = new Date(startDate);
  for (let w = 0; w < MAX_MONTH_WEEKS; w++) {
    const week: Date[] = [];
    for (let d = 0; d < DAYS_IN_WEEK; d++) {
      week.push(StartOfDay(current));
      current.setDate(current.getDate() + 1);
    }
    weeks.push(week);
    if (current.getMonth() !== month && current.getDay() === weekStartsOn) {
      break;
    }
  }
  return weeks;
}

/** The days a layout shows: one day, the Monday-to-Sunday week, month grid, or 30-day agenda window. */
export function GetVisibleDays(mode: CalendarMode, anchor: Date): Date[] {
  if (mode === 'day') {
    return [StartOfDay(anchor)];
  }
  if (mode === 'week') {
    const monday = StartOfWeek(anchor);
    return Array.from({ length: DAYS_IN_WEEK }, (_, i) => AddDays(monday, i));
  }
  if (mode === 'agenda') {
    const start = StartOfDay(anchor);
    return Array.from({ length: DEFAULT_AGENDA_WINDOW_DAYS }, (_, i) => AddDays(start, i));
  }
  return GetMonthWeeks(anchor).flat();
}

/**
 * Groups items onto the given days (keyed by {@link DayKey}).
 */
export function GroupItemsByDay(items: CalendarItem[], days: Date[]): Map<number, CalendarItem[]> {
  const byDay = new Map<number, CalendarItem[]>(days.map((d) => [DayKey(d), []]));
  if (days.length === 0) {
    return byDay;
  }
  const rangeFirst = days[0];
  const rangeLast = days[days.length - 1];
  for (const item of items) {
    if (item.LastDay < rangeFirst || item.FirstDay > rangeLast) {
      continue;
    }
    const last = item.LastDay < rangeLast ? item.LastDay : rangeLast;
    for (
      let day = item.FirstDay > rangeFirst ? item.FirstDay : rangeFirst;
      day <= last;
      day = AddDays(day, 1)
    ) {
      byDay.get(DayKey(day))?.push(item);
    }
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => a.Start.getTime() - b.Start.getTime());
  }
  return byDay;
}

/**
 * Packs multi-day and single-day items into non-overlapping horizontal lane rows for a 7-day week.
 * Longer multi-day bars pack first so continuous spanning bars remain visually unbroken; items
 * exceeding `maxVisibleLanes` are collected per day in `OverflowByDay` for `+N more` popovers.
 */
export function PackWeekSpanLanes(
  items: readonly CalendarItem[],
  weekDays: readonly Date[],
  maxVisibleLanes: number = DEFAULT_MAX_VISIBLE_LANES
): CalendarWeekSpanLayout {
  const overflowByDay = new Map<number, CalendarItem[]>();
  for (const day of weekDays) {
    overflowByDay.set(DayKey(day), []);
  }
  if (weekDays.length === 0) {
    return { VisibleSegments: [], OverflowByDay: overflowByDay };
  }

  const weekStart = StartOfDay(weekDays[0]);
  const weekEnd = StartOfDay(weekDays[weekDays.length - 1]);
  const dayKeyToCol = new Map<number, number>();
  weekDays.forEach((d, idx) => dayKeyToCol.set(DayKey(d), idx));

  const candidates: Array<{
    Item: CalendarItem;
    StartCol: number;
    EndCol: number;
    SpanCols: number;
    ContinuesBefore: boolean;
    ContinuesAfter: boolean;
  }> = [];

  for (const item of items) {
    if (item.LastDay < weekStart || item.FirstDay > weekEnd) continue;
    const clampedStart = item.FirstDay < weekStart ? weekStart : item.FirstDay;
    const clampedEnd = item.LastDay > weekEnd ? weekEnd : item.LastDay;
    const startCol = dayKeyToCol.get(DayKey(clampedStart)) ?? 0;
    const endCol = dayKeyToCol.get(DayKey(clampedEnd)) ?? weekDays.length - 1;
    candidates.push({
      Item: item,
      StartCol: startCol,
      EndCol: endCol,
      SpanCols: endCol - startCol + 1,
      ContinuesBefore: item.FirstDay < weekStart,
      ContinuesAfter: item.LastDay > weekEnd,
    });
  }

  // Sort by StartCol ascending, then longer span first, then chronological Start time
  candidates.sort((a, b) => {
    if (a.StartCol !== b.StartCol) return a.StartCol - b.StartCol;
    if (b.SpanCols !== a.SpanCols) return b.SpanCols - a.SpanCols;
    return a.Item.Start.getTime() - b.Item.Start.getTime();
  });

  const laneOccupancy: boolean[][] = [];
  const visibleSegments: CalendarWeekSpanSegment[] = [];

  for (const seg of candidates) {
    let assignedLane = -1;
    for (let lane = 0; lane < maxVisibleLanes; lane++) {
      if (!laneOccupancy[lane]) {
        laneOccupancy[lane] = Array(weekDays.length).fill(false);
      }
      let free = true;
      for (let col = seg.StartCol; col <= seg.EndCol; col++) {
        if (laneOccupancy[lane][col]) {
          free = false;
          break;
        }
      }
      if (free) {
        for (let col = seg.StartCol; col <= seg.EndCol; col++) {
          laneOccupancy[lane][col] = true;
        }
        assignedLane = lane;
        break;
      }
    }

    if (assignedLane >= 0) {
      visibleSegments.push({
        Item: seg.Item,
        StartCol: seg.StartCol,
        SpanCols: seg.SpanCols,
        LaneIndex: assignedLane,
        ContinuesBefore: seg.ContinuesBefore,
        ContinuesAfter: seg.ContinuesAfter,
      });
    } else {
      for (let col = seg.StartCol; col <= seg.EndCol; col++) {
        overflowByDay.get(DayKey(weekDays[col]))?.push(seg.Item);
      }
    }
  }

  return { VisibleSegments: visibleSegments, OverflowByDay: overflowByDay };
}

/**
 * Groups items chronologically by day for Agenda mode, omitting empty days.
 */
export function GroupItemsForAgenda(
  items: readonly CalendarItem[],
  days: readonly Date[]
): CalendarAgendaDayGroup[] {
  const byDay = GroupItemsByDay([...items], [...days]);
  const groups: CalendarAgendaDayGroup[] = [];
  for (const day of days) {
    const key = DayKey(day);
    const list = byDay.get(key);
    if (list && list.length > 0) {
      groups.push({ Day: day, DayKey: key, Items: list });
    }
  }
  return groups;
}

/**
 * Computes shifted start/end field patch values when dragging a calendar event to `targetDay`.
 */
export function ComputeRescheduledDatePatch(
  item: CalendarItem,
  targetDay: Date,
  startField: CalendarField,
  endField: CalendarField | null
): Record<string, string> {
  const deltaDays = Math.round(
    (StartOfDay(targetDay).getTime() - item.FirstDay.getTime()) / (24 * 60 * 60 * 1000)
  );
  const nextStart = AddDays(item.Start, deltaDays);
  const patch: Record<string, string> = {
    [startField.Name]: formatPatchDate(nextStart, startField.DateOnly),
  };
  if (endField) {
    const origEnd = ToCalendarDate(item.Record[endField.Name], endField.DateOnly);
    if (origEnd) {
      const nextEnd = AddDays(origEnd, deltaDays);
      patch[endField.Name] = formatPatchDate(nextEnd, endField.DateOnly);
    }
  }
  return patch;
}

function formatPatchDate(date: Date, dateOnly: boolean): string {
  if (dateOnly) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return date.toISOString();
}

/** Moves the anchor one layout back (-1) or forward (1): a day, a week, a month, or a 30-day agenda page. */
export function ShiftAnchor(mode: CalendarMode, anchor: Date, step: -1 | 1): Date {
  if (mode === 'month') {
    return new Date(anchor.getFullYear(), anchor.getMonth() + step, 1);
  }
  if (mode === 'agenda') {
    return AddDays(anchor, DEFAULT_AGENDA_WINDOW_DAYS * step);
  }
  return AddDays(anchor, mode === 'week' ? DAYS_IN_WEEK * step : step);
}

/**
 * Class facade over the pure calendar placement, lane-packing, and agenda primitives.
 */
export class CalendarPlacement {
  public static readonly WeekDays = CALENDAR_WEEK_DAYS;
  public static StartOfDay = StartOfDay;
  public static AddDays = AddDays;
  public static StartOfWeek = StartOfWeek;
  public static DayKey = DayKey;
  public static ToCalendarDate = ToCalendarDate;
  public static IsCalendarDateField = IsCalendarDateField;
  public static GetCalendarDateFields = GetCalendarDateFields;
  public static ResolveCalendarFields = ResolveCalendarFields;
  public static BuildCalendarItem = BuildCalendarItem;
  public static BuildCalendarItems = BuildCalendarItems;
  public static GetMonthWeeks = GetMonthWeeks;
  public static GetVisibleDays = GetVisibleDays;
  public static GroupItemsByDay = GroupItemsByDay;
  public static PackWeekSpanLanes = PackWeekSpanLanes;
  public static GroupItemsForAgenda = GroupItemsForAgenda;
  public static ComputeRescheduledDatePatch = ComputeRescheduledDatePatch;
  public static ShiftAnchor = ShiftAnchor;
}
