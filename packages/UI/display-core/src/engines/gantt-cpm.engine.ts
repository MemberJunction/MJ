/**
 * Pure L0 deterministic Critical Path Method (CPM) & cascade auto-scheduling engine.
 * 100% MJ-owned — zero third-party Gantt libraries, zero external dependencies.
 *
 * Supports:
 * - Forward pass (`EarlyStart`, `EarlyFinish`)
 * - Backward pass (`LateStart`, `LateFinish`)
 * - `TotalFloat`, `FreeFloat`, and `IsCritical` task + edge flags
 * - `FS`, `SS`, `FF`, `SF` dependency links with positive `LagDays` & negative lead
 * - Deterministic Kahn cycle detection (never loops infinitely; reports exact cycle task IDs)
 * - Cascade auto-scheduling honoring configurable working calendars & holidays
 */

import {
  AddWorkingDays,
  CountWorkingDays,
  NextWorkingDay,
  type GanttWorkingCalendar,
} from './gantt-calendar.engine.js';
import { IdsEqual } from '../utils/id-compare.util.js';

/** Standard project-management dependency link type. */
export type GanttDependencyType = 'FS' | 'SS' | 'FF' | 'SF';

/** Dependency edge connecting predecessor -> successor with optional lag/lead in working days. */
export interface GanttDependencyLink {
  ID: string;
  PredecessorID: string;
  SuccessorID: string;
  Type: GanttDependencyType;
  /** Positive = lag delay in working days; negative = lead overlap in working days. */
  LagDays?: number;
}

/** Leaf/scheduled task input consumed by the CPM engine. */
export interface GanttCpmTaskInput {
  ID: string;
  Name: string;
  /** Scheduled start date (calendar day). */
  StartDate: Date;
  /** Working-day duration (`0` = milestone). */
  DurationDays: number;
  /** Optional explicit constraint preventing start before this date. */
  ConstraintMinStart?: Date | null;
}

/** Computed CPM schedule output for a single task. */
export interface GanttCpmTaskResult {
  ID: string;
  Name: string;
  DurationDays: number;
  IsMilestone: boolean;
  /** Early Start offset in working days from project origin. */
  EarlyStartOffset: number;
  /** Early Finish offset in working days from project origin. */
  EarlyFinishOffset: number;
  /** Late Start offset in working days from project origin. */
  LateStartOffset: number;
  /** Late Finish offset in working days from project origin. */
  LateFinishOffset: number;
  /** Total float (`LateStartOffset - EarlyStartOffset`) in working days. */
  TotalFloat: number;
  /** Free float (slack before delaying any immediate successor) in working days. */
  FreeFloat: number;
  /** True when `TotalFloat === 0` (lies on a critical path). */
  IsCritical: boolean;
  EarlyStart: Date;
  EarlyFinish: Date;
  LateStart: Date;
  LateFinish: Date;
}

/** Computed CPM metadata for a dependency link. */
export interface GanttCpmLinkResult extends GanttDependencyLink {
  SlackDays: number;
  IsCritical: boolean;
}

/** Full result of {@link GanttCpmEngine.ComputeSchedule}. */
export interface GanttCpmScheduleResult {
  ProjectStart: Date;
  ProjectEnd: Date;
  ProjectDurationWorkingDays: number;
  Tasks: GanttCpmTaskResult[];
  Links: GanttCpmLinkResult[];
  CriticalTaskIds: string[];
  CriticalLinkIds: string[];
  HasCycle: boolean;
  CycleTaskIds: string[];
  Error?: string;
}

/** Pure deterministic CPM & cascade auto-scheduling engine. */
export class GanttCpmEngine {
  /**
   * Runs full CPM forward pass, backward pass, float calculation, and critical-path tagging.
   * Detects dependency cycles deterministically and returns cleanly with `HasCycle: true`.
   */
  public static ComputeSchedule(
    tasks: readonly GanttCpmTaskInput[],
    links: readonly GanttDependencyLink[],
    calendar?: GanttWorkingCalendar | null,
    projectStartOverride?: Date,
  ): GanttCpmScheduleResult {
    if (tasks.length === 0) {
      const origin = NextWorkingDay(projectStartOverride ?? new Date(), calendar);
      return {
        ProjectStart: origin,
        ProjectEnd: origin,
        ProjectDurationWorkingDays: 0,
        Tasks: [],
        Links: [],
        CriticalTaskIds: [],
        CriticalLinkIds: [],
        HasCycle: false,
        CycleTaskIds: [],
      };
    }

    const sortedTasks = [...tasks].sort((a, b) => a.ID.localeCompare(b.ID));
    const taskMap = new Map<string, GanttCpmTaskInput>();
    for (const t of sortedTasks) taskMap.set(t.ID, t);
    const validLinks = links.filter((l) => taskMap.has(l.PredecessorID) && taskMap.has(l.SuccessorID));

    const projectStart = NextWorkingDay(
      projectStartOverride ?? this.findEarliestStart(sortedTasks),
      calendar,
    );

    const { order, cycleIds } = this.topologicalSort(sortedTasks, validLinks);
    if (cycleIds.length > 0) {
      return {
        ProjectStart: projectStart,
        ProjectEnd: projectStart,
        ProjectDurationWorkingDays: 0,
        Tasks: [],
        Links: [],
        CriticalTaskIds: [],
        CriticalLinkIds: [],
        HasCycle: true,
        CycleTaskIds: cycleIds,
        Error: `Dependency cycle detected involving task(s): ${cycleIds.join(', ')}.`,
      };
    }

    const incoming = new Map<string, GanttDependencyLink[]>();
    const outgoing = new Map<string, GanttDependencyLink[]>();
    for (const t of sortedTasks) {
      incoming.set(t.ID, []);
      outgoing.set(t.ID, []);
    }
    for (const l of validLinks) {
      outgoing.get(l.PredecessorID)!.push(l);
      incoming.get(l.SuccessorID)!.push(l);
    }

    // Forward pass (offsets in working days from projectStart)
    const es = new Map<string, number>();
    const ef = new Map<string, number>();
    const dur = new Map<string, number>();
    for (const id of order) {
      const task = taskMap.get(id)!;
      const d = Math.max(0, Math.round(task.DurationDays));
      dur.set(id, d);

      const minStartDate = task.ConstraintMinStart ?? task.StartDate;
      let earlyStart = Math.max(0, CountWorkingDays(projectStart, NextWorkingDay(minStartDate, calendar), calendar));

      for (const link of incoming.get(id) ?? []) {
        const predEs = es.get(link.PredecessorID) ?? 0;
        const predEf = ef.get(link.PredecessorID) ?? 0;
        const lag = Math.round(link.LagDays ?? 0);
        const requiredStart = this.computeRequiredSuccessorStart(link.Type, predEs, predEf, d, lag);
        if (requiredStart > earlyStart) earlyStart = requiredStart;
      }

      es.set(id, earlyStart);
      ef.set(id, earlyStart + d);
    }

    const projectDuration = Math.max(0, ...Array.from(ef.values()));

    // Backward pass
    const ls = new Map<string, number>();
    const lf = new Map<string, number>();
    for (let i = order.length - 1; i >= 0; i--) {
      const id = order[i]!;
      const d = dur.get(id) ?? 0;
      let lateFinish = projectDuration;

      for (const link of outgoing.get(id) ?? []) {
        const succLs = ls.get(link.SuccessorID) ?? projectDuration;
        const succLf = lf.get(link.SuccessorID) ?? projectDuration;
        const lag = Math.round(link.LagDays ?? 0);
        const maxPredFinish = this.computeMaxPredecessorFinish(link.Type, succLs, succLf, d, lag);
        if (maxPredFinish < lateFinish) lateFinish = maxPredFinish;
      }

      lf.set(id, lateFinish);
      ls.set(id, lateFinish - d);
    }

    // Build task & link results
    const taskResults: GanttCpmTaskResult[] = [];
    const totalFloatById = new Map<string, number>();
    const criticalTaskIds: string[] = [];

    for (const task of sortedTasks) {
      const id = task.ID;
      const d = dur.get(id) ?? 0;
      const esOff = es.get(id) ?? 0;
      const efOff = ef.get(id) ?? d;
      const lsOff = ls.get(id) ?? esOff;
      const lfOff = lf.get(id) ?? efOff;
      const totalFloat = lsOff - esOff;
      totalFloatById.set(id, totalFloat);

      const outLinks = outgoing.get(id) ?? [];
      let freeFloat = projectDuration - efOff;
      if (outLinks.length > 0) {
        freeFloat = Math.min(
          ...outLinks.map((l) =>
            this.computeEdgeSlack(l, esOff, efOff, es.get(l.SuccessorID) ?? 0, ef.get(l.SuccessorID) ?? 0),
          ),
        );
      }

      const isCritical = totalFloat === 0;
      if (isCritical) criticalTaskIds.push(id);

      taskResults.push({
        ID: id,
        Name: task.Name,
        DurationDays: d,
        IsMilestone: d === 0,
        EarlyStartOffset: esOff,
        EarlyFinishOffset: efOff,
        LateStartOffset: lsOff,
        LateFinishOffset: lfOff,
        TotalFloat: totalFloat,
        FreeFloat: Math.max(0, freeFloat),
        IsCritical: isCritical,
        EarlyStart: AddWorkingDays(projectStart, esOff, calendar),
        EarlyFinish: AddWorkingDays(projectStart, efOff, calendar),
        LateStart: AddWorkingDays(projectStart, lsOff, calendar),
        LateFinish: AddWorkingDays(projectStart, lfOff, calendar),
      });
    }

    const linkResults: GanttCpmLinkResult[] = [];
    const criticalLinkIds: string[] = [];
    for (const link of validLinks) {
      const slack = this.computeEdgeSlack(
        link,
        es.get(link.PredecessorID) ?? 0,
        ef.get(link.PredecessorID) ?? 0,
        es.get(link.SuccessorID) ?? 0,
        ef.get(link.SuccessorID) ?? 0,
      );
      const predCrit = (totalFloatById.get(link.PredecessorID) ?? 1) === 0;
      const succCrit = (totalFloatById.get(link.SuccessorID) ?? 1) === 0;
      const isCritical = predCrit && succCrit && slack === 0;
      if (isCritical) criticalLinkIds.push(link.ID);
      linkResults.push({ ...link, SlackDays: slack, IsCritical: isCritical });
    }

    return {
      ProjectStart: projectStart,
      ProjectEnd: AddWorkingDays(projectStart, projectDuration, calendar),
      ProjectDurationWorkingDays: projectDuration,
      Tasks: taskResults,
      Links: linkResults,
      CriticalTaskIds: criticalTaskIds,
      CriticalLinkIds: criticalLinkIds,
      HasCycle: false,
      CycleTaskIds: [],
    };
  }

  /**
   * Cascades a manual start-date move on `movedTaskId` forward through all dependent successors,
   * honoring `FS`/`SS`/`FF`/`SF` link constraints, lag/lead days, and the working calendar.
   */
  public static CascadeReschedule(
    tasks: readonly GanttCpmTaskInput[],
    links: readonly GanttDependencyLink[],
    movedTaskId: string,
    newStartDate: Date,
    calendar?: GanttWorkingCalendar | null,
  ): GanttCpmScheduleResult {
    const snapped = NextWorkingDay(newStartDate, calendar);
    const updated = tasks.map((t) =>
      IdsEqual(t.ID, movedTaskId)
        ? { ...t, StartDate: snapped, ConstraintMinStart: snapped }
        : { ...t, ConstraintMinStart: t.ConstraintMinStart ?? null },
    );
    return this.ComputeSchedule(updated, links, calendar);
  }

  private static computeRequiredSuccessorStart(
    type: GanttDependencyType,
    predEs: number,
    predEf: number,
    succDur: number,
    lag: number,
  ): number {
    switch (type) {
      case 'FS': return predEf + lag;
      case 'SS': return predEs + lag;
      case 'FF': return predEf + lag - succDur;
      case 'SF': return predEs + lag - succDur;
    }
  }

  private static computeMaxPredecessorFinish(
    type: GanttDependencyType,
    succLs: number,
    succLf: number,
    predDur: number,
    lag: number,
  ): number {
    switch (type) {
      case 'FS': return succLs - lag;
      case 'SS': return succLs - lag + predDur;
      case 'FF': return succLf - lag;
      case 'SF': return succLf - lag + predDur;
    }
  }

  private static computeEdgeSlack(
    link: GanttDependencyLink,
    predEs: number,
    predEf: number,
    succEs: number,
    succEf: number,
  ): number {
    const lag = Math.round(link.LagDays ?? 0);
    switch (link.Type) {
      case 'FS': return succEs - (predEf + lag);
      case 'SS': return succEs - (predEs + lag);
      case 'FF': return succEf - (predEf + lag);
      case 'SF': return succEf - (predEs + lag);
    }
  }

  private static findEarliestStart(tasks: readonly GanttCpmTaskInput[]): Date {
    let earliest = tasks[0]!.StartDate;
    for (let i = 1; i < tasks.length; i++) {
      const candidate = tasks[i]!.StartDate;
      if (candidate.getTime() < earliest.getTime()) earliest = candidate;
    }
    return earliest;
  }

  private static topologicalSort(
    tasks: readonly GanttCpmTaskInput[],
    links: readonly GanttDependencyLink[],
  ): { order: string[]; cycleIds: string[] } {
    const inDeg = new Map<string, number>();
    const out = new Map<string, string[]>();
    for (const t of tasks) {
      inDeg.set(t.ID, 0);
      out.set(t.ID, []);
    }
    for (const l of links) {
      if (l.PredecessorID === l.SuccessorID) {
        return { order: [], cycleIds: [l.PredecessorID] };
      }
      out.get(l.PredecessorID)!.push(l.SuccessorID);
      inDeg.set(l.SuccessorID, (inDeg.get(l.SuccessorID) ?? 0) + 1);
    }

    const queue = tasks.filter((t) => (inDeg.get(t.ID) ?? 0) === 0).map((t) => t.ID);
    const order: string[] = [];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      order.push(cur);
      const nexts = (out.get(cur) ?? []).sort((a, b) => a.localeCompare(b));
      for (const nxt of nexts) {
        const deg = (inDeg.get(nxt) ?? 0) - 1;
        inDeg.set(nxt, deg);
        if (deg === 0) queue.push(nxt);
      }
    }

    if (order.length < tasks.length) {
      const resolved = new Set(order);
      const cycleIds = tasks.map((t) => t.ID).filter((id) => !resolved.has(id));
      return { order: [], cycleIds };
    }
    return { order, cycleIds: [] };
  }
}
