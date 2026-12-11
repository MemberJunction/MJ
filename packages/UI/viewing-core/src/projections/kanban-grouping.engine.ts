import { EntityFieldInfo, EntityFieldValueListType, EntityInfo, UserInfo } from '@memberjunction/core';
import type { ViewingRecord } from '../types/view-metadata.types.js';

/** Sentinel bucket key used for records missing a group-by value. */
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
}

/**
 * A single column in a {@link KanbanBoardProjection}.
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
}

/**
 * Result of {@link KanbanGroupingEngine.Group}.
 */
export interface KanbanBoardProjection {
  /** Grouping field name. */
  GroupByField: string;
  /** Ordered Kanban columns. */
  Columns: KanbanColumn[];
  /** Total input records placed across columns. */
  TotalRecords: number;
  /** True when grouping was suppressed because `GroupByField` is FLS read-denied. */
  RestrictedByFls: boolean;
}

/**
 * Framework-agnostic L0 engine that groups entity records into ordered Kanban columns,
 * honors `EntityFieldValues` metadata order, enforces WIP limit flags, and respects FLS.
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
    const denied = user ? entity.GetDeniedReadFields(user) : new Set<string>();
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
   * Groups `records` into ordered {@link KanbanColumn}s according to `config`.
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
        TotalRecords: 0,
        RestrictedByFls: false,
      };
    }

    const denied = entityInfo && user ? entityInfo.GetDeniedReadFields(user) : new Set<string>();
    if (denied.has(groupFieldName.toLowerCase())) {
      return {
        GroupByField: groupFieldName,
        Columns: [],
        TotalRecords: 0,
        RestrictedByFls: true,
      };
    }

    const fieldInfo = entityInfo?.Fields.find(
      (f) => f.Name.toLowerCase() === groupFieldName.toLowerCase()
    );
    const canonicalField = fieldInfo?.Name ?? groupFieldName;

    const columnOrder = this.buildInitialColumnOrder(config, fieldInfo);
    const buckets = new Map<string, ViewingRecord[]>();
    for (const key of columnOrder) {
      buckets.set(key, []);
    }

    const includeUnassigned = config.IncludeUnassignedColumn !== false;
    const unassignedRecords: ViewingRecord[] = [];
    let totalPlaced = 0;

    for (const record of records) {
      const rawValue = record[canonicalField];
      if (rawValue === null || rawValue === undefined || String(rawValue).trim() === '') {
        if (includeUnassigned) {
          unassignedRecords.push(record);
          totalPlaced++;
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
      totalPlaced++;
    }

    const columns: KanbanColumn[] = [];
    for (const [key, colRecords] of buckets.entries()) {
      const sorted = this.sortRecords(colRecords, config.SortByField, config.SortDirection);
      const wipLimit = this.resolveWipLimit(config.WipLimits, key);
      columns.push({
        Key: key,
        Label: key,
        Records: sorted,
        Count: sorted.length,
        ...(wipLimit !== undefined ? { WipLimit: wipLimit } : {}),
        IsOverWipLimit: wipLimit !== undefined && wipLimit > 0 && sorted.length > wipLimit,
        IsUnassigned: false,
      });
    }

    if (includeUnassigned && unassignedRecords.length > 0) {
      const sortedUnassigned = this.sortRecords(
        unassignedRecords,
        config.SortByField,
        config.SortDirection
      );
      const wipLimit = this.resolveWipLimit(config.WipLimits, KANBAN_UNASSIGNED_KEY);
      columns.push({
        Key: KANBAN_UNASSIGNED_KEY,
        Label: config.UnassignedLabel?.trim() || 'Unassigned',
        Records: sortedUnassigned,
        Count: sortedUnassigned.length,
        ...(wipLimit !== undefined ? { WipLimit: wipLimit } : {}),
        IsOverWipLimit:
          wipLimit !== undefined && wipLimit > 0 && sortedUnassigned.length > wipLimit,
        IsUnassigned: true,
      });
    }

    return {
      GroupByField: canonicalField,
      Columns: columns,
      TotalRecords: totalPlaced,
      RestrictedByFls: false,
    };
  }

  /**
   * Computes the target field value when a card is moved to `targetColumnKey` (`null` for Unassigned).
   */
  public static ResolveTargetValueForColumn(targetColumnKey: string): string | null {
    return targetColumnKey === KANBAN_UNASSIGNED_KEY ? null : targetColumnKey;
  }

  private static buildInitialColumnOrder(
    config: KanbanConfig,
    fieldInfo?: EntityFieldInfo
  ): string[] {
    const order: string[] = [];
    const seen = new Set<string>();

    if (config.ColumnOrder?.length) {
      for (const col of config.ColumnOrder) {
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
