/**
 * Pure L0 Kanban grouping, swimlane, WIP limit, and summary aggregation engine.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { DisplayFieldValue, DisplayRecord, IDatasetSchema, IDataFieldSchema } from '../types/dataset-schema.js';
import type { KanbanSummaryOp } from '../types/display-config.js';

/** Sentinel bucket key used for records missing a group-by or swimlane value. */
export const KANBAN_UNASSIGNED_KEY = '__unassigned__';

/** Configuration for grouping records into a Kanban board projection. */
export interface KanbanConfig {
  GroupByField: string;
  ColumnOrder?: readonly string[];
  IncludeUnassignedColumn?: boolean;
  UnassignedLabel?: string;
  WipLimits?: Readonly<Record<string, number>>;
  SortByField?: string;
  SortDirection?: 'asc' | 'desc';
  SwimlaneField?: string;
  SwimlaneOrder?: readonly string[];
  UnassignedSwimlaneLabel?: string;
  SummaryField?: string;
  SummaryOp?: KanbanSummaryOp;
  CollapsedColumns?: readonly string[];
  CollapsedSwimlanes?: readonly string[];
}

/** Single column in a {@link KanbanBoardProjection} or {@link KanbanSwimlane}. */
export interface KanbanColumn {
  Key: string;
  Label: string;
  Records: DisplayRecord[];
  Count: number;
  WipLimit?: number;
  IsOverWipLimit: boolean;
  IsUnassigned: boolean;
  SummaryValue?: number | null;
  IsCollapsed: boolean;
}

/** Horizontal swimlane row grouping Kanban columns by a secondary dimension. */
export interface KanbanSwimlane {
  Key: string;
  Label: string;
  Columns: KanbanColumn[];
  TotalRecords: number;
  SummaryValue?: number | null;
  IsUnassigned: boolean;
  IsCollapsed: boolean;
}

/** Result of {@link KanbanGroupingEngine.Group}. */
export interface KanbanBoardProjection {
  GroupByField: string;
  Columns: KanbanColumn[];
  Swimlanes: KanbanSwimlane[];
  SwimlaneField?: string;
  SummaryField?: string;
  SummaryOp?: KanbanSummaryOp;
  TotalSummaryValue?: number | null;
  TotalRecords: number;
  RestrictedByFls: boolean;
}

/** Pure L0 Kanban board projection engine. */
export class KanbanGroupingEngine {
  /** Lists candidate group-by fields on `schema`, excluding keys and restricted fields. */
  public static ResolveGroupableFields(
    schema: IDatasetSchema | null | undefined,
    deniedFields?: ReadonlySet<string> | null,
  ): IDataFieldSchema[] {
    if (!schema) return [];
    const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
    const keywords = ['status', 'stage', 'state', 'phase', 'priority', 'category', 'type'];
    const visibleLower = new Set(schema.Fields.filter((f) => !denied.has(f.Name.toLowerCase())).map((f) => f.Name.toLowerCase()));
    const hasDisplaySibling = (f: IDataFieldSchema): boolean => {
      if (f.DisplayValueField && visibleLower.has(f.DisplayValueField.trim().toLowerCase())) return true;
      const lower = f.Name.toLowerCase();
      if (lower.endsWith('id') && lower.length > 2) {
        const stem = lower.slice(0, -2).replace(/_$/, '');
        return visibleLower.has(stem) || visibleLower.has(stem + 'name');
      }
      return false;
    };
    return schema.Fields.filter((f) => {
      if (f.IsKey || f.Name.startsWith('__mj_') || denied.has(f.Name.toLowerCase())) return false;
      if (f.DataType === 'uuid' && hasDisplaySibling(f)) return false;
      if (f.AllowedValues && f.AllowedValues.length > 0) return true;
      if (f.DataType === 'boolean') return true;
      return (
        (f.DataType === 'string' || f.DataType === 'uuid') &&
        keywords.some((kw) => f.Name.toLowerCase().includes(kw))
      );
    }).sort((a, b) => {
      const aUuid = a.DataType === 'uuid' ? 1 : 0;
      const bUuid = b.DataType === 'uuid' ? 1 : 0;
      return aUuid - bUuid;
    });
  }

  /** Groups `records` into ordered columns and optional horizontal swimlanes. */
  public static Group(
    records: readonly DisplayRecord[],
    config: KanbanConfig,
    schema?: IDatasetSchema | null,
    deniedFields?: ReadonlySet<string> | null,
  ): KanbanBoardProjection {
    const groupFieldName = config.GroupByField.trim();
    if (!groupFieldName) {
      return { GroupByField: '', Columns: [], Swimlanes: [], TotalRecords: 0, RestrictedByFls: false };
    }
    const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
    if (denied.has(groupFieldName.toLowerCase())) {
      return { GroupByField: groupFieldName, Columns: [], Swimlanes: [], TotalRecords: 0, RestrictedByFls: true };
    }

    const fieldInfo = schema?.Fields.find((f) => f.Name.toLowerCase() === groupFieldName.toLowerCase());
    const canonicalField = fieldInfo?.Name ?? groupFieldName;
    const rawSummary = config.SummaryField?.trim();
    const canonicalSummary = rawSummary && !denied.has(rawSummary.toLowerCase())
      ? (schema?.Fields.find((f) => f.Name.toLowerCase() === rawSummary.toLowerCase())?.Name ?? rawSummary)
      : undefined;
    const summaryOp: KanbanSummaryOp | undefined = canonicalSummary ? (config.SummaryOp ?? 'sum') : undefined;

    const rawSwim = config.SwimlaneField?.trim();
    const swimInfo = rawSwim ? schema?.Fields.find((f) => f.Name.toLowerCase() === rawSwim.toLowerCase()) : undefined;
    const canonicalSwim =
      rawSwim && !denied.has(rawSwim.toLowerCase()) && rawSwim.toLowerCase() !== canonicalField.toLowerCase()
        ? (swimInfo?.Name ?? rawSwim)
        : undefined;

    const collapsedCols = new Set((config.CollapsedColumns ?? []).map((c) => c.toLowerCase()));
    const collapsedLanes = new Set((config.CollapsedSwimlanes ?? []).map((l) => l.toLowerCase()));

    const order = this.buildOrder(config.ColumnOrder, fieldInfo);
    const buckets = new Map<string, DisplayRecord[]>();
    for (const k of order) buckets.set(k, []);
    const includeUnassigned = config.IncludeUnassignedColumn !== false;
    const unassigned: DisplayRecord[] = [];
    const placed: DisplayRecord[] = [];

    for (const rec of records) {
      const raw = rec[canonicalField];
      if (raw === null || raw === undefined || String(raw).trim() === '') {
        if (includeUnassigned) { unassigned.push(rec); placed.push(rec); }
        continue;
      }
      const key = String(raw);
      let list = buckets.get(key);
      if (!list) { list = []; buckets.set(key, list); }
      list.push(rec);
      placed.push(rec);
    }

    const columns: KanbanColumn[] = [];
    for (const [key, list] of buckets.entries()) {
      columns.push(this.buildColumn(key, key, list, false, config, collapsedCols, canonicalSummary, summaryOp));
    }
    if (includeUnassigned && unassigned.length > 0) {
      columns.push(this.buildColumn(KANBAN_UNASSIGNED_KEY, config.UnassignedLabel?.trim() || 'Unassigned', unassigned, true, config, collapsedCols, canonicalSummary, summaryOp));
    }

    const swimlanes = canonicalSwim
      ? this.buildSwimlanes(placed, columns, canonicalField, canonicalSwim, swimInfo, config, collapsedCols, collapsedLanes, canonicalSummary, summaryOp)
      : [];
    const totalSummaryValue = canonicalSummary ? this.ComputeSummary(placed, canonicalSummary, summaryOp ?? 'sum') : undefined;

    return {
      GroupByField: canonicalField,
      Columns: columns,
      Swimlanes: swimlanes,
      ...(canonicalSwim ? { SwimlaneField: canonicalSwim } : {}),
      ...(canonicalSummary ? { SummaryField: canonicalSummary, SummaryOp: summaryOp } : {}),
      ...(totalSummaryValue !== undefined ? { TotalSummaryValue: totalSummaryValue } : {}),
      TotalRecords: placed.length,
      RestrictedByFls: false,
    };
  }

  /** Converts a target column key back into a persisted field value (`null` for Unassigned). */
  public static ResolveTargetValueForColumn(targetColumnKey: string): string | null {
    return targetColumnKey === KANBAN_UNASSIGNED_KEY ? null : targetColumnKey;
  }

  /** Aggregates a numeric field across a slice of records. */
  public static ComputeSummary(records: readonly DisplayRecord[], summaryField: string, op: KanbanSummaryOp = 'sum'): number | null {
    if (op === 'count') return records.length;
    let sum = 0;
    let count = 0;
    let min: number | null = null;
    let max: number | null = null;
    for (const rec of records) {
      const raw: DisplayFieldValue = rec[summaryField];
      if (raw === null || raw === undefined || raw === '') continue;
      const num = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(num)) continue;
      count++;
      sum += num;
      min = min === null ? num : Math.min(min, num);
      max = max === null ? num : Math.max(max, num);
    }
    if (count === 0) return null;
    switch (op) {
      case 'sum': return sum;
      case 'avg': return sum / count;
      case 'min': return min;
      case 'max': return max;
    }
  }

  private static buildColumn(
    key: string,
    label: string,
    colRecords: DisplayRecord[],
    isUnassigned: boolean,
    config: KanbanConfig,
    collapsedCols: ReadonlySet<string>,
    summaryField?: string,
    summaryOp?: KanbanSummaryOp,
  ): KanbanColumn {
    const sorted = this.sortRecords(colRecords, config.SortByField, config.SortDirection);
    const wipLimit = this.resolveWipLimit(config.WipLimits, key);
    const summaryValue = summaryField ? this.ComputeSummary(sorted, summaryField, summaryOp ?? 'sum') : undefined;
    return {
      Key: key,
      Label: label,
      Records: sorted,
      Count: sorted.length,
      ...(wipLimit !== undefined ? { WipLimit: wipLimit } : {}),
      IsOverWipLimit: wipLimit !== undefined && wipLimit > 0 && sorted.length > wipLimit,
      IsUnassigned: isUnassigned,
      ...(summaryValue !== undefined ? { SummaryValue: summaryValue } : {}),
      IsCollapsed: collapsedCols.has(key.toLowerCase()),
    };
  }

  private static buildSwimlanes(
    placed: readonly DisplayRecord[],
    topColumns: readonly KanbanColumn[],
    groupField: string,
    swimlaneField: string,
    swimInfo: IDataFieldSchema | undefined,
    config: KanbanConfig,
    collapsedCols: ReadonlySet<string>,
    collapsedLanes: ReadonlySet<string>,
    summaryField?: string,
    summaryOp?: KanbanSummaryOp,
  ): KanbanSwimlane[] {
    const order = this.buildOrder(config.SwimlaneOrder, swimInfo);
    const buckets = new Map<string, DisplayRecord[]>();
    for (const k of order) buckets.set(k, []);
    const unassigned: DisplayRecord[] = [];
    for (const rec of placed) {
      const raw = rec[swimlaneField];
      if (raw === null || raw === undefined || String(raw).trim() === '') {
        unassigned.push(rec);
        continue;
      }
      const key = String(raw);
      let list = buckets.get(key);
      if (!list) { list = []; buckets.set(key, list); }
      list.push(rec);
    }
    const lanes: KanbanSwimlane[] = [];
    for (const [key, list] of buckets.entries()) {
      if (list.length === 0 && !order.includes(key)) continue;
      lanes.push(this.buildSingleSwimlane(key, key, list, false, topColumns, groupField, config, collapsedCols, collapsedLanes, summaryField, summaryOp));
    }
    if (unassigned.length > 0) {
      lanes.push(this.buildSingleSwimlane(KANBAN_UNASSIGNED_KEY, config.UnassignedSwimlaneLabel?.trim() || 'Unassigned', unassigned, true, topColumns, groupField, config, collapsedCols, collapsedLanes, summaryField, summaryOp));
    }
    return lanes;
  }

  private static buildSingleSwimlane(
    laneKey: string,
    laneLabel: string,
    laneRecords: readonly DisplayRecord[],
    isUnassigned: boolean,
    topColumns: readonly KanbanColumn[],
    groupField: string,
    config: KanbanConfig,
    collapsedCols: ReadonlySet<string>,
    collapsedLanes: ReadonlySet<string>,
    summaryField?: string,
    summaryOp?: KanbanSummaryOp,
  ): KanbanSwimlane {
    const byCol = new Map<string, DisplayRecord[]>();
    for (const col of topColumns) byCol.set(col.Key, []);
    for (const rec of laneRecords) {
      const raw = rec[groupField];
      const colKey = raw === null || raw === undefined || String(raw).trim() === '' ? KANBAN_UNASSIGNED_KEY : String(raw);
      byCol.get(colKey)?.push(rec);
    }
    const cols = topColumns.map((c) => this.buildColumn(c.Key, c.Label, byCol.get(c.Key) ?? [], c.IsUnassigned, config, collapsedCols, summaryField, summaryOp));
    const summaryValue = summaryField ? this.ComputeSummary(laneRecords, summaryField, summaryOp ?? 'sum') : undefined;
    return {
      Key: laneKey,
      Label: laneLabel,
      Columns: cols,
      TotalRecords: laneRecords.length,
      ...(summaryValue !== undefined ? { SummaryValue: summaryValue } : {}),
      IsUnassigned: isUnassigned,
      IsCollapsed: collapsedLanes.has(laneKey.toLowerCase()),
    };
  }

  private static buildOrder(explicitOrder: readonly string[] | undefined, fieldInfo?: IDataFieldSchema): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const source = explicitOrder?.length ? explicitOrder : (fieldInfo?.AllowedValues ?? []);
    for (const val of source) {
      if (val && val !== KANBAN_UNASSIGNED_KEY && !seen.has(val)) {
        seen.add(val);
        out.push(val);
      }
    }
    return out;
  }

  private static resolveWipLimit(wipLimits: Readonly<Record<string, number>> | undefined, key: string): number | undefined {
    if (!wipLimits) return undefined;
    if (Object.prototype.hasOwnProperty.call(wipLimits, key)) return wipLimits[key];
    const lower = key.toLowerCase();
    for (const [k, limit] of Object.entries(wipLimits)) {
      if (k.toLowerCase() === lower) return limit;
    }
    return undefined;
  }

  private static sortRecords(records: DisplayRecord[], sortField?: string, direction: 'asc' | 'desc' = 'asc'): DisplayRecord[] {
    if (!sortField || records.length <= 1) return [...records];
    const mult = direction === 'desc' ? -1 : 1;
    return [...records].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (av === null || av === undefined) return bv === null || bv === undefined ? 0 : 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mult;
      if (av instanceof Date && bv instanceof Date) return (av.getTime() - bv.getTime()) * mult;
      return String(av).localeCompare(String(bv)) * mult;
    });
  }
}
