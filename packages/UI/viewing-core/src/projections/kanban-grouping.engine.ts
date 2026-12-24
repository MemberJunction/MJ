import { EntityFieldInfo, EntityFieldValueListType, EntityInfo, UserInfo } from '@memberjunction/core';
import type { KanbanSummaryOp } from '../types/view-config-schemas.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/** Sentinel bucket key used for records missing a group-by or swimlane value. */
export const KANBAN_UNASSIGNED_KEY = '__unassigned__';

/**
 * Configuration for grouping records into a Kanban board projection.
 */
export interface KanbanConfig {
  /** Entity field name used to bucket records into columns (e.g. `'Status'`, `'Stage'`). */
  GroupByField: string;
  /** Optional explicit ordered list of column keys; remaining distinct values append after. */
  ColumnOrder?: readonly string[];
  /** Whether to include an Unassigned column for null/empty values (default `true`). */
  IncludeUnassignedColumn?: boolean;
  /** Display label for the Unassigned column (default `'Unassigned'`). */
  UnassignedLabel?: string;
  /** Optional WIP limits keyed by column key (case-sensitive or normalized match). */
  WipLimits?: Readonly<Record<string, number>>;
  /** Optional field name used to sort cards within each column. */
  SortByField?: string;
  /** Sort direction within each column (default `'asc'`). */
  SortDirection?: 'asc' | 'desc';
  /** Optional entity field grouping records into horizontal swimlanes. */
  SwimlaneField?: string;
  /** Optional explicit ordered list of swimlane keys. */
  SwimlaneOrder?: readonly string[];
  /** Display label for records missing a swimlane value (default `'Unassigned'`). */
  UnassignedSwimlaneLabel?: string;
  /** Optional numeric entity field aggregated into column & swimlane header summary chips. */
  SummaryField?: string;
  /** Aggregation operator applied to `SummaryField` (default `'sum'`). */
  SummaryOp?: KanbanSummaryOp;
  /** Optional column keys currently collapsed into narrow vertical rails. */
  CollapsedColumns?: readonly string[];
  /** Optional swimlane keys currently collapsed. */
  CollapsedSwimlanes?: readonly string[];
}

/**
 * A single column in a {@link KanbanBoardProjection} or inside a {@link KanbanSwimlane}.
 */
export interface KanbanColumn {
  /** Column bucket key (`KANBAN_UNASSIGNED_KEY` for blank values). */
  Key: string;
  /** Display label for the column header. */
  Label: string;
  /** Records assigned to this column. */
  Records: ViewingRecord[];
  /** Total records in this column. */
  Count: number;
  /** Configured WIP ceiling, if any. */
  WipLimit?: number;
  /** True when `WipLimit` is positive and `Count > WipLimit`. */
  IsOverWipLimit: boolean;
  /** True for the Unassigned fallback column. */
  IsUnassigned: boolean;
  /** Aggregated numeric summary value when `SummaryField` is configured. */
  SummaryValue?: number | null;
  /** True when this column is collapsed into a vertical rail. */
  IsCollapsed: boolean;
}

/**
 * Horizontal swimlane row grouping Kanban columns by a secondary dimension.
 */
export interface KanbanSwimlane {
  /** Swimlane bucket key (`KANBAN_UNASSIGNED_KEY` for blank values). */
  Key: string;
  /** Display label for the swimlane header. */
  Label: string;
  /** Columns aligned 1:1 with {@link KanbanBoardProjection.Columns}. */
  Columns: KanbanColumn[];
  /** Total records across all columns in this swimlane. */
  TotalRecords: number;
  /** Aggregated numeric summary value for this swimlane when `SummaryField` is configured. */
  SummaryValue?: number | null;
  /** True for the Unassigned fallback swimlane. */
  IsUnassigned: boolean;
  /** True when this swimlane row is collapsed. */
  IsCollapsed: boolean;
}

/**
 * Result of {@link KanbanGroupingEngine.Group}.
 */
export interface KanbanBoardProjection {
  /** Grouping field name. */
  GroupByField: string;
  /** Ordered Kanban columns (across all swimlanes). */
  Columns: KanbanColumn[];
  /** Horizontal swimlanes when `SwimlaneField` is active (empty array when flat board). */
  Swimlanes: KanbanSwimlane[];
  /** Canonical swimlane field name when swimlane grouping is active. */
  SwimlaneField?: string;
  /** Canonical summary metric field name when column summaries are active. */
  SummaryField?: string;
  /** Active summary aggregation operator. */
  SummaryOp?: KanbanSummaryOp;
  /** Board-wide summary aggregate across all placed records. */
  TotalSummaryValue?: number | null;
  /** Total input records placed across columns. */
  TotalRecords: number;
  /** True when grouping was suppressed because `GroupByField` is FLS read-denied. */
  RestrictedByFls: boolean;
}

/**
 * Framework-agnostic L0 engine that groups entity records into ordered Kanban columns
 * and optional horizontal swimlanes, computes per-column numeric summaries, honors
 * `EntityFieldValues` metadata order, enforces WIP limit flags, and respects FLS.
 */
export class KanbanGroupingEngine {
  /**
   * Lists candidate group-by fields on `entity`, excluding PKs, system fields, and FLS-denied fields.
   */
  public static ResolveGroupableFields(
    entity: EntityInfo | null | undefined,
    user?: UserInfo | null
  ): EntityFieldInfo[] {
    if (!entity?.Fields) return [];
    const denied = user ? entity.GetEffectiveDeniedReadFields(user) : new Set<string>();
    const keywords = ['status', 'stage', 'state', 'phase', 'priority', 'category', 'type'];

    return entity.Fields.filter((f) => {
      if (f.IsPrimaryKey || f.Name.startsWith('__mj_')) return false;
      if (denied.has(f.Name.toLowerCase())) return false;
      if (f.ValueListType !== EntityFieldValueListType.None && f.EntityFieldValues.length > 0) {
        return true;
      }
      if (f.TSType === 'boolean') return true;
      return (
        f.TSType === 'string' &&
        keywords.some((kw) => f.Name.toLowerCase().includes(kw))
      );
    }).sort((a, b) => a.Sequence - b.Sequence);
  }

  /**
   * Groups `records` into ordered {@link KanbanColumn}s and optional {@link KanbanSwimlane}s according to `config`.
   */
  public static Group(
    records: readonly ViewingRecord[],
    config: KanbanConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null
  ): KanbanBoardProjection {
    const groupFieldName = config.GroupByField?.trim();
    if (!groupFieldName) {
      return {
        GroupByField: '',
        Columns: [],
        Swimlanes: [],
        TotalRecords: 0,
        RestrictedByFls: false,
      };
    }

    const denied = entityInfo && user ? entityInfo.GetEffectiveDeniedReadFields(user) : new Set<string>();
    if (denied.has(groupFieldName.toLowerCase())) {
      return {
        GroupByField: groupFieldName,
        Columns: [],
        Swimlanes: [],
        TotalRecords: 0,
        RestrictedByFls: true,
      };
    }

    const fieldInfo = entityInfo?.Fields.find(
      (f) => f.Name.toLowerCase() === groupFieldName.toLowerCase()
    );
    const canonicalField = fieldInfo?.Name ?? groupFieldName;

    // Resolve optional summary field (ignore silently if FLS-denied)
    const rawSummaryField = config.SummaryField?.trim();
    const summaryFieldInfo = rawSummaryField
      ? entityInfo?.Fields.find((f) => f.Name.toLowerCase() === rawSummaryField.toLowerCase())
      : undefined;
    const canonicalSummaryField =
      rawSummaryField && !denied.has(rawSummaryField.toLowerCase())
        ? summaryFieldInfo?.Name ?? rawSummaryField
        : undefined;
    const summaryOp: KanbanSummaryOp | undefined = canonicalSummaryField
      ? config.SummaryOp ?? 'sum'
      : undefined;

    // Resolve optional swimlane field (ignore silently if FLS-denied or same as groupByField)
    const rawSwimlaneField = config.SwimlaneField?.trim();
    const swimlaneFieldInfo = rawSwimlaneField
      ? entityInfo?.Fields.find((f) => f.Name.toLowerCase() === rawSwimlaneField.toLowerCase())
      : undefined;
    const canonicalSwimlaneField =
      rawSwimlaneField &&
      !denied.has(rawSwimlaneField.toLowerCase()) &&
      rawSwimlaneField.toLowerCase() !== canonicalField.toLowerCase()
        ? swimlaneFieldInfo?.Name ?? rawSwimlaneField
        : undefined;

    const collapsedColSet = new Set((config.CollapsedColumns ?? []).map((c) => c.toLowerCase()));
    const collapsedLaneSet = new Set((config.CollapsedSwimlanes ?? []).map((l) => l.toLowerCase()));

    const columnOrder = this.buildInitialColumnOrder(config.ColumnOrder, fieldInfo);
    const buckets = new Map<string, ViewingRecord[]>();
    for (const key of columnOrder) {
      buckets.set(key, []);
    }

    const includeUnassigned = config.IncludeUnassignedColumn !== false;
    const unassignedRecords: ViewingRecord[] = [];
    const placedRecords: ViewingRecord[] = [];

    for (const record of records) {
      const rawValue = record[canonicalField];
      if (rawValue === null || rawValue === undefined || String(rawValue).trim() === '') {
        if (includeUnassigned) {
          unassignedRecords.push(record);
          placedRecords.push(record);
        }
        continue;
      }

      const key = String(rawValue);
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(record);
      placedRecords.push(record);
    }

    const columns: KanbanColumn[] = [];
    for (const [key, colRecords] of buckets.entries()) {
      columns.push(
        this.buildColumn(
          key,
          key,
          colRecords,
          false,
          config,
          collapsedColSet,
          canonicalSummaryField,
          summaryOp
        )
      );
    }

    if (includeUnassigned && unassignedRecords.length > 0) {
      columns.push(
        this.buildColumn(
          KANBAN_UNASSIGNED_KEY,
          config.UnassignedLabel?.trim() || 'Unassigned',
          unassignedRecords,
          true,
          config,
          collapsedColSet,
          canonicalSummaryField,
          summaryOp
        )
      );
    }

    const swimlanes = canonicalSwimlaneField
      ? this.buildSwimlanes(
          placedRecords,
          columns,
          canonicalField,
          canonicalSwimlaneField,
          swimlaneFieldInfo,
          config,
          collapsedColSet,
          collapsedLaneSet,
          canonicalSummaryField,
          summaryOp
        )
      : [];

    const totalSummaryValue = canonicalSummaryField
      ? this.computeSummary(placedRecords, canonicalSummaryField, summaryOp ?? 'sum')
      : undefined;

    return {
      GroupByField: canonicalField,
      Columns: columns,
      Swimlanes: swimlanes,
      ...(canonicalSwimlaneField ? { SwimlaneField: canonicalSwimlaneField } : {}),
      ...(canonicalSummaryField ? { SummaryField: canonicalSummaryField, SummaryOp: summaryOp } : {}),
      ...(totalSummaryValue !== undefined ? { TotalSummaryValue: totalSummaryValue } : {}),
      TotalRecords: placedRecords.length,
      RestrictedByFls: false,
    };
  }

  /**
   * Computes the target field value when a card is moved to `targetColumnKey` (`null` for Unassigned).
   */
  public static ResolveTargetValueForColumn(targetColumnKey: string): string | null {
    return targetColumnKey === KANBAN_UNASSIGNED_KEY ? null : targetColumnKey;
  }

  /**
   * Aggregates a numeric field across a slice of records using `op`.
   */
  public static ComputeSummary(
    records: readonly ViewingRecord[],
    summaryField: string,
    op: KanbanSummaryOp = 'sum'
  ): number | null {
    return this.computeSummary(records, summaryField, op);
  }

  private static buildColumn(
    key: string,
    label: string,
    colRecords: ViewingRecord[],
    isUnassigned: boolean,
    config: KanbanConfig,
    collapsedColSet: ReadonlySet<string>,
    summaryField?: string,
    summaryOp?: KanbanSummaryOp
  ): KanbanColumn {
    const sorted = this.sortRecords(colRecords, config.SortByField, config.SortDirection);
    const wipLimit = this.resolveWipLimit(config.WipLimits, key);
    const summaryValue = summaryField
      ? this.computeSummary(sorted, summaryField, summaryOp ?? 'sum')
      : undefined;

    return {
      Key: key,
      Label: label,
      Records: sorted,
      Count: sorted.length,
      ...(wipLimit !== undefined ? { WipLimit: wipLimit } : {}),
      IsOverWipLimit: wipLimit !== undefined && wipLimit > 0 && sorted.length > wipLimit,
      IsUnassigned: isUnassigned,
      ...(summaryValue !== undefined ? { SummaryValue: summaryValue } : {}),
      IsCollapsed: collapsedColSet.has(key.toLowerCase()),
    };
  }

  private static buildSwimlanes(
    placedRecords: readonly ViewingRecord[],
    topColumns: readonly KanbanColumn[],
    groupField: string,
    swimlaneField: string,
    swimlaneFieldInfo: EntityFieldInfo | undefined,
    config: KanbanConfig,
    collapsedColSet: ReadonlySet<string>,
    collapsedLaneSet: ReadonlySet<string>,
    summaryField?: string,
    summaryOp?: KanbanSummaryOp
  ): KanbanSwimlane[] {
    const laneOrder = this.buildInitialColumnOrder(config.SwimlaneOrder, swimlaneFieldInfo);
    const laneBuckets = new Map<string, ViewingRecord[]>();
    for (const laneKey of laneOrder) {
      laneBuckets.set(laneKey, []);
    }
    const unassignedLaneRecords: ViewingRecord[] = [];

    for (const record of placedRecords) {
      const rawLane = record[swimlaneField];
      if (rawLane === null || rawLane === undefined || String(rawLane).trim() === '') {
        unassignedLaneRecords.push(record);
        continue;
      }
      const laneKey = String(rawLane);
      let list = laneBuckets.get(laneKey);
      if (!list) {
        list = [];
        laneBuckets.set(laneKey, list);
      }
      list.push(record);
    }

    const lanes: KanbanSwimlane[] = [];
    for (const [laneKey, laneRecords] of laneBuckets.entries()) {
      if (laneRecords.length === 0 && !laneOrder.includes(laneKey)) continue;
      lanes.push(
        this.buildSingleSwimlane(
          laneKey,
          laneKey,
          laneRecords,
          false,
          topColumns,
          groupField,
          config,
          collapsedColSet,
          collapsedLaneSet,
          summaryField,
          summaryOp
        )
      );
    }

    if (unassignedLaneRecords.length > 0) {
      lanes.push(
        this.buildSingleSwimlane(
          KANBAN_UNASSIGNED_KEY,
          config.UnassignedSwimlaneLabel?.trim() || 'Unassigned',
          unassignedLaneRecords,
          true,
          topColumns,
          groupField,
          config,
          collapsedColSet,
          collapsedLaneSet,
          summaryField,
          summaryOp
        )
      );
    }

    return lanes;
  }

  private static buildSingleSwimlane(
    laneKey: string,
    laneLabel: string,
    laneRecords: readonly ViewingRecord[],
    isUnassigned: boolean,
    topColumns: readonly KanbanColumn[],
    groupField: string,
    config: KanbanConfig,
    collapsedColSet: ReadonlySet<string>,
    collapsedLaneSet: ReadonlySet<string>,
    summaryField?: string,
    summaryOp?: KanbanSummaryOp
  ): KanbanSwimlane {
    const byCol = new Map<string, ViewingRecord[]>();
    for (const col of topColumns) {
      byCol.set(col.Key, []);
    }
    for (const record of laneRecords) {
      const rawVal = record[groupField];
      const colKey =
        rawVal === null || rawVal === undefined || String(rawVal).trim() === ''
          ? KANBAN_UNASSIGNED_KEY
          : String(rawVal);
      byCol.get(colKey)?.push(record);
    }

    const laneColumns = topColumns.map((col) =>
      this.buildColumn(
        col.Key,
        col.Label,
        byCol.get(col.Key) ?? [],
        col.IsUnassigned,
        config,
        collapsedColSet,
        summaryField,
        summaryOp
      )
    );

    const summaryValue = summaryField
      ? this.computeSummary(laneRecords, summaryField, summaryOp ?? 'sum')
      : undefined;

    return {
      Key: laneKey,
      Label: laneLabel,
      Columns: laneColumns,
      TotalRecords: laneRecords.length,
      ...(summaryValue !== undefined ? { SummaryValue: summaryValue } : {}),
      IsUnassigned: isUnassigned,
      IsCollapsed: collapsedLaneSet.has(laneKey.toLowerCase()),
    };
  }

  private static computeSummary(
    records: readonly ViewingRecord[],
    summaryField: string,
    op: KanbanSummaryOp
  ): number | null {
    if (op === 'count') {
      return records.length;
    }
    let sum = 0;
    let count = 0;
    let min: number | null = null;
    let max: number | null = null;
    for (const rec of records) {
      const raw: ViewingFieldValue = rec[summaryField];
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
      case 'sum':
        return sum;
      case 'avg':
        return sum / count;
      case 'min':
        return min;
      case 'max':
        return max;
    }
  }

  private static buildInitialColumnOrder(
    explicitOrder: readonly string[] | undefined,
    fieldInfo?: EntityFieldInfo
  ): string[] {
    const order: string[] = [];
    const seen = new Set<string>();

    if (explicitOrder?.length) {
      for (const col of explicitOrder) {
        if (col && col !== KANBAN_UNASSIGNED_KEY && !seen.has(col)) {
          seen.add(col);
          order.push(col);
        }
      }
      return order;
    }

    if (fieldInfo?.EntityFieldValues?.length) {
      const sortedValues = [...fieldInfo.EntityFieldValues].sort(
        (a, b) => a.Sequence - b.Sequence
      );
      for (const item of sortedValues) {
        if (item.Value && !seen.has(item.Value)) {
          seen.add(item.Value);
          order.push(item.Value);
        }
      }
    }

    return order;
  }

  private static resolveWipLimit(
    wipLimits: Readonly<Record<string, number>> | undefined,
    key: string
  ): number | undefined {
    if (!wipLimits) return undefined;
    if (Object.prototype.hasOwnProperty.call(wipLimits, key)) {
      return wipLimits[key];
    }
    const lowerKey = key.toLowerCase();
    for (const [k, limit] of Object.entries(wipLimits)) {
      if (k.toLowerCase() === lowerKey) {
        return limit;
      }
    }
    return undefined;
  }

  private static sortRecords(
    records: ViewingRecord[],
    sortField?: string,
    direction: 'asc' | 'desc' = 'asc'
  ): ViewingRecord[] {
    if (!sortField || records.length <= 1) {
      return [...records];
    }
    const mult = direction === 'desc' ? -1 : 1;
    return [...records].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') {
        return (av - bv) * mult;
      }
      if (av instanceof Date && bv instanceof Date) {
        return (av.getTime() - bv.getTime()) * mult;
      }
      return String(av).localeCompare(String(bv)) * mult;
    });
  }
}
