import { EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import type { TimelineZoomLevel } from '../types/view-config-schemas.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import { AddDays, StartOfDay, ToCalendarDate } from './calendar-placement.js';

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
  EndDate: Date;
  /** Left offset percentage across the visible timeline window (`0..100`). */
  LeftPct: number;
  /** Width percentage across the visible timeline window (`MIN_BAR_WIDTH_PCT..100`). */
  WidthPct: number;
  /** Optional 0–100 completion percentage derived from `ProgressField`. */
  ProgressPct: number | null;
  /** True when the record had no explicit EndDate (point milestone). */
  IsMilestone: boolean;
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
    const denied = entityInfo && user ? entityInfo.GetDeniedReadFields(user) : new Set<string>();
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
    const titleField = config.TitleField || entityInfo?.NameField?.Name || 'Name';

    interface ParsedBar {
      Record: ViewingRecord;
      Title: string;
      SwimlaneKey: string;
      ColorKey: string | null;
      StartDate: Date;
      EndDate: Date;
      ProgressPct: number | null;
      IsMilestone: boolean;
    }

    const parsed: ParsedBar[] = [];
    let minMs = Infinity;
    let maxMs = -Infinity;

    const isBareDateString = (val: ViewingFieldValue): boolean =>
      typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());

    for (const rec of records) {
      const startDate = ToCalendarDate(rec[startName], startDateOnly || isBareDateString(rec[startName]));
      if (!startDate) continue;
      const rawEnd = endAllowed && endName
        ? ToCalendarDate(rec[endName], endDateOnly || isBareDateString(rec[endName]))
        : null;
      const isMilestone = !rawEnd || rawEnd.getTime() <= startDate.getTime();
      const endDate = isMilestone
        ? AddDays(startDate, DEFAULT_SINGLE_POINT_DURATION_DAYS)
        : rawEnd;

      const sMs = startDate.getTime();
      const eMs = endDate.getTime();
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
      const rawTitle = rec[titleField];
      const title =
        rawTitle !== null && rawTitle !== undefined && String(rawTitle).trim().length > 0
          ? String(rawTitle).trim()
          : 'Untitled';

      parsed.push({
        Record: rec,
        Title: title,
        SwimlaneKey: swimKey,
        ColorKey: colorKey,
        StartDate: startDate,
        EndDate: endDate,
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
      const rawRight = ((item.EndDate.getTime() - windowStart.getTime()) / spanMs) * 100;
      const clampedLeft = Math.max(0, Math.min(100 - MIN_BAR_WIDTH_PCT, rawLeft));
      const clampedWidth = Math.max(MIN_BAR_WIDTH_PCT, Math.min(100 - clampedLeft, rawRight - clampedLeft));

      const bar: TimelineGanttBar = {
        Record: item.Record,
        Title: item.Title,
        SwimlaneKey: item.SwimlaneKey,
        ColorKey: item.ColorKey,
        StartDate: item.StartDate,
        EndDate: item.EndDate,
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
   * Computes shifted Start/End date field patches when a user drags a Gantt bar by `deltaDays`
   * (`mode === 'move'`) or resizes its start/end edge (`mode === 'resize_start' | 'resize_end'`).
   */
  public static ComputeDragDatePatch(params: {
    Bar: TimelineGanttBar;
    DeltaDays: number;
    Mode: 'move' | 'resize_start' | 'resize_end';
    StartDateField: string;
    EndDateField?: string;
    DateOnly?: boolean;
  }): Record<string, string> {
    const delta = Math.round(params.DeltaDays);
    if (delta === 0) return {};

    let nextStart = params.Bar.StartDate;
    let nextEnd = params.Bar.EndDate;

    if (params.Mode === 'move') {
      nextStart = AddDays(params.Bar.StartDate, delta);
      nextEnd = AddDays(params.Bar.EndDate, delta);
    } else if (params.Mode === 'resize_start') {
      const candidate = AddDays(params.Bar.StartDate, delta);
      nextStart = candidate < params.Bar.EndDate ? candidate : AddDays(params.Bar.EndDate, -1);
    } else if (params.Mode === 'resize_end') {
      const candidate = AddDays(params.Bar.EndDate, delta);
      nextEnd = candidate > params.Bar.StartDate ? candidate : AddDays(params.Bar.StartDate, 1);
    }

    const fmt = (d: Date): string =>
      params.DateOnly
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        : d.toISOString();

    const patch: Record<string, string> = {};
    if (params.Mode === 'move' || params.Mode === 'resize_start') {
      patch[params.StartDateField] = fmt(nextStart);
    }
    if (params.EndDateField && (params.Mode === 'move' || params.Mode === 'resize_end')) {
      patch[params.EndDateField] = fmt(nextEnd);
    }
    return patch;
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
