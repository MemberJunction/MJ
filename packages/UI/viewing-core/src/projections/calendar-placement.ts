import { EntityFieldInfo, EntityFieldTSType, EntityInfo, IsDateOnlySQLType } from '@memberjunction/core';
import {
  AddDays as DisplayAddDays,
  BARE_DATE_PATTERN,
  CALENDAR_WEEK_DAYS as DISPLAY_CALENDAR_WEEK_DAYS,
  CalendarDayDelta as DisplayCalendarDayDelta,
  CalendarPlacementEngine,
  ClampShiftedIntervalEnd as DisplayClampShiftedIntervalEnd,
  DayKey as DisplayDayKey,
  FormatRescheduledDateValue as DisplayFormatRescheduledDateValue,
  ShiftDatePreservingTime as DisplayShiftDatePreservingTime,
  StartOfDay as DisplayStartOfDay,
  StartOfWeek as DisplayStartOfWeek,
  ToCalendarDate as DisplayToCalendarDate,
  type CalendarItem as DisplayCalendarItem,
  type DisplayFieldValue,
  type DisplayRecord,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import { ToDisplayRecord } from '../schema/sql-type-mapping.util.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `CalendarPlacementEngine`
 * and DST-safe date utilities, layered with MJ `EntityInfo` SQL-date awareness and `ViewingRecord` identity.
 */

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

/** A date field resolved for placement: its name, whether it holds a calendar day, and optional SQL type. */
export interface CalendarField {
  Name: string;
  DateOnly: boolean;
  /** Optional SQL column type (e.g. `'date'`, `'datetime'`, `'datetime2'`, `'datetimeoffset'`). */
  SqlType?: string;
}

/** Options controlling timestamp-preserving day shifts in {@link ShiftDatePreservingTime}. */
export interface ShiftDateOptions {
  /** True when the field holds a calendar day without time-of-day (`SQL date`). */
  DateOnly?: boolean;
  /** Optional SQL column type (e.g. `'date'` vs `'datetime'`/`'datetime2'`/`'datetimeoffset'`). */
  SqlType?: string;
  /** Optional original raw field value used to distinguish UTC/offset instants from local wall-clock strings. */
  OriginalRawValue?: ViewingFieldValue;
}

/** Optional SQL type overrides for {@link ComputeRescheduledDatePatch}. */
export interface RescheduleFieldSqlTypes {
  StartFieldSqlType?: string;
  EndFieldSqlType?: string;
}

/** Input parameters for {@link ComputeRescheduledDates}. */
export interface ComputeRescheduledDatesParams {
  StartDate: Date | ViewingFieldValue;
  EndDate?: Date | ViewingFieldValue | null;
  DeltaDays?: number;
  TargetDay?: Date;
  StartFieldSqlType?: string;
  EndFieldSqlType?: string;
  StartDateOnly?: boolean;
  EndDateOnly?: boolean;
}

/** Structured output of {@link ComputeRescheduledDates}. */
export interface ComputeRescheduledDatesResult {
  NewStart: Date;
  NewEnd: Date | null;
  FormattedStart: string;
  FormattedEnd: string | null;
  DeltaDays: number;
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
export const CALENDAR_WEEK_DAYS: string[] = [...DISPLAY_CALENDAR_WEEK_DAYS];

function toDateInput(value: ViewingFieldValue): DisplayFieldValue {
  if (value instanceof Date || typeof value === 'string' || typeof value === 'number') {
    return value;
  }
  return null;
}

function resolveDateOnlyFlag(
  sqlType?: string,
  explicitDateOnly?: boolean,
  rawValue?: ViewingFieldValue,
): boolean {
  if (sqlType && sqlType.trim().length > 0) {
    return IsDateOnlySQLType(sqlType);
  }
  if (typeof explicitDateOnly === 'boolean') {
    return explicitDateOnly;
  }
  return typeof rawValue === 'string' && BARE_DATE_PATTERN.test(rawValue.trim());
}

function toDisplayCalendarItem(item: CalendarItem): DisplayCalendarItem {
  return {
    Record: ToDisplayRecord(item.Record as Record<string, unknown>),
    Start: item.Start,
    FirstDay: item.FirstDay,
    LastDay: item.LastDay,
    AllDay: item.AllDay,
  };
}

function mapItemsWithOrigin(items: readonly CalendarItem[]): {
  DisplayItems: DisplayCalendarItem[];
  OriginByDisplay: Map<DisplayCalendarItem, CalendarItem>;
} {
  const originByDisplay = new Map<DisplayCalendarItem, CalendarItem>();
  const displayItems = items.map((item) => {
    const mapped = toDisplayCalendarItem(item);
    originByDisplay.set(mapped, item);
    return mapped;
  });
  return { DisplayItems: displayItems, OriginByDisplay: originByDisplay };
}

/** Local midnight of `date`'s day. */
export function StartOfDay(date: Date): Date {
  return DisplayStartOfDay(date);
}

/** `date`'s day moved by `days` (DST-safe: returns local midnight for calendar-day grid positioning). */
export function AddDays(date: Date, days: number): Date {
  return DisplayAddDays(date, days);
}

/** Computes the exact integer calendar-day difference (`toDay - fromDay`) independent of local DST transitions. */
export function CalendarDayDelta(fromDay: Date, toDay: Date): number {
  return DisplayCalendarDayDelta(fromDay, toDay);
}

/**
 * Shifts `date` by `deltaDays` while preserving wall-clock time-of-day across DST transitions
 * for timestamp fields and normalizing calendar days for SQL `date`-only fields.
 */
export function ShiftDatePreservingTime(
  date: Date,
  deltaDays: number,
  options?: ShiftDateOptions,
): Date {
  const dateOnly = resolveDateOnlyFlag(options?.SqlType, options?.DateOnly, options?.OriginalRawValue);
  return DisplayShiftDatePreservingTime(date, deltaDays, dateOnly);
}

/** Guards shifted `[start, end]` intervals against DST spring-forward gap inversions. */
export function ClampShiftedIntervalEnd(
  origStart: Date,
  origEnd: Date,
  newStart: Date,
  newEnd: Date,
  endDateOnly: boolean,
): Date {
  return DisplayClampShiftedIntervalEnd(origStart, origEnd, newStart, newEnd, endDateOnly);
}

/** Local midnight of the Monday that starts `date`'s week. */
export function StartOfWeek(date: Date): Date {
  return DisplayStartOfWeek(date);
}

/** A number unique to a local calendar day (`yyyymmdd`), used to key days in maps. */
export function DayKey(date: Date): number {
  return DisplayDayKey(date);
}

/** Parses a field value into a `Date`, mapping date-only values via UTC calendar day to local midnight. */
export function ToCalendarDate(value: ViewingFieldValue, dateOnly: boolean): Date | null {
  return DisplayToCalendarDate(toDateInput(value), dateOnly);
}

/** True for a date field a calendar can place records by (excludes `__mj_` audit stamps and `time`-only columns). */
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

/** Resolves the configured start and end fields against the entity. */
export function ResolveCalendarFields(
  entity: EntityInfo | null,
  config: CalendarViewConfig,
): { Start: CalendarField | null; End: CalendarField | null } {
  const dateFields = GetCalendarDateFields(entity);
  const byLowerName = new Map<string, EntityFieldInfo>(dateFields.map((f) => [f.Name.toLowerCase(), f]));
  const schema: IDatasetSchema = {
    Name: entity?.Name ?? '',
    DisplayName: entity?.Name ?? '',
    Fields: dateFields.map((f) => {
      const dateOnly = IsDateOnlySQLType(f.Type);
      return {
        Name: f.Name,
        DisplayName: f.DisplayName || f.Name,
        DataType: dateOnly ? 'date' : 'datetime',
        IsDateOnly: dateOnly,
      };
    }),
    KeyFields: [],
  };
  const resolved = CalendarPlacementEngine.ResolveFields(schema, config.startFieldName, config.endFieldName);
  const enrich = (field: { Name: string; DateOnly: boolean } | null): CalendarField | null => {
    if (!field) return null;
    const meta = byLowerName.get(field.Name.toLowerCase());
    return { Name: field.Name, DateOnly: field.DateOnly, ...(meta?.Type ? { SqlType: meta.Type } : {}) };
  };
  return { Start: enrich(resolved.Start), End: enrich(resolved.End) };
}

/** Places one record. Returns `null` when it has no valid start. */
export function BuildCalendarItem(
  record: ViewingRecord,
  start: CalendarField,
  end: CalendarField | null,
): CalendarItem | null {
  return BuildCalendarItems([record], start, end)[0] ?? null;
}

/** Places every record that has a valid start; records without one are omitted. */
export function BuildCalendarItems(
  records: ViewingRecord[],
  start: CalendarField | null,
  end: CalendarField | null,
): CalendarItem[] {
  if (!start) return [];
  const originByDisplay = new Map<DisplayRecord, ViewingRecord>();
  const displayRecords = records.map((rec) => {
    const mapped = ToDisplayRecord(rec as Record<string, unknown>);
    originByDisplay.set(mapped, rec);
    return mapped;
  });
  return CalendarPlacementEngine.BuildItems(displayRecords, start, end).map((item) => ({
    ...item,
    Record: originByDisplay.get(item.Record) ?? (item.Record as ViewingRecord),
  }));
}

/** The month grid's weeks (Monday-first) around `anchor`. */
export function GetMonthWeeks(anchor: Date): Date[][] {
  return CalendarPlacementEngine.GetMonthWeeks(anchor);
}

/** The days a layout shows: one day, the Monday-to-Sunday week, month grid, or 30-day agenda window. */
export function GetVisibleDays(mode: CalendarMode, anchor: Date): Date[] {
  return CalendarPlacementEngine.GetVisibleDays(mode, anchor);
}

/** Groups items onto the given days (keyed by {@link DayKey}). */
export function GroupItemsByDay(items: CalendarItem[], days: Date[]): Map<number, CalendarItem[]> {
  const byDay = new Map<number, CalendarItem[]>(days.map((d) => [DayKey(d), []]));
  for (const group of GroupItemsForAgenda(items, days)) {
    byDay.set(group.DayKey, group.Items);
  }
  return byDay;
}

/** Packs multi-day and single-day items into non-overlapping horizontal lane rows for a 7-day week. */
export function PackWeekSpanLanes(
  items: readonly CalendarItem[],
  weekDays: readonly Date[],
  maxVisibleLanes?: number,
): CalendarWeekSpanLayout {
  const { DisplayItems, OriginByDisplay } = mapItemsWithOrigin(items);
  const layout = CalendarPlacementEngine.PackWeekSpanLanes(DisplayItems, weekDays, maxVisibleLanes);
  const overflowByDay = new Map<number, CalendarItem[]>();
  for (const [dayKey, list] of layout.OverflowByDay.entries()) {
    overflowByDay.set(
      dayKey,
      list.map((d) => OriginByDisplay.get(d)!),
    );
  }
  return {
    VisibleSegments: layout.VisibleSegments.map((seg) => ({
      ...seg,
      Item: OriginByDisplay.get(seg.Item)!,
    })),
    OverflowByDay: overflowByDay,
  };
}

/** Groups items chronologically by day for Agenda mode, omitting empty days. */
export function GroupItemsForAgenda(
  items: readonly CalendarItem[],
  days: readonly Date[],
): CalendarAgendaDayGroup[] {
  const { DisplayItems, OriginByDisplay } = mapItemsWithOrigin(items);
  return CalendarPlacementEngine.GroupItemsForAgenda(DisplayItems, days).map((group) => ({
    Day: group.Day,
    DayKey: group.DayKey,
    Items: group.Items.map((d) => OriginByDisplay.get(d)!),
  }));
}

/**
 * Pure timestamp-preserving rescheduling helper for Calendar and Timeline drag operations.
 * Shifts `StartDate` (and optional `EndDate`) by `DeltaDays` or to `TargetDay`, preserving
 * time-of-day on datetime columns and keeping `NewEnd` as `null` when `EndDate` is absent.
 */
export function ComputeRescheduledDates(
  params: ComputeRescheduledDatesParams,
): ComputeRescheduledDatesResult | null {
  const startDateOnly = resolveDateOnlyFlag(
    params.StartFieldSqlType,
    params.StartDateOnly,
    params.StartDate instanceof Date ? undefined : params.StartDate,
  );
  const parsedStart =
    params.StartDate instanceof Date
      ? params.StartDate
      : ToCalendarDate(params.StartDate, startDateOnly);
  if (!parsedStart || Number.isNaN(parsedStart.getTime())) return null;

  const deltaDays =
    typeof params.DeltaDays === 'number' && Number.isFinite(params.DeltaDays)
      ? Math.round(params.DeltaDays)
      : params.TargetDay
        ? CalendarDayDelta(StartOfDay(parsedStart), StartOfDay(params.TargetDay))
        : 0;

  const newStart = DisplayShiftDatePreservingTime(parsedStart, deltaDays, startDateOnly);
  let newEnd: Date | null = null;
  let formattedEnd: string | null = null;

  if (params.EndDate !== null && params.EndDate !== undefined && params.EndDate !== '') {
    const endDateOnly = resolveDateOnlyFlag(
      params.EndFieldSqlType,
      params.EndDateOnly,
      params.EndDate instanceof Date ? undefined : params.EndDate,
    );
    const parsedEnd =
      params.EndDate instanceof Date ? params.EndDate : ToCalendarDate(params.EndDate, endDateOnly);
    if (parsedEnd && !Number.isNaN(parsedEnd.getTime())) {
      const shiftedEnd = DisplayShiftDatePreservingTime(parsedEnd, deltaDays, endDateOnly);
      newEnd = DisplayClampShiftedIntervalEnd(parsedStart, parsedEnd, newStart, shiftedEnd, endDateOnly);
      formattedEnd = DisplayFormatRescheduledDateValue(newEnd, endDateOnly);
    }
  }

  return {
    NewStart: newStart,
    NewEnd: newEnd,
    FormattedStart: DisplayFormatRescheduledDateValue(newStart, startDateOnly),
    FormattedEnd: formattedEnd,
    DeltaDays: deltaDays,
  };
}

/**
 * Computes shifted start/end field patch values when dragging a calendar event to `targetDay`.
 * Preserves time-of-day on datetime fields, respects each field's SQL date type independently,
 * and never invents an end date when `endField` is unconfigured or the record's end value is null.
 */
export function ComputeRescheduledDatePatch(
  item: CalendarItem,
  targetDay: Date,
  startField: CalendarField,
  endField: CalendarField | null,
  fieldSqlTypes?: RescheduleFieldSqlTypes,
): Record<string, string> {
  const startDateOnly = resolveDateOnlyFlag(
    fieldSqlTypes?.StartFieldSqlType ?? startField.SqlType,
    startField.DateOnly,
    item.Record[startField.Name],
  );
  const resolvedEnd = endField
    ? {
        Name: endField.Name,
        DateOnly: resolveDateOnlyFlag(
          fieldSqlTypes?.EndFieldSqlType ?? endField.SqlType,
          endField.DateOnly,
          item.Record[endField.Name],
        ),
      }
    : null;
  return CalendarPlacementEngine.ComputeRescheduledDatePatch(
    toDisplayCalendarItem(item),
    targetDay,
    { Name: startField.Name, DateOnly: startDateOnly },
    resolvedEnd,
  );
}

/** Formats a shifted `Date` as `YYYY-MM-DD` for date-only columns or ISO-8601 UTC for timestamps. */
export function FormatRescheduledDateValue(date: Date, dateOnly: boolean): string {
  return DisplayFormatRescheduledDateValue(date, dateOnly);
}

/** Moves the anchor one layout back (-1) or forward (1): a day, a week, a month, or a 30-day agenda page. */
export function ShiftAnchor(mode: CalendarMode, anchor: Date, step: -1 | 1): Date {
  return CalendarPlacementEngine.ShiftAnchor(mode, anchor, step);
}

/**
 * Class facade over the pure calendar placement, lane-packing, and agenda primitives.
 */
export class CalendarPlacement {
  public static readonly WeekDays = CALENDAR_WEEK_DAYS;
  public static StartOfDay = StartOfDay;
  public static AddDays = AddDays;
  public static CalendarDayDelta = CalendarDayDelta;
  public static ShiftDatePreservingTime = ShiftDatePreservingTime;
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
  public static ComputeRescheduledDates = ComputeRescheduledDates;
  public static ComputeRescheduledDatePatch = ComputeRescheduledDatePatch;
  public static FormatRescheduledDateValue = FormatRescheduledDateValue;
  public static ShiftAnchor = ShiftAnchor;
}
