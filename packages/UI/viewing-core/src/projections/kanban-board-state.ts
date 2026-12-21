import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import { KANBAN_UNASSIGNED_KEY, KanbanGroupingEngine } from './kanban-grouping.engine.js';

/**
 * Request describing a card drag-and-drop move across columns and/or horizontal swimlanes.
 */
export interface KanbanMoveRequest {
  /** Stable identifier of the card being moved. */
  CardId: string;
  /** Column grouping field name updated on the record. */
  GroupByField: string;
  /** Source column key before the move. */
  FromColumnKey: string;
  /** Destination column key after the move. */
  ToColumnKey: string;
  /** Optional swimlane field updated when moving across horizontal swimlanes. */
  SwimlaneField?: string;
  /** Source swimlane key before the move. */
  FromSwimlaneKey?: string;
  /** Destination swimlane key after the move. */
  ToSwimlaneKey?: string;
}

/**
 * Reversible snapshot returned by {@link KanbanBoardStateMachine.ApplyOptimisticMove}.
 * Pass back to {@link KanbanBoardStateMachine.RevertOptimisticMove} if server persistence fails.
 */
export interface KanbanOptimisticMoveSnapshot {
  /** Records updated optimistically for immediate rendering. */
  NextRecords: ViewingRecord[];
  /** Previous records array preserved verbatim for rollback. */
  PreviousRecords: ViewingRecord[];
  /** Exact field patch map to persist via `BaseEntity.Save()` or `SaveInlineCellEdit`. */
  FieldPatches: Record<string, ViewingFieldValue>;
  /** True when the move actually changed at least one field value. */
  Changed: boolean;
}

/**
 * Framework-agnostic L0 state machine for Kanban board interactions:
 * optimistic drag-and-drop moves with instant rollback, Shift+click range multi-select,
 * column collapse/reorder toggles, and quick-add default field payload generation.
 */
export class KanbanBoardStateMachine {
  /**
   * Produces an immutable optimistic `NextRecords` array and exact `FieldPatches` map
   * for a drag-and-drop card move, preserving `PreviousRecords` for rollback on error.
   */
  public static ApplyOptimisticMove(
    records: readonly ViewingRecord[],
    request: KanbanMoveRequest,
    getRecordId: (record: ViewingRecord) => string
  ): KanbanOptimisticMoveSnapshot {
    const targetColumnVal = KanbanGroupingEngine.ResolveTargetValueForColumn(request.ToColumnKey);
    const patches: Record<string, ViewingFieldValue> = {
      [request.GroupByField]: targetColumnVal,
    };

    const swimlaneChanged =
      Boolean(request.SwimlaneField) &&
      request.ToSwimlaneKey !== undefined &&
      request.ToSwimlaneKey !== request.FromSwimlaneKey;

    if (swimlaneChanged && request.SwimlaneField && request.ToSwimlaneKey !== undefined) {
      patches[request.SwimlaneField] = KanbanGroupingEngine.ResolveTargetValueForColumn(request.ToSwimlaneKey);
    }

    const columnChanged = request.FromColumnKey !== request.ToColumnKey;
    if (!columnChanged && !swimlaneChanged) {
      return {
        NextRecords: [...records],
        PreviousRecords: [...records],
        FieldPatches: {},
        Changed: false,
      };
    }

    const targetIdLower = request.CardId.trim().toLowerCase();
    let mutated = false;
    const nextRecords = records.map((rec) => {
      if (getRecordId(rec).trim().toLowerCase() !== targetIdLower) {
        return rec;
      }
      mutated = true;
      return { ...rec, ...patches };
    });

    return {
      NextRecords: nextRecords,
      PreviousRecords: [...records],
      FieldPatches: patches,
      Changed: mutated,
    };
  }

  /**
   * Restores the pre-move record list when an optimistic persistence save fails or is canceled.
   */
  public static RevertOptimisticMove(snapshot: KanbanOptimisticMoveSnapshot): ViewingRecord[] {
    return [...snapshot.PreviousRecords];
  }

  /**
   * Computes the next selection set for a card click with optional Shift-range and additive toggle.
   */
  public static ComputeSelection(
    orderedCardIds: readonly string[],
    currentSelection: ReadonlySet<string>,
    anchorCardId: string | null,
    targetCardId: string,
    options: { ShiftKey?: boolean; Toggle?: boolean } = {}
  ): { SelectedIds: Set<string>; NextAnchorId: string } {
    const next = new Set(currentSelection);

    if (options.ShiftKey && anchorCardId) {
      const anchorIdx = orderedCardIds.indexOf(anchorCardId);
      const targetIdx = orderedCardIds.indexOf(targetCardId);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        for (let i = start; i <= end; i++) {
          next.add(orderedCardIds[i]);
        }
        return { SelectedIds: next, NextAnchorId: anchorCardId };
      }
    }

    if (options.Toggle) {
      if (next.has(targetCardId)) {
        next.delete(targetCardId);
      } else {
        next.add(targetCardId);
      }
      return { SelectedIds: next, NextAnchorId: targetCardId };
    }

    return { SelectedIds: new Set([targetCardId]), NextAnchorId: targetCardId };
  }

  /**
   * Toggles a column or swimlane key in a collapsed-keys list immutably.
   */
  public static ToggleCollapsedKey(collapsedKeys: readonly string[], key: string): string[] {
    const lower = key.toLowerCase();
    const exists = collapsedKeys.some((k) => k.toLowerCase() === lower);
    if (exists) {
      return collapsedKeys.filter((k) => k.toLowerCase() !== lower);
    }
    return [...collapsedKeys, key];
  }

  /**
   * Reorders column keys immutably when a user drags a column header.
   */
  public static ReorderColumns(columnKeys: readonly string[], fromKey: string, toKey: string): string[] {
    const list = [...columnKeys];
    const fromIdx = list.indexOf(fromKey);
    const toIdx = list.indexOf(toKey);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
      return list;
    }
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    return list;
  }

  /**
   * Builds the default field-value payload for inline quick-add inside a Kanban column (and optional swimlane).
   */
  public static BuildQuickAddPayload(params: {
    GroupByField: string;
    ColumnKey: string;
    TitleField?: string;
    TitleValue?: string;
    SwimlaneField?: string;
    SwimlaneKey?: string;
  }): Record<string, ViewingFieldValue> {
    const payload: Record<string, ViewingFieldValue> = {};
    if (params.GroupByField) {
      payload[params.GroupByField] =
        params.ColumnKey === KANBAN_UNASSIGNED_KEY ? null : params.ColumnKey;
    }
    if (params.SwimlaneField && params.SwimlaneKey !== undefined) {
      payload[params.SwimlaneField] =
        params.SwimlaneKey === KANBAN_UNASSIGNED_KEY ? null : params.SwimlaneKey;
    }
    if (params.TitleField && params.TitleValue !== undefined) {
      payload[params.TitleField] = params.TitleValue.trim();
    }
    return payload;
  }
}
