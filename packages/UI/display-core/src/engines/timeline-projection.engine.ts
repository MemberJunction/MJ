/**
 * Pure L0 Timeline projection engine: chronological feed segmentation and swimlane bars.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { DisplayRecord, IDatasetSchema } from '../types/dataset-schema.js';
import type { TimelineZoomLevel } from '../types/display-config.js';
import {
  AddDays,
  FormatDateBucket,
  MS_PER_DAY,
  StartOfDay,
  ToCalendarDate,
} from '../utils/date-utils.js';

/** Configuration for {@link TimelineProjectionEngine.BuildFeed}. */
export interface TimelineFeedConfig {
  DateField: string;
  TitleField?: string;
  SubtitleField?: string;
  ColorByField?: string;
  SortOrder?: 'asc' | 'desc';
  SegmentGrouping?: 'none' | 'day' | 'week' | 'month' | 'quarter' | 'year';
}

/** Single item in a chronological timeline feed. */
export interface TimelineFeedItem {
  Record: DisplayRecord;
  Title: string;
  Subtitle: string | null;
  ColorKey: string | null;
  Date: Date;
  SegmentKey: string;
}

/** Chronological segment containing ordered timeline items. */
export interface TimelineFeedSegment {
  Key: string;
  Label: string;
  Items: TimelineFeedItem[];
}

/** Full feed projection returned by {@link TimelineProjectionEngine.BuildFeed}. */
export interface TimelineFeedProjection {
  Segments: TimelineFeedSegment[];
  TotalItems: number;
  RestrictedByFls: boolean;
}

/** Single axis tick along a timeline window. */
export interface TimelineAxisTick {
  Label: string;
  StartDate: Date;
  LeftPct: number;
  WidthPct: number;
}

const MAX_TIMELINE_TICKS = 120; // Safety ceiling against corrupted multi-century date spans
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** Pure L0 chronological timeline projection engine. */
export class TimelineProjectionEngine {
  /** Groups records into chronologically ordered feed segments. */
  public static BuildFeed(
    records: readonly DisplayRecord[],
    config: TimelineFeedConfig,
    schema?: IDatasetSchema | null,
    deniedFields?: ReadonlySet<string> | null,
  ): TimelineFeedProjection {
    const dateField = config.DateField.trim();
    const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
    if (!dateField || denied.has(dateField.toLowerCase())) {
      return { Segments: [], TotalItems: 0, RestrictedByFls: Boolean(dateField && denied.has(dateField.toLowerCase())) };
    }
    const meta = schema?.Fields.find((f) => f.Name.toLowerCase() === dateField.toLowerCase());
    const dateOnly = Boolean(meta?.IsDateOnly || meta?.DataType === 'date');
    const titleField = config.TitleField && !denied.has(config.TitleField.toLowerCase()) ? config.TitleField : undefined;
    const subField = config.SubtitleField && !denied.has(config.SubtitleField.toLowerCase()) ? config.SubtitleField : undefined;
    const colorField = config.ColorByField && !denied.has(config.ColorByField.toLowerCase()) ? config.ColorByField : undefined;
    const grouping = config.SegmentGrouping ?? 'month';

    const items: TimelineFeedItem[] = [];
    for (const rec of records) {
      const dt = ToCalendarDate(rec[dateField], dateOnly);
      if (!dt) continue;
      const segKey = grouping === 'none' ? 'All Events' : FormatDateBucket(dt, grouping, dateOnly);
      const rawTitle = titleField ? rec[titleField] : null;
      const rawSub = subField ? rec[subField] : null;
      const rawColor = colorField ? rec[colorField] : null;
      items.push({
        Record: rec,
        Title: rawTitle !== null && rawTitle !== undefined && String(rawTitle).trim() ? String(rawTitle).trim() : 'Event',
        Subtitle: rawSub !== null && rawSub !== undefined && String(rawSub).trim() ? String(rawSub).trim() : null,
        ColorKey: rawColor !== null && rawColor !== undefined && String(rawColor).trim() ? String(rawColor).trim() : null,
        Date: dt,
        SegmentKey: segKey,
      });
    }

    const mult = config.SortOrder === 'desc' ? -1 : 1;
    items.sort((a, b) => (a.Date.getTime() - b.Date.getTime()) * mult);

    const segMap = new Map<string, TimelineFeedItem[]>();
    for (const item of items) {
      let list = segMap.get(item.SegmentKey);
      if (!list) { list = []; segMap.set(item.SegmentKey, list); }
      list.push(item);
    }

    return {
      Segments: Array.from(segMap.entries()).map(([key, list]) => ({ Key: key, Label: key, Items: list })),
      TotalItems: items.length,
      RestrictedByFls: false,
    };
  }

  /** Builds positioned axis ticks spanning `[windowStart, windowEnd]` at `zoom`. */
  public static BuildAxisTicks(windowStart: Date, windowEnd: Date, zoom: TimelineZoomLevel): TimelineAxisTick[] {
    const ticks: TimelineAxisTick[] = [];
    const spanMs = Math.max(MS_PER_DAY, windowEnd.getTime() - windowStart.getTime());
    let cursor = StartOfDay(windowStart);
    for (let i = 0; i < MAX_TIMELINE_TICKS && cursor < windowEnd; i++) {
      let next: Date;
      let label: string;
      const monthName = MONTH_NAMES[cursor.getMonth()] ?? 'Jan';
      if (zoom === 'day') {
        next = AddDays(cursor, 1);
        label = `${monthName} ${cursor.getDate()}`;
      } else if (zoom === 'week') {
        next = AddDays(cursor, 7);
        label = `Wk ${monthName} ${cursor.getDate()}`;
      } else if (zoom === 'quarter') {
        const qMonth = Math.floor(cursor.getMonth() / 3) * 3;
        next = new Date(cursor.getFullYear(), qMonth + 3, 1);
        label = `Q${Math.floor(cursor.getMonth() / 3) + 1} ${cursor.getFullYear()}`;
      } else if (zoom === 'year') {
        next = new Date(cursor.getFullYear() + 1, 0, 1);
        label = String(cursor.getFullYear());
      } else {
        next = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
        label = `${monthName} ${cursor.getFullYear()}`;
      }
      const end = next > windowEnd ? windowEnd : next;
      ticks.push({
        Label: label,
        StartDate: new Date(cursor),
        LeftPct: Number((((cursor.getTime() - windowStart.getTime()) / spanMs) * 100).toFixed(2)),
        WidthPct: Number((((end.getTime() - cursor.getTime()) / spanMs) * 100).toFixed(2)),
      });
      cursor = next;
    }
    return ticks;
  }
}
