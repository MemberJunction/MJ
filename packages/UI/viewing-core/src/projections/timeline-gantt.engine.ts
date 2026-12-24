import { EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import type { TimelineZoomLevel } from '../types/view-config-schemas.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import {
  AddDays,
  ClampShiftedIntervalEnd,
  FormatRescheduledDateValue,
  ShiftDatePreservingTime,
  StartOfDay,
  ToCalendarDate,
} from './calendar-placement.js';

/** Milliseconds in a standard 24-hour calendar day. */
const MS_PER_DAY = 86_400_000; // Time invariant: 24 * 60 * 60 * 1000 ms
/** Minimum visual bar width percentage so single-day milestones remain clickable. */
const MIN_BAR_WIDTH_PCT = 1.5; // UX accessibility: ensures 1-day bars remain selectable on wide zoom scales
/** Default duration in days when an entity has no EndDate field. */
const DEFAULT_SINGLE_POINT_DURATION_DAYS = 1; // Schedule invariant: 1-day default duration for point events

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

/**
 * Framework-agnostic L0 engine for zoomable Gantt timeline swimlanes, duration bar placement,
 * Today marker calculation, and drag-to-reschedule / edge-resize date delta patches.
 */
export class TimelineGanttEngine {
  /**
   * Builds a positioned Gantt projection over `records` respecting FLS read permissions.
   */
  public static Build(
    records: readonly ViewingRecord[],
    config: TimelineGanttConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null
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
        WindowEnd: AddDays(now, 30),
        ZoomLevel: zoom,
        Ticks: [],
        Swimlanes: [],
        TodayMarkerPct: null,
        TotalBars: 0,
        RestrictedByFls: Boolean(startName && denied.has(startName.toLowerCase())),
      };
    }

    const startMeta = entityInfo?.Fields.find((f) => f.Name.toLowerCase() === startName.toLowerCase());
    const startDateOnly = Boolean(startMeta && IsDateOnlySQLType(startMeta.Type));
    const endName = config.EndDateField?.trim();
    const endAllowed = Boolean(endName && !denied.has(endName.toLowerCase()));
    const endMeta = endAllowed
      ? entityInfo?.Fields.find((f) => f.Name.toLowerCase() === endName!.toLowerCase())
      : undefined;
    const endDateOnly = Boolean(endMeta && IsDateOnlySQLType(endMeta.Type));

    const swimlaneField =
      config.SwimlaneField && !denied.has(config.SwimlaneField.toLowerCase())
        ? config.SwimlaneField
        : undefined;
    const colorField =
      config.ColorByField && !denied.has(config.ColorByField.toLowerCase())
        ? config.ColorByField
        : undefined;
    const progressField =
      config.ProgressField && !denied.has(config.ProgressField.toLowerCase())
        ? config.ProgressField
        : undefined;
    const titleField = this.resolveAllowedTitleField(config.TitleField, entityInfo, denied, startName, endName);

    interface ParsedBar {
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

    const parsed: ParsedBar[] = [];
    let minMs = Infinity;
    let maxMs = -Infinity;

    const isBareDateString = (val: ViewingFieldValue): boolean =>
      typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());

    for (const rec of records) {
      const effectiveStartDateOnly = startDateOnly || (!startMeta && isBareDateString(rec[startName]));
      const startDate = ToCalendarDate(rec[startName], effectiveStartDateOnly);
      if (!startDate) continue;
      const effectiveEndDateOnly = endAllowed && endName
        ? (endDateOnly || (!endMeta && isBareDateString(rec[endName])))
        : false;
      const rawEnd = endAllowed && endName
        ? ToCalendarDate(rec[endName], effectiveEndDateOnly)
        : null;
      const hasExplicitEndDate = rawEnd !== null;
      const isMilestone = !rawEnd || rawEnd.getTime() <= startDate.getTime();
      const visualEndDate = isMilestone
        ? ShiftDatePreservingTime(startDate, DEFAULT_SINGLE_POINT_DURATION_DAYS, {
            DateOnly: effectiveStartDateOnly,
            SqlType: startMeta?.Type,
            OriginalRawValue: rec[startName],
          })
        : rawEnd;

      const sMs = startDate.getTime();
      const eMs = visualEndDate.getTime();
      if (sMs < minMs) minMs = sMs;
      if (eMs > maxMs) maxMs = eMs;

      const rawSwim = swimlaneField ? rec[swimlaneField] : null;
      const swimKey =
        rawSwim !== null && rawSwim !== undefined && String(rawSwim).trim().length > 0
          ? String(rawSwim).trim()
          : 'All Items';

      const rawColor = colorField ? rec[colorField] : null;
      const colorKey =
        rawColor !== null && rawColor !== undefined && String(rawColor).trim().length > 0
          ? String(rawColor).trim()
          : null;

      const progressPct = progressField ? this.parseProgressPct(rec[progressField]) : null;
      const rawTitle = titleField && !denied.has(titleField.toLowerCase()) ? rec[titleField] : null;
      const title =
        rawTitle !== null && rawTitle !== undefined && String(rawTitle).trim().length > 0
          ? String(rawTitle).trim()
          : titleField
            ? 'Untitled'
            : 'Record';

      parsed.push({
        Record: rec,
        Title: title,
        SwimlaneKey: swimKey,
        ColorKey: colorKey,
        StartDate: startDate,
        VisualEndDate: visualEndDate,
        HasExplicitEndDate: hasExplicitEndDate,
        PersistedEndDate: rawEnd,
        StartDateOnly: effectiveStartDateOnly,
        EndDateOnly: effectiveEndDateOnly,
        ProgressPct: progressPct,
        IsMilestone: isMilestone,
      });
    }

    const { windowStart, windowEnd } = this.computeWindow(minMs, maxMs, zoom, now);
    const spanMs = Math.max(MS_PER_DAY, windowEnd.getTime() - windowStart.getTime());

    const ticks = this.buildAxisTicks(windowStart, windowEnd, zoom);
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
        ...(startMeta?.Type ? { StartFieldSqlType: startMeta.Type } : {}),
        ...(endMeta?.Type ? { EndFieldSqlType: endMeta.Type } : {}),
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

    const swimlanes: TimelineGanttSwimlane[] = Array.from(laneMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, bars]) => ({
        Key: key,
        Label: key,
        Bars: bars.sort((a, b) => a.StartDate.getTime() - b.StartDate.getTime()),
      }));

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
    const delta = Math.round(params.DeltaDays);
    const { startDateOnly, endDateOnly, startSqlType, endSqlType } = this.resolveFieldDateModes(params);
    const rawStart = params.StartDateField ? params.Bar.Record[params.StartDateField] : undefined;
    const rawEnd = params.EndDateField ? params.Bar.Record[params.EndDateField] : undefined;

    const newStart = ShiftDatePreservingTime(params.Bar.StartDate, delta, {
      DateOnly: startDateOnly,
      SqlType: startSqlType,
      OriginalRawValue: rawStart,
    });

    const persistedEnd = this.resolvePersistedEndDate(params.Bar);
    if (!persistedEnd) {
      return { NewStart: newStart, NewEnd: null };
    }

    const shiftedEnd = ShiftDatePreservingTime(persistedEnd, delta, {
      DateOnly: endDateOnly,
      SqlType: endSqlType,
      OriginalRawValue: rawEnd,
    });
    const newEnd = ClampShiftedIntervalEnd(params.Bar.StartDate, persistedEnd, newStart, shiftedEnd, endDateOnly);
    return { NewStart: newStart, NewEnd: newEnd };
  }

  /**
   * Computes resized Start/End dates when dragging a Gantt bar's start or end edge by `DeltaDays`,
   * preserving time-of-day, clamping `NewEnd >= NewStart`, and emitting `NewEnd` only when an end
   * date field is configured (or persisted).
   */
  public static ComputeResizedDates(params: TimelineResizeDatesParams): TimelineComputedDates {
    const delta = Math.round(params.DeltaDays);
    const { startDateOnly, endDateOnly, startSqlType, endSqlType } = this.resolveFieldDateModes(params);
    const rawStart = params.StartDateField ? params.Bar.Record[params.StartDateField] : undefined;
    const rawEnd = params.EndDateField ? params.Bar.Record[params.EndDateField] : undefined;
    const persistedEnd = this.resolvePersistedEndDate(params.Bar);

    if (params.Mode === 'resize_start') {
      const candidate = ShiftDatePreservingTime(params.Bar.StartDate, delta, {
        DateOnly: startDateOnly,
        SqlType: startSqlType,
        OriginalRawValue: rawStart,
      });
      const clampedStart =
        persistedEnd && candidate.getTime() > persistedEnd.getTime()
          ? new Date(persistedEnd.getTime())
          : candidate;
      return { NewStart: clampedStart, NewEnd: persistedEnd };
    }

    // resize_end: only produce NewEnd when EndDateField is configured
    if (!params.EndDateField) {
      return { NewStart: new Date(params.Bar.StartDate.getTime()), NewEnd: null };
    }
    const baseEnd = persistedEnd ?? params.Bar.StartDate;
    const candidate = ShiftDatePreservingTime(baseEnd, delta, {
      DateOnly: endDateOnly,
      SqlType: endSqlType,
      OriginalRawValue: rawEnd,
    });
    const clampedEnd =
      candidate.getTime() < params.Bar.StartDate.getTime()
        ? (endDateOnly ? StartOfDay(params.Bar.StartDate) : new Date(params.Bar.StartDate.getTime()))
        : candidate;
    return { NewStart: new Date(params.Bar.StartDate.getTime()), NewEnd: clampedEnd };
  }

  /**
   * Computes shifted Start/End date field patches when a user drags a Gantt bar by `DeltaDays`
   * (`Mode === 'move'`) or resizes its start/end edge (`Mode === 'resize_start' | 'resize_end'`).
   * Preserves time-of-day on datetime columns, respects each field's SQL type independently,
   * and never synthesizes an end date when moving a milestone without an explicit end date.
   */
  public static ComputeDragDatePatch(params: TimelineDragDatePatchParams): Record<string, string> {
    const delta = Math.round(params.DeltaDays);
    if (delta === 0) return {};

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
    options?: ProjectToChartItemsOptions
  ): GanttChartItemProjection[] {
    const lanes = projection.Swimlanes;
    if (lanes.length === 0) {
      return [];
    }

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
        items.push(this.buildChartBarItem(bar, barIndex, laneId, options));
        barIndex++;
      }
    }

    return items;
  }

  private static isFallbackSwimlaneKey(key: string): boolean {
    const normalized = key.trim().toLowerCase();
    return normalized === 'all items' || normalized === '(all items)';
  }

  private static shouldEmitSwimlaneParents(
    lanes: readonly TimelineGanttSwimlane[],
    includeSwimlaneParents?: boolean
  ): boolean {
    if (includeSwimlaneParents === false) {
      return false;
    }
    if (lanes.length > 1) {
      return true;
    }
    if (includeSwimlaneParents === true && lanes.length === 1) {
      return !this.isFallbackSwimlaneKey(lanes[0].Key);
    }
    return false;
  }

  private static computeLaneBounds(
    lane: TimelineGanttSwimlane,
    projection: TimelineGanttProjection
  ): { minStart: Date; maxEnd: Date } {
    if (lane.Bars.length === 0) {
      return { minStart: projection.WindowStart, maxEnd: projection.WindowEnd };
    }
    let minStart = lane.Bars[0].StartDate;
    let maxEnd = lane.Bars[0].PersistedEndDate ?? lane.Bars[0].EndDate;
    for (let i = 1; i < lane.Bars.length; i++) {
      const bar = lane.Bars[i];
      if (bar.StartDate.getTime() < minStart.getTime()) {
        minStart = bar.StartDate;
      }
      const barEnd = bar.PersistedEndDate ?? bar.EndDate;
      if (barEnd.getTime() > maxEnd.getTime()) {
        maxEnd = barEnd;
      }
    }
    if (maxEnd.getTime() < minStart.getTime()) {
      maxEnd = minStart;
    }
    return { minStart, maxEnd };
  }

  private static buildChartBarItem(
    bar: TimelineGanttBar,
    index: number,
    parentId: string | undefined,
    options?: ProjectToChartItemsOptions
  ): GanttChartItemProjection {
    const id = this.resolveChartItemId(bar.Record, index, options?.RecordIdResolver);
    const colorKey = bar.ColorKey ?? (!this.isFallbackSwimlaneKey(bar.SwimlaneKey) ? bar.SwimlaneKey : null);
    const color = colorKey && options?.ColorResolver ? options.ColorResolver(colorKey) : undefined;

    const item: GanttChartItemProjection = {
      ID: id,
      Name: bar.Title,
      StartDate: bar.StartDate,
      Type: bar.IsMilestone ? 'milestone' : 'task',
      Bar: bar,
    };

    if (bar.IsMilestone) {
      item.Duration = 0;
    } else {
      item.EndDate = bar.PersistedEndDate ?? bar.EndDate;
    }
    if (bar.ProgressPct !== null) {
      item.Progress = bar.ProgressPct;
      item.ProgressScale = 'percent';
    }
    if (parentId !== undefined) {
      item.ParentID = parentId;
    }
    if (color !== undefined) {
      item.Color = color;
    }
    return item;
  }

  private static resolveChartItemId(
    record: ViewingRecord,
    index: number,
    resolver?: (record: ViewingRecord, index: number) => string
  ): string {
    if (resolver) {
      const resolved = resolver(record, index);
      if (resolved && resolved.trim().length > 0) {
        return resolved;
      }
    }
    const rawId = record['ID'] ?? record['Id'] ?? record['id'];
    if (rawId !== null && rawId !== undefined && String(rawId).trim().length > 0) {
      return String(rawId);
    }
    return `gantt-item-${index}`;
  }

  private static resolvePersistedEndDate(bar: TimelineGanttBar): Date | null {
    if (bar.HasExplicitEndDate === false) {
      return null;
    }
    if (bar.PersistedEndDate !== undefined) {
      return bar.PersistedEndDate;
    }
    if (bar.OriginalEndDate !== undefined) {
      return bar.OriginalEndDate;
    }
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
    const rawStart = params.StartDateField ? params.Bar.Record[params.StartDateField] : undefined;
    const rawEnd = params.EndDateField ? params.Bar.Record[params.EndDateField] : undefined;
    const isBareDate = (val: ViewingFieldValue | undefined): boolean =>
      typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());

    const startDateOnly = startSqlType
      ? IsDateOnlySQLType(startSqlType)
      : params.StartDateOnly !== undefined
        ? params.StartDateOnly
        : params.Bar.StartDateOnly !== undefined
          ? params.Bar.StartDateOnly
          : params.DateOnly !== undefined
            ? params.DateOnly
            : isBareDate(rawStart);
    const endDateOnly = endSqlType
      ? IsDateOnlySQLType(endSqlType)
      : params.EndDateOnly !== undefined
        ? params.EndDateOnly
        : params.Bar.EndDateOnly !== undefined
          ? params.Bar.EndDateOnly
          : params.DateOnly !== undefined
            ? params.DateOnly
            : isBareDate(rawEnd);
    return { startDateOnly, endDateOnly, startSqlType, endSqlType };
  }

  private static resolveAllowedTitleField(
    configuredTitleField: string | undefined,
    entityInfo: EntityInfo | null | undefined,
    denied: ReadonlySet<string>,
    startName: string,
    endName?: string
  ): string | undefined {
    const isAllowed = (name: string | undefined | null): name is string => {
      const trimmed = name?.trim();
      return Boolean(trimmed && !denied.has(trimmed.toLowerCase()));
    };

    if (isAllowed(configuredTitleField)) {
      return configuredTitleField.trim();
    }
    if (isAllowed(entityInfo?.NameField?.Name)) {
      return entityInfo!.NameField!.Name;
    }
    if (!entityInfo) {
      return isAllowed('Name') ? 'Name' : undefined;
    }

    const excluded = new Set<string>([startName.toLowerCase()]);
    if (endName) {
      excluded.add(endName.toLowerCase());
    }

    const isReadableTextField = (field: { Name: string; Type: string; IsPrimaryKey: boolean }): boolean => {
      const lower = field.Name.toLowerCase();
      if (denied.has(lower) || excluded.has(lower) || field.IsPrimaryKey || lower.startsWith('__mj_')) {
        return false;
      }
      return /(char|text|string)/i.test(field.Type);
    };

    const defaultViewTextField = entityInfo.Fields.find((f) => f.DefaultInView && isReadableTextField(f));
    if (defaultViewTextField) {
      return defaultViewTextField.Name;
    }
    const anyTextField = entityInfo.Fields.find((f) => isReadableTextField(f));
    if (anyTextField) {
      return anyTextField.Name;
    }
    const readablePk = entityInfo.PrimaryKeys.find((pk) => isAllowed(pk.Name));
    if (readablePk) {
      return readablePk.Name;
    }
    return undefined;
  }

  private static parseProgressPct(raw: ViewingFieldValue): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(num)) return null;
    // Accept both 0..1 fractional progress and 0..100 percentage progress
    const normalized = num > 0 && num <= 1 ? num * 100 : num;
    return Math.max(0, Math.min(100, Math.round(normalized)));
  }

  private static computeWindow(
    minMs: number,
    maxMs: number,
    zoom: TimelineZoomLevel,
    anchor: Date
  ): { windowStart: Date; windowEnd: Date } {
    if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
      const padDays = zoom === 'day' ? 7 : zoom === 'week' ? 28 : zoom === 'month' ? 90 : 180;
      return { windowStart: AddDays(anchor, -7), windowEnd: AddDays(anchor, padDays) };
    }
    const padDays = zoom === 'day' ? 2 : zoom === 'week' ? 7 : zoom === 'month' ? 14 : 30;
    const windowStart = AddDays(StartOfDay(new Date(minMs)), -padDays);
    const windowEnd = AddDays(StartOfDay(new Date(maxMs)), padDays);
    return { windowStart, windowEnd };
  }

  private static buildAxisTicks(
    windowStart: Date,
    windowEnd: Date,
    zoom: TimelineZoomLevel
  ): TimelineAxisTick[] {
    const ticks: TimelineAxisTick[] = [];
    const spanMs = Math.max(MS_PER_DAY, windowEnd.getTime() - windowStart.getTime());
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    let cursor = new Date(windowStart);
    /** Safety ceiling preventing infinite loops on corrupted date ranges spanning millennia. */
    const MAX_TICKS = 120; // UX cap: avoids rendering thousands of overlapping header ticks

    for (let i = 0; i < MAX_TICKS && cursor < windowEnd; i++) {
      let next: Date;
      let label: string;

      if (zoom === 'day') {
        next = AddDays(cursor, 1);
        label = `${monthNames[cursor.getMonth()]} ${cursor.getDate()}`;
      } else if (zoom === 'week') {
        next = AddDays(cursor, 7);
        label = `Wk ${monthNames[cursor.getMonth()]} ${cursor.getDate()}`;
      } else if (zoom === 'quarter') {
        const qMonth = Math.floor(cursor.getMonth() / 3) * 3;
        next = new Date(cursor.getFullYear(), qMonth + 3, 1);
        label = `Q${Math.floor(cursor.getMonth() / 3) + 1} ${cursor.getFullYear()}`;
      } else if (zoom === 'year') {
        next = new Date(cursor.getFullYear() + 1, 0, 1);
        label = String(cursor.getFullYear());
      } else {
        next = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
        label = `${monthNames[cursor.getMonth()]} ${cursor.getFullYear()}`;
      }

      const clampedEnd = next > windowEnd ? windowEnd : next;
      const leftPct = ((cursor.getTime() - windowStart.getTime()) / spanMs) * 100;
      const widthPct = ((clampedEnd.getTime() - cursor.getTime()) / spanMs) * 100;

      ticks.push({
        Label: label,
        StartDate: new Date(cursor),
        LeftPct: Number(leftPct.toFixed(2)),
        WidthPct: Number(widthPct.toFixed(2)),
      });
      cursor = next;
    }

    return ticks;
  }
}
