/**
 * Pure L0 Gantt WBS rollup, baseline variance, milestone, resource load,
 * viewport scale mapping, and CSV/JSON export engine.
 * 100% MJ-owned — zero third-party Gantt libraries, zero external dependencies.
 */

import type { GanttZoomLevel } from '../types/display-config.js';
import {
  AddDays,
  CalendarDayDelta,
  FormatIsoDateLocal,
  MS_PER_DAY,
  StartOfDay,
} from '../utils/date-utils.js';
import { HasId, IdsEqual, NormalizeIdKey } from '../utils/id-compare.util.js';
import { IsWorkingDay, type GanttWorkingCalendar } from './gantt-calendar.engine.js';

/** Raw WBS task input supporting multi-level parent/child hierarchy, baselines, and effort. */
export interface GanttWbsTaskInput {
  ID: string;
  Name: string;
  ParentID?: string | null;
  StartDate: Date;
  EndDate: Date;
  BaselineStartDate?: Date | null;
  BaselineEndDate?: Date | null;
  /** Completion percentage `0..100`. */
  ProgressPct?: number;
  EffortHours?: number;
  Assignee?: string | null;
  IsCritical?: boolean;
  /** Daily allocation hours override (defaults to `EffortHours / spanDays` when omitted). */
  DailyHours?: number;
}

/** Baseline variance summary comparing actual/scheduled dates to planned baseline dates. */
export interface GanttBaselineVariance {
  StartVarianceDays: number;
  EndVarianceDays: number;
  Label: string;
}

/** Rolled-up WBS node returned by {@link GanttWbsEngine.ComputeRollups}. */
export interface GanttWbsNode {
  ID: string;
  Name: string;
  ParentID: string | null;
  Depth: number;
  IsSummary: boolean;
  IsMilestone: boolean;
  StartDate: Date;
  EndDate: Date;
  DurationDays: number;
  /** Duration-weighted progress (falls back to simple average when child durations sum to 0). */
  ProgressPct: number;
  EffortHours: number;
  Assignee: string | null;
  IsCritical: boolean;
  Variance: GanttBaselineVariance | null;
  ChildrenIds: string[];
}

/** Per-assignee daily allocation bucket returned by {@link GanttWbsEngine.ComputeResourceLoad}. */
export interface GanttResourceLoadBucket {
  Assignee: string;
  DateIso: string;
  AllocatedHours: number;
  CapacityHours: number;
  IsOverAllocated: boolean;
  TaskIds: string[];
}

/** Viewport scale geometry mapping dates to horizontal pixel coordinates. */
export interface GanttViewportScale {
  ZoomLevel: GanttZoomLevel;
  WindowStart: Date;
  WindowEnd: Date;
  PixelsPerDay: number;
  TotalWidthPx: number;
  TodayMarkerX: number | null;
}

/** Internal accumulator for per-assignee daily workload aggregation. */
interface ResourceLoadAccumulator {
  Assignee: string;
  DateIso: string;
  Hours: number;
  TaskIds: string[];
}

const DEFAULT_DAILY_CAPACITY_HOURS = 8; // Standard 8-hour workday capacity threshold
const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r]/; // OWASP CSV formula-injection leading characters
const PX_PER_DAY_BY_ZOOM: Readonly<Record<Exclude<GanttZoomLevel, 'fit_all'>, number>> = {
  hour: 288, // 12px/hour * 24h
  day: 44, // Readable single-day column
  week: 22, // Balanced multi-week scroll density
  month: 10, // Full-quarter overview
  quarter: 4, // Annual roadmap density
  year: 1.5, // Multi-year portfolio density
};
const MIN_FIT_ALL_WIDTH_PX = 640; // Minimum viewport width when computing fit_all scale
const FIT_ALL_PADDING_DAYS = 7; // Breathing margin on left/right ends of fit_all window

/** Pure L0 WBS rollup, baseline variance, resource load, viewport, and export engine. */
export class GanttWbsEngine {
  /** Computes multi-level WBS summary rollups bottom-up (cycle-safe). */
  public static ComputeRollups(tasks: readonly GanttWbsTaskInput[]): GanttWbsNode[] {
    const byId = new Map<string, GanttWbsTaskInput>();
    const childrenMap = new Map<string, string[]>();
    for (const t of tasks) {
      byId.set(t.ID, t);
      childrenMap.set(t.ID, []);
    }
    const roots: string[] = [];
    for (const t of tasks) {
      const p = t.ParentID && !IdsEqual(t.ParentID, t.ID) && byId.has(t.ParentID) ? t.ParentID : null;
      if (p) childrenMap.get(p)!.push(t.ID);
      else roots.push(t.ID);
    }

    const resultMap = new Map<string, GanttWbsNode>();
    const ordered: GanttWbsNode[] = [];
    const visiting = new Set<string>();

    const buildNode = (id: string, depth: number, parentId: string | null): GanttWbsNode => {
      visiting.add(id);
      const task = byId.get(id)!;
      const childIds = (childrenMap.get(id) ?? []).filter((cid) => !visiting.has(cid));
      const children = childIds.map((cid) => buildNode(cid, depth + 1, id));

      let startDate = StartOfDay(task.StartDate);
      let endDate = StartOfDay(task.EndDate);
      let progress = Math.max(0, Math.min(100, Math.round(task.ProgressPct ?? 0)));
      let effort = Math.max(0, task.EffortHours ?? 0);
      let isCritical = Boolean(task.IsCritical);

      if (children.length > 0) {
        startDate = children.reduce((min, c) => (c.StartDate < min ? c.StartDate : min), children[0]!.StartDate);
        endDate = children.reduce((max, c) => (c.EndDate > max ? c.EndDate : max), children[0]!.EndDate);
        effort = Number(children.reduce((sum, c) => sum + c.EffortHours, 0).toFixed(2));
        isCritical = children.some((c) => c.IsCritical);

        const totalDur = children.reduce((sum, c) => sum + c.DurationDays, 0);
        if (totalDur > 0) {
          const weighted = children.reduce((sum, c) => sum + c.ProgressPct * c.DurationDays, 0);
          progress = Math.round(weighted / totalDur);
        } else {
          const simple = children.reduce((sum, c) => sum + c.ProgressPct, 0);
          progress = Math.round(simple / children.length);
        }
      }

      const durationDays = Math.max(0, CalendarDayDelta(startDate, endDate));
      const isSummary = children.length > 0;
      const isMilestone = !isSummary && durationDays === 0;
      const variance = this.ComputeBaselineVariance(startDate, endDate, task.BaselineStartDate, task.BaselineEndDate);

      const node: GanttWbsNode = {
        ID: id,
        Name: task.Name,
        ParentID: parentId,
        Depth: depth,
        IsSummary: isSummary,
        IsMilestone: isMilestone,
        StartDate: startDate,
        EndDate: endDate,
        DurationDays: durationDays,
        ProgressPct: progress,
        EffortHours: effort,
        Assignee: task.Assignee ?? null,
        IsCritical: isCritical,
        Variance: variance,
        ChildrenIds: childIds,
      };
      resultMap.set(id, node);
      visiting.delete(id);
      return node;
    };

    const emitPreOrder = (id: string): void => {
      const node = resultMap.get(id);
      if (!node) return;
      ordered.push(node);
      for (const cid of node.ChildrenIds) emitPreOrder(cid);
    };

    for (const rootId of roots) {
      buildNode(rootId, 0, null);
      emitPreOrder(rootId);
    }
    return ordered;
  }

  /** Calculates baseline start/end variance days and a human-readable badge label. */
  public static ComputeBaselineVariance(
    startDate: Date,
    endDate: Date,
    baselineStart?: Date | null,
    baselineEnd?: Date | null,
  ): GanttBaselineVariance | null {
    if (!baselineStart && !baselineEnd) return null;
    const startVar = baselineStart ? CalendarDayDelta(StartOfDay(baselineStart), StartOfDay(startDate)) : 0;
    const endVar = baselineEnd ? CalendarDayDelta(StartOfDay(baselineEnd), StartOfDay(endDate)) : 0;
    const label =
      endVar > 0
        ? `+${endVar}d slip`
        : endVar < 0
          ? `${Math.abs(endVar)}d ahead`
          : 'on track';
    return { StartVarianceDays: startVar, EndVarianceDays: endVar, Label: label };
  }

  /**
   * Aggregates daily per-assignee workload over working days and flags days exceeding
   * `dailyCapacityHours`. Summary (parent) tasks and zero-duration milestones without
   * explicit `EffortHours` or `DailyHours` are skipped.
   */
  public static ComputeResourceLoad(
    tasks: readonly GanttWbsTaskInput[],
    dailyCapacityHours: number = DEFAULT_DAILY_CAPACITY_HOURS,
    calendar?: GanttWorkingCalendar | null,
  ): GanttResourceLoadBucket[] {
    const parentKeys = this.collectParentKeys(tasks);
    const map = new Map<string, ResourceLoadAccumulator>();

    for (const task of tasks) {
      if (parentKeys.has(NormalizeIdKey(task.ID))) continue;
      const assignee = task.Assignee?.trim();
      if (!assignee) continue;

      const allocation = this.resolveTaskAllocation(task, dailyCapacityHours, calendar);
      if (!allocation) continue;

      for (const day of allocation.WorkingDays) {
        this.addAllocationBucket(map, assignee, day, allocation.HoursPerDay, task.ID);
      }
    }

    return Array.from(map.values())
      .map((b) => ({
        Assignee: b.Assignee,
        DateIso: b.DateIso,
        AllocatedHours: b.Hours,
        CapacityHours: dailyCapacityHours,
        IsOverAllocated: b.Hours > dailyCapacityHours,
        TaskIds: b.TaskIds,
      }))
      .sort((a, b) => a.Assignee.localeCompare(b.Assignee) || a.DateIso.localeCompare(b.DateIso));
  }

  /** Collects normalized keys of tasks referenced as `ParentID` by another distinct task. */
  private static collectParentKeys(tasks: readonly GanttWbsTaskInput[]): Set<string> {
    const taskKeys = new Set(tasks.map((t) => NormalizeIdKey(t.ID)));
    const parentKeys = new Set<string>();
    for (const t of tasks) {
      if (!t.ParentID || IdsEqual(t.ParentID, t.ID)) continue;
      const parentKey = NormalizeIdKey(t.ParentID);
      if (taskKeys.has(parentKey)) parentKeys.add(parentKey);
    }
    return parentKeys;
  }

  /** Resolves working-day allocation dates and per-day hours for a single leaf task. */
  private static resolveTaskAllocation(
    task: GanttWbsTaskInput,
    dailyCapacityHours: number,
    calendar?: GanttWorkingCalendar | null,
  ): { WorkingDays: Date[]; HoursPerDay: number } | null {
    const start = StartOfDay(task.StartDate);
    const end = StartOfDay(task.EndDate);
    const spanDays = Math.max(0, CalendarDayDelta(start, end));

    if (spanDays === 0) {
      if (task.EffortHours === undefined && task.DailyHours === undefined) return null;
      const hoursPerDay = task.DailyHours ?? task.EffortHours ?? 0;
      if (hoursPerDay <= 0 || !IsWorkingDay(start, calendar)) return null;
      return { WorkingDays: [start], HoursPerDay: hoursPerDay };
    }

    const workingDays: Date[] = [];
    let cursor = start;
    for (let i = 0; i < spanDays; i++) {
      if (IsWorkingDay(cursor, calendar)) workingDays.push(cursor);
      cursor = AddDays(cursor, 1);
    }
    if (workingDays.length === 0) return null;

    const hoursPerDay =
      task.DailyHours ?? (task.EffortHours !== undefined ? task.EffortHours / workingDays.length : dailyCapacityHours);
    if (hoursPerDay <= 0) return null;
    return { WorkingDays: workingDays, HoursPerDay: hoursPerDay };
  }

  /** Adds a task's daily hours to the assignee/date bucket map. */
  private static addAllocationBucket(
    map: Map<string, ResourceLoadAccumulator>,
    assignee: string,
    day: Date,
    hoursPerDay: number,
    taskId: string,
  ): void {
    const dateIso = FormatIsoDateLocal(day);
    const key = `${assignee.toLowerCase()}|${dateIso}`;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = { Assignee: assignee, DateIso: dateIso, Hours: 0, TaskIds: [] };
      map.set(key, bucket);
    }
    bucket.Hours = Number((bucket.Hours + hoursPerDay).toFixed(2));
    if (!HasId(bucket.TaskIds, taskId)) bucket.TaskIds.push(taskId);
  }

  /** Computes viewport scale mapping dates -> X pixels for any zoom level including `fit_all`. */
  public static ComputeViewportScale(params: {
    ZoomLevel: GanttZoomLevel;
    Tasks: readonly Pick<GanttWbsNode, 'StartDate' | 'EndDate'>[];
    ViewportWidthPx?: number;
    Today?: Date;
  }): GanttViewportScale {
    const today = StartOfDay(params.Today ?? new Date());
    let minDate = today;
    let maxDate = AddDays(today, 30);
    if (params.Tasks.length > 0) {
      minDate = params.Tasks.reduce((m, t) => (t.StartDate < m ? t.StartDate : m), params.Tasks[0]!.StartDate);
      maxDate = params.Tasks.reduce((m, t) => (t.EndDate > m ? t.EndDate : m), params.Tasks[0]!.EndDate);
    }
    const windowStart = AddDays(StartOfDay(minDate), -FIT_ALL_PADDING_DAYS);
    const windowEnd = AddDays(StartOfDay(maxDate), FIT_ALL_PADDING_DAYS);
    const totalDays = Math.max(1, Math.round((windowEnd.getTime() - windowStart.getTime()) / MS_PER_DAY));
    const pxPerDay =
      params.ZoomLevel === 'fit_all'
        ? Math.max(MIN_FIT_ALL_WIDTH_PX, params.ViewportWidthPx ?? MIN_FIT_ALL_WIDTH_PX) / totalDays
        : PX_PER_DAY_BY_ZOOM[params.ZoomLevel];

    const todayOffsetDays = CalendarDayDelta(windowStart, today);
    const todayMarkerX = todayOffsetDays >= 0 && todayOffsetDays <= totalDays ? Number((todayOffsetDays * pxPerDay).toFixed(2)) : null;

    return {
      ZoomLevel: params.ZoomLevel,
      WindowStart: windowStart,
      WindowEnd: windowEnd,
      PixelsPerDay: Number(pxPerDay.toFixed(4)),
      TotalWidthPx: Math.ceil(totalDays * pxPerDay),
      TodayMarkerX: todayMarkerX,
    };
  }

  /** Serializes rolled-up WBS nodes into RFC-4180 CSV text with spreadsheet formula neutralization. */
  public static ExportToCsv(nodes: readonly GanttWbsNode[]): string {
    const esc = (v: string | number | boolean | null): string => {
      if (v === null) return '';
      const s = typeof v === 'string' && FORMULA_TRIGGER_PATTERN.test(v) ? `'${v}` : String(v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['ID', 'Name', 'ParentID', 'Depth', 'StartDate', 'EndDate', 'DurationDays', 'ProgressPct', 'EffortHours', 'Assignee', 'IsCritical', 'Variance'];
    const lines = [header.join(',')];
    for (const n of nodes) {
      lines.push(
        [
          n.ID, n.Name, n.ParentID, n.Depth,
          FormatIsoDateLocal(n.StartDate), FormatIsoDateLocal(n.EndDate),
          n.DurationDays, n.ProgressPct, n.EffortHours, n.Assignee, n.IsCritical, n.Variance?.Label ?? '',
        ].map(esc).join(','),
      );
    }
    return lines.join('\n');
  }

  /** Serializes rolled-up WBS nodes into deterministic formatted JSON. */
  public static ExportToJson(nodes: readonly GanttWbsNode[]): string {
    const serialized = nodes.map((n) => ({
      ID: n.ID,
      Name: n.Name,
      ParentID: n.ParentID,
      Depth: n.Depth,
      IsSummary: n.IsSummary,
      IsMilestone: n.IsMilestone,
      StartDate: FormatIsoDateLocal(n.StartDate),
      EndDate: FormatIsoDateLocal(n.EndDate),
      DurationDays: n.DurationDays,
      ProgressPct: n.ProgressPct,
      EffortHours: n.EffortHours,
      Assignee: n.Assignee,
      IsCritical: n.IsCritical,
      Variance: n.Variance,
    }));
    return `${JSON.stringify(serialized, null, 2)}\n`;
  }
}
