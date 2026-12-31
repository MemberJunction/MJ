import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import {
  KANBAN_UNASSIGNED_KEY as DISPLAY_KANBAN_UNASSIGNED_KEY,
  KanbanGroupingEngine as DisplayKanbanGroupingEngine,
  type DisplayRecord,
  type KanbanColumn as DisplayKanbanColumn,
  type KanbanSwimlane as DisplayKanbanSwimlane,
} from '@memberjunction/display-core';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import { ToDisplayRecord } from '../schema/sql-type-mapping.util.js';
import type { KanbanSummaryOp } from '../types/view-config-schemas.js';
import type { ViewingRecord } from '../types/view-metadata.types.js';

/** Sentinel bucket key used for records missing a group-by or swimlane value. */
export const KANBAN_UNASSIGNED_KEY = DISPLAY_KANBAN_UNASSIGNED_KEY;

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
  /** Optional WIP limits keyed by column key. */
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

/** A single column in a {@link KanbanBoardProjection} or inside a {@link KanbanSwimlane}. */
export interface KanbanColumn {
  Key: string;
  Label: string;
  Records: ViewingRecord[];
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

function buildDisplayRecordLookup(records: readonly ViewingRecord[]): {
  DisplayRecords: DisplayRecord[];
  OriginByDisplay: WeakMap<DisplayRecord, ViewingRecord>;
} {
  const displayRecords: DisplayRecord[] = [];
  const originByDisplay = new WeakMap<DisplayRecord, ViewingRecord>();
  for (const rec of records) {
    const dr = ToDisplayRecord(rec as Record<string, unknown>);
    displayRecords.push(dr);
    originByDisplay.set(dr, rec);
  }
  return { DisplayRecords: displayRecords, OriginByDisplay: originByDisplay };
}

function restoreColumn(
  col: DisplayKanbanColumn,
  originByDisplay: WeakMap<DisplayRecord, ViewingRecord>,
): KanbanColumn {
  return {
    ...col,
    Records: col.Records.map((dr) => originByDisplay.get(dr) ?? (dr as ViewingRecord)),
  };
}

function restoreSwimlane(
  lane: DisplayKanbanSwimlane,
  originByDisplay: WeakMap<DisplayRecord, ViewingRecord>,
): KanbanSwimlane {
  return {
    ...lane,
    Columns: lane.Columns.map((col) => restoreColumn(col, originByDisplay)),
  };
}

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `KanbanGroupingEngine`.
 * Preserves `EntityInfo`/`UserInfo` FLS resolution and `ViewingRecord` identity.
 */
export class KanbanGroupingEngine {
  /**
   * Lists candidate group-by fields on `entity`, excluding PKs, system fields, and FLS-denied fields.
   */
  public static ResolveGroupableFields(
    entity: EntityInfo | null | undefined,
    user?: UserInfo | null,
  ): EntityFieldInfo[] {
    if (!entity?.Fields) return [];
    const schema = EntitySchemaAdapter.FromEntity(entity, { User: user });
    const denied = user ? entity.GetEffectiveDeniedReadFields(user) : undefined;
    const matched = DisplayKanbanGroupingEngine.ResolveGroupableFields(schema, denied);
    const matchedNames = new Set(matched.map((f) => f.Name.toLowerCase()));
    return entity.Fields
      .filter((f) => matchedNames.has(f.Name.toLowerCase()))
      .sort((a, b) => a.Sequence - b.Sequence);
  }

  /**
   * Groups `records` into ordered {@link KanbanColumn}s and optional {@link KanbanSwimlane}s according to `config`.
   */
  public static Group(
    records: readonly ViewingRecord[],
    config: KanbanConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null,
  ): KanbanBoardProjection {
    const schema = entityInfo ? EntitySchemaAdapter.FromEntity(entityInfo, { User: user }) : null;
    const denied = entityInfo && user ? entityInfo.GetEffectiveDeniedReadFields(user) : undefined;
    const { DisplayRecords, OriginByDisplay } = buildDisplayRecordLookup(records);
    const result = DisplayKanbanGroupingEngine.Group(DisplayRecords, config, schema, denied);
    return {
      ...result,
      Columns: result.Columns.map((col) => restoreColumn(col, OriginByDisplay)),
      Swimlanes: result.Swimlanes.map((lane) => restoreSwimlane(lane, OriginByDisplay)),
    };
  }

  /**
   * Resolves the persisted value to write to `GroupByField` (or `SwimlaneField`) when a card
   * is dropped onto `targetColumnKey` (`null` for the Unassigned column).
   */
  public static ResolveTargetValueForColumn(targetColumnKey: string): string | null {
    return DisplayKanbanGroupingEngine.ResolveTargetValueForColumn(targetColumnKey);
  }

  /**
   * Computes a numeric column/swimlane summary aggregate for `summaryField`.
   */
  public static ComputeSummary(
    records: readonly ViewingRecord[],
    summaryField: string,
    op: KanbanSummaryOp = 'sum',
  ): number | null {
    const { DisplayRecords } = buildDisplayRecordLookup(records);
    return DisplayKanbanGroupingEngine.ComputeSummary(DisplayRecords, summaryField, op);
  }
}
