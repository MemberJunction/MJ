/**
 * Pure helper functions translating generic `DisplayRecord[]` datasets into
 * `GanttWbsTaskInput[]`, `GanttDependencyLink[]`, and SVG Bezier connector paths
 * for the pure L1R `GanttChart` widget.
 */

import {
  AddDays,
  CalendarDayDelta,
  ParseGanttDate,
  StartOfDay,
  type DisplayRecord,
  type GanttDependencyLink,
  type GanttDependencyType,
  type GanttViewConfigSpec,
  type GanttWbsNode,
  type GanttWbsTaskInput,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import { ReadFieldText, ReadFieldValue, ResolveRecordKey, ToFiniteNumber } from '../../core/record-utils.js';

const VALID_LINK_TYPES = new Set<GanttDependencyType>(['FS', 'SS', 'FF', 'SF']);

/** Display metadata per task complementing `GanttWbsTaskInput`. */
export interface GanttTaskDisplayMeta {
  Status: string | null;
  Swimlane: string | null;
  ColorKey: string | null;
  Record: DisplayRecord;
}

/** Extracts normalized WBS tasks, display metadata, and dependency links from arbitrary records. */
export function ExtractGanttTasksAndLinks(
  records: readonly DisplayRecord[],
  config: GanttViewConfigSpec,
  schema: IDatasetSchema,
  getRecordKey?: (record: DisplayRecord, index: number) => string,
): {
  Tasks: GanttWbsTaskInput[];
  Links: GanttDependencyLink[];
  RecordsById: Map<string, DisplayRecord>;
  MetaById: Map<string, GanttTaskDisplayMeta>;
} {
  const startField = config.startDateField || 'StartDate';
  const endField = config.endDateField || 'EndDate';
  const titleField = config.titleField || schema.TitleField || 'Name';
  const parentField = config.parentField ?? null;
  const depField = config.dependencyField ?? null;
  const progressField = config.progressField ?? null;
  const effortField = config.effortField ?? null;
  const assigneeField = config.assigneeField ?? null;
  const baseStartField = config.baselineStartField ?? null;
  const baseEndField = config.baselineEndField ?? null;
  const statusField = config.statusField ?? null;
  const swimlaneField = config.swimlaneField ?? null;
  const colorByField = config.colorByField ?? null;

  const tasks: GanttWbsTaskInput[] = [];
  const links: GanttDependencyLink[] = [];
  const recordsById = new Map<string, DisplayRecord>();
  const metaById = new Map<string, GanttTaskDisplayMeta>();
  const today = StartOfDay(new Date());

  records.forEach((rec, idx) => {
    const id = ResolveRecordKey(rec, idx, schema, getRecordKey);
    recordsById.set(id, rec);
    metaById.set(id, {
      Status: statusField ? (ReadFieldText(rec, statusField) || null) : null,
      Swimlane: swimlaneField ? (ReadFieldText(rec, swimlaneField) || null) : null,
      ColorKey: colorByField ? (ReadFieldText(rec, colorByField) || null) : null,
      Record: rec,
    });
    const startRaw = ReadFieldValue(rec, startField);
    const endRaw = ReadFieldValue(rec, endField);
    const start = ParseGanttDate(startRaw instanceof Date || typeof startRaw === 'string' ? startRaw : null) ?? today;
    const endParsed = ParseGanttDate(endRaw instanceof Date || typeof endRaw === 'string' ? endRaw : null);
    const end = endParsed && endParsed >= start ? endParsed : AddDays(start, 3);
    const baseStartRaw = baseStartField ? ReadFieldValue(rec, baseStartField) : null;
    const baseEndRaw = baseEndField ? ReadFieldValue(rec, baseEndField) : null;
    const baseStart = ParseGanttDate(baseStartRaw instanceof Date || typeof baseStartRaw === 'string' ? baseStartRaw : null);
    const baseEnd = ParseGanttDate(baseEndRaw instanceof Date || typeof baseEndRaw === 'string' ? baseEndRaw : null);

    tasks.push({
      ID: id,
      Name: ReadFieldText(rec, titleField, id),
      ParentID: parentField ? (ReadFieldText(rec, parentField) || null) : null,
      StartDate: StartOfDay(start),
      EndDate: StartOfDay(end),
      BaselineStartDate: baseStart ? StartOfDay(baseStart) : null,
      BaselineEndDate: baseEnd ? StartOfDay(baseEnd) : null,
      ProgressPct: progressField ? Math.max(0, Math.min(100, ToFiniteNumber(ReadFieldValue(rec, progressField)) ?? 0)) : 0,
      EffortHours: effortField ? (ToFiniteNumber(ReadFieldValue(rec, effortField)) ?? 0) : 0,
      Assignee: assigneeField ? (ReadFieldText(rec, assigneeField) || null) : null,
    });

    if (depField) {
      const parsedLinks = parseDependencyField(id, ReadFieldValue(rec, depField));
      links.push(...parsedLinks);
    }
  });

  return { Tasks: tasks, Links: links, RecordsById: recordsById, MetaById: metaById };
}

function parseDependencyField(successorId: string, raw: unknown): GanttDependencyLink[] {
  if (!raw) return [];
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((part, idx) => {
        const match = /^([^:]+)(?::(FS|SS|FF|SF))?(?::(-?\d+))?$/i.exec(part);
        const predId = (match?.[1] ?? part).trim();
        const typeRaw = (match?.[2] ?? 'FS').toUpperCase() as GanttDependencyType;
        const type = VALID_LINK_TYPES.has(typeRaw) ? typeRaw : 'FS';
        const lagDays = match?.[3] ? Number(match[3]) : 0;
        return {
          ID: `${predId}->${successorId}-${idx}`,
          PredecessorID: predId,
          SuccessorID: successorId,
          Type: type,
          LagDays: Number.isFinite(lagDays) ? lagDays : 0,
        };
      });
  }
  if (Array.isArray(raw)) {
    return raw
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
      .map((entry, idx) => {
        const predId = String(entry['PredecessorID'] ?? entry['predecessorId'] ?? entry['id'] ?? '').trim();
        const typeCandidate = String(entry['Type'] ?? entry['type'] ?? 'FS').toUpperCase() as GanttDependencyType;
        const type = VALID_LINK_TYPES.has(typeCandidate) ? typeCandidate : 'FS';
        const lag = Number(entry['LagDays'] ?? entry['lagDays'] ?? 0);
        return {
          ID: String(entry['ID'] ?? `${predId}->${successorId}-${idx}`),
          PredecessorID: predId,
          SuccessorID: successorId,
          Type: type,
          LagDays: Number.isFinite(lag) ? lag : 0,
        };
      })
      .filter((l) => l.PredecessorID.length > 0);
  }
  return [];
}

/** Builds a smooth cubic Bezier SVG path connecting two Gantt task bars. */
export function BuildBezierLinkPath(
  linkType: GanttDependencyType,
  fromRect: { X: number; Width: number; CenterY: number },
  toRect: { X: number; Width: number; CenterY: number },
): string {
  const startX = linkType === 'SS' || linkType === 'SF' ? fromRect.X : fromRect.X + fromRect.Width;
  const endX = linkType === 'FF' || linkType === 'SF' ? toRect.X + toRect.Width : toRect.X;
  const startY = fromRect.CenterY;
  const endY = toRect.CenterY;
  const curveOffset = Math.max(24, Math.abs(endX - startX) * 0.45);
  const c1x = linkType === 'SS' || linkType === 'SF' ? startX - curveOffset : startX + curveOffset;
  const c2x = linkType === 'FF' || linkType === 'SF' ? endX + curveOffset : endX - curveOffset;
  return `M ${startX} ${startY} C ${c1x} ${startY}, ${c2x} ${endY}, ${endX} ${endY}`;
}

/** Filters rolled-up WBS nodes to hide descendants of collapsed summary rows. */
export function FilterVisibleWbsNodes(
  nodes: readonly GanttWbsNode[],
  collapsedIds: ReadonlySet<string>,
): GanttWbsNode[] {
  const byId = new Map<string, GanttWbsNode>();
  for (const n of nodes) byId.set(n.ID, n);
  return nodes.filter((node) => {
    let parentId = node.ParentID;
    while (parentId) {
      if (collapsedIds.has(parentId)) return false;
      parentId = byId.get(parentId)?.ParentID ?? null;
    }
    return true;
  });
}

/** Converts a date to horizontal X pixel offset relative to `windowStart`. */
export function DateToPixelX(date: Date, windowStart: Date, pxPerDay: number): number {
  return Number((CalendarDayDelta(windowStart, StartOfDay(date)) * pxPerDay).toFixed(2));
}
