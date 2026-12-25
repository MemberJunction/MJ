import { EntityFieldInfo, EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import {
  AddDays,
  BARE_DATE_PATTERN,
  FormatRescheduledDateValue,
  MS_PER_DAY,
  ShiftDatePreservingTime as DisplayShiftDatePreservingTime,
  StartOfDay,
  TimelineProjectionEngine,
} from '@memberjunction/display-core';
import type { TimelineZoomLevel } from '../types/view-config-schemas.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import { ComputeRescheduledDates, ToCalendarDate } from './calendar-placement.js';

/** Minimum visual bar width percentage so single-day milestones remain clickable. */
const MIN_BAR_WIDTH_PCT = 1.5; // UX accessibility: ensures 1-day bars remain selectable on wide zoom scales
/** Default duration in days when an entity has no EndDate field. */
const DEFAULT_SINGLE_POINT_DURATION_DAYS = 1; // Schedule invariant: 1-day default duration for point events
/** Default empty-projection window length in days when FLS denies the start field. */
const EMPTY_WINDOW_SPAN_DAYS = 30; // UX default: 1-month empty timeline window
/** Leading days padded before anchor when no valid records exist. */
const EMPTY_WINDOW_LEAD_DAYS = 7; // UX default: 1-week lookback before anchor date
/** Padding days around data min/max dates per zoom level. */
const DATA_PAD_DAYS_BY_ZOOM: Readonly<Record<TimelineZoomLevel, number>> = {
  day: 2, // UX: 2-day breathing margin on daily scale
  week: 7, // UX: 1-week breathing margin on weekly scale
  month: 14, // UX: 2-week breathing margin on monthly scale
  quarter: 30, // UX: 1-month breathing margin on quarterly scale
  year: 30, // UX: 1-month breathing margin on yearly scale
};
/** Forward horizon days when no bars are present, keyed by zoom level. */
const EMPTY_HORIZON_DAYS_BY_ZOOM: Readonly<Record<TimelineZoomLevel, number>> = {
  day: 7, // UX: 1-week empty horizon on daily scale
  week: 28, // UX: 4-week empty horizon on weekly scale
  month: 90, // UX: 1-quarter empty horizon on monthly scale
  quarter: 180, // UX: 6-month empty horizon on quarterly scale
  year: 180, // UX: 6-month empty horizon on yearly scale
};

/** Configuration for {@link TimelineGanttEngine.Build}. */
export interface TimelineGanttConfig {
  StartDateField: string;
  EndDateField?: string;
  TitleField?: string;
  SwimlaneField?: string;
  ColorByField?: string;
  ProgressField?: string;
  ZoomLevel?: TimelineZoomLevel;
  AnchorDate?: Date;
}

/** Single positioned Gantt bar item. */
export interface TimelineGanttBar {
  Record: ViewingRecord;
  Title: string;
  SwimlaneKey: string;
  ColorKey: string | null;
  StartDate: Date;
  /** Visual end date used for Gantt bar geometry (for milestones, extends to a minimum visual span). */
  EndDate: Date;
  /** True when the source record actually had an explicit persisted end date value. */
  HasExplicitEndDate: boolean;
  /** Persisted end date from the record, or `null` when the record had no end date (milestone). */
  PersistedEndDate: Date | null;
  /** Alias for {@link PersistedEndDate}: original persisted end date from the record, or `null`. */
  OriginalEndDate: Date | null;
  /** Whether the start field is a SQL date-only column. */
  StartDateOnly?: boolean;
  /** Whether the end field is a SQL date-only column. */
  EndDateOnly?: boolean;
  /** Optional SQL column type for the start field. */
  StartFieldSqlType?: string;
  /** Optional SQL column type for the end field. */
  EndFieldSqlType?: string;
  /** Left offset percentage across the visible timeline window (`0..100`). */
  LeftPct: number;
  /** Width percentage across the visible timeline window (`MIN_BAR_WIDTH_PCT..100`). */
  WidthPct: number;
  /** Optional 0–100 completion percentage derived from `ProgressField`. */
  ProgressPct: number | null;
  /** True when the record had no explicit EndDate (point milestone) or zero/negative duration. */
  IsMilestone: boolean;
}

/** Parameters for {@link TimelineGanttEngine.ComputeShiftedDates}. */
export interface TimelineShiftDatesParams {
  Bar: TimelineGanttBar;
  DeltaDays: number;
  StartDateField?: string;
  EndDateField?: string;
  DateOnly?: boolean;
  StartDateOnly?: boolean;
  EndDateOnly?: boolean;
  StartFieldSqlType?: string;
  EndFieldSqlType?: string;
}

/** Parameters for {@link TimelineGanttEngine.ComputeResizedDates}. */
export interface TimelineResizeDatesParams extends TimelineShiftDatesParams {
  Mode: 'resize_start' | 'resize_end';
}

/** Parameters for {@link TimelineGanttEngine.ComputeDragDatePatch}. */
export interface TimelineDragDatePatchParams extends TimelineShiftDatesParams {
  Mode: 'move' | 'resize_start' | 'resize_end';
  StartDateField: string;
}

/** Pure shifted/resized date result preserving nullable milestone ends. */
export interface TimelineComputedDates {
  NewStart: Date;
  NewEnd: Date | null;
}

/** Horizontal Gantt swimlane grouping bars. */
export interface TimelineGanttSwimlane {
  Key: string;
  Label: string;
  Bars: TimelineGanttBar[];
}

/** Tick header column along the Gantt time axis. */
export interface TimelineAxisTick {
  Label: string;
  StartDate: Date;
  LeftPct: number;
  WidthPct: number;
}

/** Full Gantt projection returned by {@link TimelineGanttEngine.Build}. */
export interface TimelineGanttProjection {
  WindowStart: Date;
  WindowEnd: Date;
  ZoomLevel: TimelineZoomLevel;
  Ticks: TimelineAxisTick[];
  Swimlanes: TimelineGanttSwimlane[];
  /** Horizontal percent position (`0..100`) of today's date, or `null` if outside window. */
  TodayMarkerPct: number | null;
  TotalBars: number;
  RestrictedByFls: boolean;
}

/** Explicit scale for numeric Gantt progress values. */
export type GanttProgressScale = 'percent' | 'fraction';

/** Pure chart item projection emitted by {@link TimelineGanttEngine.ProjectToChartItems}. */
export interface GanttChartItemProjection {
  ID: string;
  Name: string;
  StartDate: Date;
  EndDate?: Date;
  Duration?: number;
  Progress?: number;
  /** Explicit unit scale for {@link Progress} (`'percent'` = `0..100`, `'fraction'` = `0..1`). */
  ProgressScale?: GanttProgressScale;
  ParentID?: string;
  Open?: boolean;
  Type?: 'task' | 'project' | 'milestone';
  Color?: string;
  ReadOnly?: boolean;
  IsSwimlaneGroup?: boolean;
  Bar?: TimelineGanttBar;
}

/** Options controlling {@link TimelineGanttEngine.ProjectToChartItems}. */
export interface ProjectToChartItemsOptions {
  RecordIdResolver?: (record: ViewingRecord, index: number) => string;
  ColorResolver?: (colorKey: string) => string | undefined;
  IncludeSwimlaneParents?: boolean;
}

interface ResolvedBuildFields {
  StartName: string;
  StartMeta?: EntityFieldInfo;
  StartDateOnly: boolean;
  EndName?: string;
  EndMeta?: EntityFieldInfo;
  EndDateOnly: boolean;
  SwimlaneField?: string;
  ColorField?: string;
  ProgressField?: string;
  TitleField?: string;
}

interface ParsedBarItem {
  Record: ViewingRecord;
  Title: string;
  SwimlaneKey: string;
  ColorKey: string | null;
  StartDate: Date;
  VisualEndDate: Date;
  HasExplicitEndDate: boolean;
  PersistedEndDate: Date | null;
  StartDateOnly: boolean;
  EndDateOnly: boolean;
  ProgressPct: number | null;
  IsMilestone: boolean;
}

function isBareDateString(val: ViewingFieldValue | undefined): boolean {
  return typeof val === 'string' && BARE_DATE_PATTERN.test(val.trim());
}

function trimNonEmpty(val: ViewingFieldValue | undefined): string | null {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * MJ viewing-core Gantt & timeline projection engine backed by `@memberjunction/display-core`'s
 * `TimelineProjectionEngine` and DST-safe date utilities, layered with MJ FLS and SQL date semantics.
 */
export class TimelineGanttEngine {
  /**
   * Builds a positioned Gantt projection over `records` respecting FLS read permissions.
   */
  public static Build(
    records: readonly ViewingRecord[],
    config: TimelineGanttConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null,
  ): TimelineGanttProjection {
    const zoom: TimelineZoomLevel = config.ZoomLevel ?? 'month';
    const now = StartOfDay(config.AnchorDate ?? new Date());
    const denied =
      entityInfo && user
        ? new Set(Array.from(entityInfo.GetEffectiveDeniedReadFields(user)).map((f) => f.trim().toLowerCase()))
        : new Set<string>();
    const startName = config.StartDateField?.trim();

    if (!startName || denied.has(startName.toLowerCase())) {
      return {
        WindowStart: now,
        WindowEnd: AddDays(now, EMPTY_WINDOW_SPAN_DAYS),
        ZoomLevel: zoom,
        Ticks: [],
        Swimlanes: [],
        TodayMarkerPct: null,
        TotalBars: 0,
        RestrictedByFls: Boolean(startName && denied.has(startName.toLowerCase())),
      };
    }

    const fields = this.resolveBuildFields(startName, config, entityInfo, denied);
    const { parsed, minMs, maxMs } = this.parseRecords(records, fields);
    const { windowStart, windowEnd } = this.computeWindow(minMs, maxMs, zoom, now);
    const spanMs = Math.max(MS_PER_DAY, windowEnd.getTime() - windowStart.getTime());

    const ticks = TimelineProjectionEngine.BuildAxisTicks(windowStart, windowEnd, zoom);
    const swimlanes = this.buildSwimlanes(parsed, fields, windowStart, spanMs);

    const todayMs = now.getTime();
    const todayMarkerPct =
      todayMs >= windowStart.getTime() && todayMs <= windowEnd.getTime()
        ? Number((((todayMs - windowStart.getTime()) / spanMs) * 100).toFixed(2))
        : null;

    return {
      WindowStart: windowStart,
      WindowEnd: windowEnd,
      ZoomLevel: zoom,
      Ticks: ticks,
      Swimlanes: swimlanes,
      TodayMarkerPct: todayMarkerPct,
      TotalBars: parsed.length,
      RestrictedByFls: false,
    };
  }

  /**
   * Computes shifted Start/End dates for moving a Gantt bar by `DeltaDays`, preserving time-of-day
   * independently per field SQL type and keeping `NewEnd` as `null` for milestones with no explicit end date.
   */
  public static ComputeShiftedDates(params: TimelineShiftDatesParams): TimelineComputedDates {
    const { startDateOnly, endDateOnly, startSqlType, endSqlType } = this.resolveFieldDateModes(params);
    const persistedEnd = this.resolvePersistedEndDate(params.Bar);
    const rescheduled = ComputeRescheduledDates({
      StartDate: params.Bar.StartDate,
      EndDate: persistedEnd,
      DeltaDays: params.DeltaDays,
      StartDateOnly: startDateOnly,
      EndDateOnly: endDateOnly,
      StartFieldSqlType: startSqlType,
      EndFieldSqlType: endSqlType,
    });
    if (!rescheduled) {
      return { NewStart: new Date(params.Bar.StartDate.getTime()), NewEnd: persistedEnd };
    }
    return { NewStart: rescheduled.NewStart, NewEnd: rescheduled.NewEnd };
  }

  /**
   * Computes resized Start/End dates when dragging a Gantt bar's start or end edge by `DeltaDays`,
   * preserving time-of-day, clamping `NewEnd >= NewStart`, and emitting `NewEnd` only when an end
   * date field is configured (or persisted).
   */
  public static ComputeResizedDates(params: TimelineResizeDatesParams): TimelineComputedDates {
    const delta = Math.round(params.DeltaDays);
    const { startDateOnly, endDateOnly } = this.resolveFieldDateModes(params);
    const persistedEnd = this.resolvePersistedEndDate(params.Bar);

    if (params.Mode === 'resize_start') {
      const candidate = DisplayShiftDatePreservingTime(params.Bar.StartDate, delta, startDateOnly);
      const clampedStart =
        persistedEnd && candidate.getTime() > persistedEnd.getTime()
          ? new Date(persistedEnd.getTime())
          : candidate;
      return { NewStart: clampedStart, NewEnd: persistedEnd };
    }

    if (!params.EndDateField) {
      return { NewStart: new Date(params.Bar.StartDate.getTime()), NewEnd: null };
    }
    const baseEnd = persistedEnd ?? params.Bar.StartDate;
    const candidate = DisplayShiftDatePreservingTime(baseEnd, delta, endDateOnly);
    const clampedEnd =
      candidate.getTime() < params.Bar.StartDate.getTime()
        ? endDateOnly
          ? StartOfDay(params.Bar.StartDate)
          : new Date(params.Bar.StartDate.getTime())
        : candidate;
    return { NewStart: new Date(params.Bar.StartDate.getTime()), NewEnd: clampedEnd };
  }

  /**
   * Computes shifted Start/End date field patches when a user drags a Gantt bar by `DeltaDays`
   * (`Mode === 'move'`) or resizes its start/end edge (`Mode === 'resize_start' | 'resize_end'`).
   */
  public static ComputeDragDatePatch(params: TimelineDragDatePatchParams): Record<string, string> {
    if (Math.round(params.DeltaDays) === 0) return {};

    const { startDateOnly, endDateOnly } = this.resolveFieldDateModes(params);
    const computed =
      params.Mode === 'move'
        ? this.ComputeShiftedDates(params)
        : this.ComputeResizedDates({ ...params, Mode: params.Mode });

    const patch: Record<string, string> = {};
    if (params.Mode === 'move' || params.Mode === 'resize_start') {
      patch[params.StartDateField] = FormatRescheduledDateValue(computed.NewStart, startDateOnly);
    }
    if (params.EndDateField && computed.NewEnd && (params.Mode === 'move' || params.Mode === 'resize_end')) {
      patch[params.EndDateField] = FormatRescheduledDateValue(computed.NewEnd, endDateOnly);
    }
    return patch;
  }

  /**
   * Adapts a {@link TimelineGanttProjection} into flat or hierarchically grouped chart items
   * consumable by L1 Gantt chart components (e.g. `<mj-gantt-chart>`).
   */
  public static ProjectToChartItems(
    projection: TimelineGanttProjection,
    options?: ProjectToChartItemsOptions,
  ): GanttChartItemProjection[] {
    const lanes = projection.Swimlanes;
    if (lanes.length === 0) return [];

    const shouldGroupByLane = this.shouldEmitSwimlaneParents(lanes, options?.IncludeSwimlaneParents);
    const items: GanttChartItemProjection[] = [];
    let barIndex = 0;

    for (const lane of lanes) {
      let laneId: string | undefined;
      if (shouldGroupByLane) {
        laneId = `__lane__${lane.Key}`;
        const { minStart, maxEnd } = this.computeLaneBounds(lane, projection);
        items.push({
          ID: laneId,
          Name: lane.Label,
          StartDate: minStart,
          EndDate: maxEnd,
          Open: true,
          Type: 'project',
          ReadOnly: true,
          IsSwimlaneGroup: true,
        });
      }
      for (const bar of lane.Bars) {
        items.push(this.buildChartBarItem(bar, barIndex++, laneId, options));
      }
    }
    return items;
  }

  private static resolveBuildFields(
    startName: string,
    config: TimelineGanttConfig,
    entityInfo: EntityInfo | null | undefined,
    denied: ReadonlySet<string>,
  ): ResolvedBuildFields {
    const findField = (name?: string): EntityFieldInfo | undefined =>
      name ? entityInfo?.Fields.find((f) => f.Name.toLowerCase() === name.toLowerCase()) : undefined;
    const allow = (name?: string): string | undefined => {
      const trimmed = name?.trim();
      return trimmed && !denied.has(trimmed.toLowerCase()) ? trimmed : undefined;
    };

    const startMeta = findField(startName);
    const endName = allow(config.EndDateField);
    const endMeta = findField(endName);
    return {
      StartName: startName,
      StartMeta: startMeta,
      StartDateOnly: Boolean(startMeta && IsDateOnlySQLType(startMeta.Type)),
      EndName: endName,
      EndMeta: endMeta,
      EndDateOnly: Boolean(endMeta && IsDateOnlySQLType(endMeta.Type)),
      SwimlaneField: allow(config.SwimlaneField),
      ColorField: allow(config.ColorByField),
      ProgressField: allow(config.ProgressField),
      TitleField: this.resolveAllowedTitleField(config.TitleField, entityInfo, denied, startName, config.EndDateField?.trim()),
    };
  }

  private static parseRecords(
    records: readonly ViewingRecord[],
    fields: ResolvedBuildFields,
  ): { parsed: ParsedBarItem[]; minMs: number; maxMs: number } {
    const parsed: ParsedBarItem[] = [];
    let minMs = Infinity;
    let maxMs = -Infinity;

    for (const rec of records) {
      const effectiveStartDateOnly = fields.StartDateOnly || (!fields.StartMeta && isBareDateString(rec[fields.StartName]));
      const startDate = ToCalendarDate(rec[fields.StartName], effectiveStartDateOnly);
      if (!startDate) continue;

      const effectiveEndDateOnly = fields.EndName
        ? fields.EndDateOnly || (!fields.EndMeta && isBareDateString(rec[fields.EndName]))
        : false;
      const rawEnd = fields.EndName ? ToCalendarDate(rec[fields.EndName], effectiveEndDateOnly) : null;
      const isMilestone = !rawEnd || rawEnd.getTime() <= startDate.getTime();
      const visualEndDate = isMilestone
        ? DisplayShiftDatePreservingTime(startDate, DEFAULT_SINGLE_POINT_DURATION_DAYS, effectiveStartDateOnly)
        : rawEnd;

      if (startDate.getTime() < minMs) minMs = startDate.getTime();
      if (visualEndDate.getTime() > maxMs) maxMs = visualEndDate.getTime();

      parsed.push({
        Record: rec,
        Title: (fields.TitleField ? trimNonEmpty(rec[fields.TitleField]) : null) ?? (fields.TitleField ? 'Untitled' : 'Record'),
        SwimlaneKey: (fields.SwimlaneField ? trimNonEmpty(rec[fields.SwimlaneField]) : null) ?? 'All Items',
        ColorKey: fields.ColorField ? trimNonEmpty(rec[fields.ColorField]) : null,
        StartDate: startDate,
        VisualEndDate: visualEndDate,
        HasExplicitEndDate: rawEnd !== null,
        PersistedEndDate: rawEnd,
        StartDateOnly: effectiveStartDateOnly,
        EndDateOnly: effectiveEndDateOnly,
        ProgressPct: fields.ProgressField ? this.parseProgressPct(rec[fields.ProgressField]) : null,
        IsMilestone: isMilestone,
      });
    }
    return { parsed, minMs, maxMs };
  }

  private static buildSwimlanes(
    parsed: readonly ParsedBarItem[],
    fields: ResolvedBuildFields,
    windowStart: Date,
    spanMs: number,
  ): TimelineGanttSwimlane[] {
    const laneMap = new Map<string, TimelineGanttBar[]>();
    for (const item of parsed) {
      const rawLeft = ((item.StartDate.getTime() - windowStart.getTime()) / spanMs) * 100;
      const rawRight = ((item.VisualEndDate.getTime() - windowStart.getTime()) / spanMs) * 100;
      const clampedLeft = Math.max(0, Math.min(100 - MIN_BAR_WIDTH_PCT, rawLeft));
      const clampedWidth = Math.max(MIN_BAR_WIDTH_PCT, Math.min(100 - clampedLeft, rawRight - clampedLeft));

      const bar: TimelineGanttBar = {
        Record: item.Record,
        Title: item.Title,
        SwimlaneKey: item.SwimlaneKey,
        ColorKey: item.ColorKey,
        StartDate: item.StartDate,
        EndDate: item.VisualEndDate,
        HasExplicitEndDate: item.HasExplicitEndDate,
        PersistedEndDate: item.PersistedEndDate,
        OriginalEndDate: item.PersistedEndDate,
        StartDateOnly: item.StartDateOnly,
        EndDateOnly: item.EndDateOnly,
        ...(fields.StartMeta?.Type ? { StartFieldSqlType: fields.StartMeta.Type } : {}),
        ...(fields.EndMeta?.Type ? { EndFieldSqlType: fields.EndMeta.Type } : {}),
        LeftPct: Number(clampedLeft.toFixed(2)),
        WidthPct: Number(clampedWidth.toFixed(2)),
        ProgressPct: item.ProgressPct,
        IsMilestone: item.IsMilestone,
      };
      let list = laneMap.get(item.SwimlaneKey);
      if (!list) {
        list = [];
        laneMap.set(item.SwimlaneKey, list);
      }
      list.push(bar);
    }

    return Array.from(laneMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, bars]) => ({
        Key: key,
        Label: key,
        Bars: bars.sort((a, b) => a.StartDate.getTime() - b.StartDate.getTime()),
      }));
  }

  private static isFallbackSwimlaneKey(key: string): boolean {
    const normalized = key.trim().toLowerCase();
    return normalized === 'all items' || normalized === '(all items)';
  }

  private static shouldEmitSwimlaneParents(
    lanes: readonly TimelineGanttSwimlane[],
    includeSwimlaneParents?: boolean,
  ): boolean {
    if (includeSwimlaneParents === false) return false;
    if (lanes.length > 1) return true;
    return includeSwimlaneParents === true && lanes.length === 1 && !this.isFallbackSwimlaneKey(lanes[0].Key);
  }

  private static computeLaneBounds(
    lane: TimelineGanttSwimlane,
    projection: TimelineGanttProjection,
  ): { minStart: Date; maxEnd: Date } {
    if (lane.Bars.length === 0) {
      return { minStart: projection.WindowStart, maxEnd: projection.WindowEnd };
    }
    let minStart = lane.Bars[0].StartDate;
    let maxEnd = lane.Bars[0].PersistedEndDate ?? lane.Bars[0].EndDate;
    for (let i = 1; i < lane.Bars.length; i++) {
      const bar = lane.Bars[i];
      if (bar.StartDate.getTime() < minStart.getTime()) minStart = bar.StartDate;
      const barEnd = bar.PersistedEndDate ?? bar.EndDate;
      if (barEnd.getTime() > maxEnd.getTime()) maxEnd = barEnd;
    }
    return { minStart, maxEnd: maxEnd.getTime() < minStart.getTime() ? minStart : maxEnd };
  }

  private static buildChartBarItem(
    bar: TimelineGanttBar,
    index: number,
    parentId: string | undefined,
    options?: ProjectToChartItemsOptions,
  ): GanttChartItemProjection {
    const id = this.resolveChartItemId(bar.Record, index, options?.RecordIdResolver);
    const colorKey = bar.ColorKey ?? (!this.isFallbackSwimlaneKey(bar.SwimlaneKey) ? bar.SwimlaneKey : null);
    const color = colorKey && options?.ColorResolver ? options.ColorResolver(colorKey) : undefined;

    return {
      ID: id,
      Name: bar.Title,
      StartDate: bar.StartDate,
      Type: bar.IsMilestone ? 'milestone' : 'task',
      Bar: bar,
      ...(bar.IsMilestone ? { Duration: 0 } : { EndDate: bar.PersistedEndDate ?? bar.EndDate }),
      ...(bar.ProgressPct !== null ? { Progress: bar.ProgressPct, ProgressScale: 'percent' as const } : {}),
      ...(parentId !== undefined ? { ParentID: parentId } : {}),
      ...(color !== undefined ? { Color: color } : {}),
    };
  }

  private static resolveChartItemId(
    record: ViewingRecord,
    index: number,
    resolver?: (record: ViewingRecord, index: number) => string,
  ): string {
    const custom = resolver ? resolver(record, index) : undefined;
    if (custom && custom.trim().length > 0) return custom;
    const rawId = trimNonEmpty(record['ID'] ?? record['Id'] ?? record['id']);
    return rawId ?? `gantt-item-${index}`;
  }

  private static resolvePersistedEndDate(bar: TimelineGanttBar): Date | null {
    if (bar.HasExplicitEndDate === false) return null;
    if (bar.PersistedEndDate !== undefined) return bar.PersistedEndDate;
    if (bar.OriginalEndDate !== undefined) return bar.OriginalEndDate;
    return bar.IsMilestone ? null : bar.EndDate;
  }

  private static resolveFieldDateModes(params: TimelineShiftDatesParams): {
    startDateOnly: boolean;
    endDateOnly: boolean;
    startSqlType?: string;
    endSqlType?: string;
  } {
    const startSqlType = params.StartFieldSqlType ?? params.Bar.StartFieldSqlType;
    const endSqlType = params.EndFieldSqlType ?? params.Bar.EndFieldSqlType;
    const resolveFlag = (
      sqlType: string | undefined,
      paramFlag: boolean | undefined,
      barFlag: boolean | undefined,
      fieldName: string | undefined,
    ): boolean => {
      if (sqlType) return IsDateOnlySQLType(sqlType);
      if (paramFlag !== undefined) return paramFlag;
      if (barFlag !== undefined) return barFlag;
      if (params.DateOnly !== undefined) return params.DateOnly;
      return isBareDateString(fieldName ? params.Bar.Record[fieldName] : undefined);
    };
    return {
      startDateOnly: resolveFlag(startSqlType, params.StartDateOnly, params.Bar.StartDateOnly, params.StartDateField),
      endDateOnly: resolveFlag(endSqlType, params.EndDateOnly, params.Bar.EndDateOnly, params.EndDateField),
      startSqlType,
      endSqlType,
    };
  }

  private static resolveAllowedTitleField(
    configuredTitleField: string | undefined,
    entityInfo: EntityInfo | null | undefined,
    denied: ReadonlySet<string>,
    startName: string,
    endName?: string,
  ): string | undefined {
    const isAllowed = (name: string | undefined | null): name is string => {
      const trimmed = name?.trim();
      return Boolean(trimmed && !denied.has(trimmed.toLowerCase()));
    };

    if (isAllowed(configuredTitleField)) return configuredTitleField.trim();
    if (isAllowed(entityInfo?.NameField?.Name)) return entityInfo!.NameField!.Name;
    if (!entityInfo) return isAllowed('Name') ? 'Name' : undefined;

    const excluded = new Set<string>([startName.toLowerCase(), ...(endName ? [endName.toLowerCase()] : [])]);
    const isReadableText = (field: EntityFieldInfo): boolean => {
      const lower = field.Name.toLowerCase();
      return (
        !denied.has(lower) &&
        !excluded.has(lower) &&
        !field.IsPrimaryKey &&
        !lower.startsWith('__mj_') &&
        /(char|text|string)/i.test(field.Type)
      );
    };

    return (
      entityInfo.Fields.find((f) => f.DefaultInView && isReadableText(f))?.Name ??
      entityInfo.Fields.find(isReadableText)?.Name ??
      entityInfo.PrimaryKeys.find((pk) => isAllowed(pk.Name))?.Name
    );
  }

  private static parseProgressPct(raw: ViewingFieldValue): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(num)) return null;
    const normalized = num > 0 && num <= 1 ? num * 100 : num;
    return Math.max(0, Math.min(100, Math.round(normalized)));
  }

  private static computeWindow(
    minMs: number,
    maxMs: number,
    zoom: TimelineZoomLevel,
    anchor: Date,
  ): { windowStart: Date; windowEnd: Date } {
    if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
      return {
        windowStart: AddDays(anchor, -EMPTY_WINDOW_LEAD_DAYS),
        windowEnd: AddDays(anchor, EMPTY_HORIZON_DAYS_BY_ZOOM[zoom]),
      };
    }
    const padDays = DATA_PAD_DAYS_BY_ZOOM[zoom];
    return {
      windowStart: AddDays(StartOfDay(new Date(minMs)), -padDays),
      windowEnd: AddDays(StartOfDay(new Date(maxMs)), padDays),
    };
  }
}
