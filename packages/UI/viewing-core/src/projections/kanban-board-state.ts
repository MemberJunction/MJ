import {
  KanbanBoardStateMachine as DisplayKanbanBoardStateMachine,
  type DisplayFieldValue,
  type DisplayRecord,
} from '@memberjunction/display-core';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import { ToDisplayRecord } from '../schema/sql-type-mapping.util.js';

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
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `KanbanBoardStateMachine`.
 * Eliminates duplicated state-machine logic while preserving `ViewingRecord` typing.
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
    const displayRecords: DisplayRecord[] = [];
    const originByDisplay = new WeakMap<DisplayRecord, ViewingRecord>();
    for (const rec of records) {
      const dr = ToDisplayRecord(rec as Record<string, unknown>);
      displayRecords.push(dr);
      originByDisplay.set(dr, rec);
    }

    const snap = DisplayKanbanBoardStateMachine.ApplyOptimisticMove(
      displayRecords,
      request,
      (dr) => getRecordId(originByDisplay.get(dr) ?? (dr as ViewingRecord))
    );

    const nextRecords: ViewingRecord[] = snap.NextRecords.map((dr) => {
      const orig = originByDisplay.get(dr);
      if (orig) {
        return orig;
      }
      return dr as ViewingRecord;
    });

    return {
      NextRecords: nextRecords,
      PreviousRecords: [...records],
      FieldPatches: snap.FieldPatches as Record<string, ViewingFieldValue>,
      Changed: snap.Changed,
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
    return DisplayKanbanBoardStateMachine.ComputeSelection(
      orderedCardIds,
      currentSelection,
      anchorCardId,
      targetCardId,
      options
    );
  }

  /**
   * Toggles a column or swimlane key in a collapsed-keys list immutably.
   */
  public static ToggleCollapsedKey(collapsedKeys: readonly string[], key: string): string[] {
    return DisplayKanbanBoardStateMachine.ToggleCollapsedKey(collapsedKeys, key);
  }

  /**
   * Reorders column keys immutably when a user drags a column header.
   */
  public static ReorderColumns(columnKeys: readonly string[], fromKey: string, toKey: string): string[] {
    return DisplayKanbanBoardStateMachine.ReorderColumns(columnKeys, fromKey, toKey);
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
    const payload: Record<string, DisplayFieldValue> = DisplayKanbanBoardStateMachine.BuildQuickAddPayload(params);
    return payload as Record<string, ViewingFieldValue>;
  }
}
