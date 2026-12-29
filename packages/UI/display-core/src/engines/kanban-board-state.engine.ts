/**
 * Pure L0 Kanban interaction state machine: optimistic drag-move with rollback,
 * Shift-range multi-selection, collapse toggling, column reordering, and quick-add payload builder.
 */

import type { DisplayFieldValue, DisplayRecord } from '../types/dataset-schema.js';
import { KANBAN_UNASSIGNED_KEY, KanbanGroupingEngine } from './kanban-grouping.engine.js';

/** Drag-and-drop card move request across columns and/or horizontal swimlanes. */
export interface KanbanMoveRequest {
  CardId: string;
  GroupByField: string;
  FromColumnKey: string;
  ToColumnKey: string;
  SwimlaneField?: string;
  FromSwimlaneKey?: string;
  ToSwimlaneKey?: string;
}

/** Reversible optimistic move snapshot returned by {@link KanbanBoardStateMachine.ApplyOptimisticMove}. */
export interface KanbanOptimisticMoveSnapshot {
  NextRecords: DisplayRecord[];
  PreviousRecords: DisplayRecord[];
  FieldPatches: Record<string, DisplayFieldValue>;
  Changed: boolean;
}

/** Pure L0 state machine for Kanban board interactions. */
export class KanbanBoardStateMachine {
  /** Applies an optimistic card move immutably, preserving `PreviousRecords` for rollback. */
  public static ApplyOptimisticMove(
    records: readonly DisplayRecord[],
    request: KanbanMoveRequest,
    getRecordId: (record: DisplayRecord) => string,
  ): KanbanOptimisticMoveSnapshot {
    const patches: Record<string, DisplayFieldValue> = {
      [request.GroupByField]: KanbanGroupingEngine.ResolveTargetValueForColumn(request.ToColumnKey),
    };
    const swimChanged =
      Boolean(request.SwimlaneField) &&
      request.ToSwimlaneKey !== undefined &&
      request.ToSwimlaneKey !== request.FromSwimlaneKey;
    if (swimChanged && request.SwimlaneField && request.ToSwimlaneKey !== undefined) {
      patches[request.SwimlaneField] = KanbanGroupingEngine.ResolveTargetValueForColumn(request.ToSwimlaneKey);
    }
    if (request.FromColumnKey === request.ToColumnKey && !swimChanged) {
      return { NextRecords: [...records], PreviousRecords: [...records], FieldPatches: {}, Changed: false };
    }
    const targetLower = request.CardId.trim().toLowerCase();
    let changed = false;
    const nextRecords = records.map((rec) => {
      if (getRecordId(rec).trim().toLowerCase() !== targetLower) return rec;
      changed = true;
      return { ...rec, ...patches };
    });
    return { NextRecords: nextRecords, PreviousRecords: [...records], FieldPatches: patches, Changed: changed };
  }

  /** Restores the pre-move record list when a move fails or is canceled. */
  public static RevertOptimisticMove(snapshot: KanbanOptimisticMoveSnapshot): DisplayRecord[] {
    return [...snapshot.PreviousRecords];
  }

  /** Computes the next selection set supporting Shift-range and additive toggle clicks. */
  public static ComputeSelection(
    orderedCardIds: readonly string[],
    currentSelection: ReadonlySet<string>,
    anchorCardId: string | null,
    targetCardId: string,
    options: { ShiftKey?: boolean; Toggle?: boolean } = {},
  ): { SelectedIds: Set<string>; NextAnchorId: string } {
    const next = new Set(currentSelection);
    if (options.ShiftKey && anchorCardId) {
      const a = orderedCardIds.indexOf(anchorCardId);
      const t = orderedCardIds.indexOf(targetCardId);
      if (a >= 0 && t >= 0) {
        for (let i = Math.min(a, t); i <= Math.max(a, t); i++) {
          const id = orderedCardIds[i];
          if (id !== undefined) next.add(id);
        }
        return { SelectedIds: next, NextAnchorId: anchorCardId };
      }
    }
    if (options.Toggle) {
      if (next.has(targetCardId)) next.delete(targetCardId);
      else next.add(targetCardId);
      return { SelectedIds: next, NextAnchorId: targetCardId };
    }
    return { SelectedIds: new Set([targetCardId]), NextAnchorId: targetCardId };
  }

  /** Toggles a collapsed column/swimlane key immutably. */
  public static ToggleCollapsedKey(collapsedKeys: readonly string[], key: string): string[] {
    const lower = key.toLowerCase();
    return collapsedKeys.some((k) => k.toLowerCase() === lower)
      ? collapsedKeys.filter((k) => k.toLowerCase() !== lower)
      : [...collapsedKeys, key];
  }

  /** Reorders column keys immutably. */
  public static ReorderColumns(columnKeys: readonly string[], fromKey: string, toKey: string): string[] {
    const list = [...columnKeys];
    const fromIdx = list.indexOf(fromKey);
    const toIdx = list.indexOf(toKey);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return list;
    const removed = list.splice(fromIdx, 1);
    const moved = removed[0];
    if (moved !== undefined) list.splice(toIdx, 0, moved);
    return list;
  }

  /** Builds the default field payload for inline quick-add in a Kanban column/swimlane. */
  public static BuildQuickAddPayload(params: {
    GroupByField: string;
    ColumnKey: string;
    TitleField?: string;
    TitleValue?: string;
    SwimlaneField?: string;
    SwimlaneKey?: string;
  }): Record<string, DisplayFieldValue> {
    const payload: Record<string, DisplayFieldValue> = {};
    if (params.GroupByField) payload[params.GroupByField] = params.ColumnKey === KANBAN_UNASSIGNED_KEY ? null : params.ColumnKey;
    if (params.SwimlaneField && params.SwimlaneKey !== undefined) {
      payload[params.SwimlaneField] = params.SwimlaneKey === KANBAN_UNASSIGNED_KEY ? null : params.SwimlaneKey;
    }
    if (params.TitleField && params.TitleValue !== undefined) payload[params.TitleField] = params.TitleValue.trim();
    return payload;
  }
}
