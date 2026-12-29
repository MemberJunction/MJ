import { Injectable } from '@angular/core';
import { DiagramHistoryStack } from '@memberjunction/diagram-core';
import { FlowNode, FlowConnection, FlowSnapshot } from '../interfaces/flow-types';

/** Default undo/redo depth preserved for `<mj-flow-editor>` interactive editing sessions. */
const DEFAULT_FLOW_HISTORY_LIMIT = 50;

/**
 * Snapshot-based undo/redo state management for `<mj-flow-editor>`, backed by
 * `@memberjunction/diagram-core`'s deep-cloning `DiagramHistoryStack`.
 */
@Injectable()
export class FlowStateService {
  private readonly history = new DiagramHistoryStack<FlowSnapshot>(DEFAULT_FLOW_HISTORY_LIMIT);

  public get CanUndo(): boolean {
    return this.history.CanUndo;
  }

  public get CanRedo(): boolean {
    return this.history.CanRedo;
  }

  public get UndoCount(): number {
    return this.history.UndoCount;
  }

  public get RedoCount(): number {
    return this.history.RedoCount;
  }

  /**
   * Push the current state before making a change.
   * Call this BEFORE modifying nodes/connections so the previous state is saved.
   */
  public PushState(nodes: FlowNode[], connections: FlowConnection[]): void {
    this.history.Push({ Nodes: nodes, Connections: connections });
  }

  /**
   * Undo the last change. Returns the previous state snapshot.
   * The caller must pass the CURRENT state so it can be pushed to redo.
   */
  public Undo(currentNodes: FlowNode[], currentConnections: FlowConnection[]): FlowSnapshot | null {
    return this.history.Undo({ Nodes: currentNodes, Connections: currentConnections });
  }

  /**
   * Redo the last undone change. Returns the restored state snapshot.
   * The caller must pass the CURRENT state so it can be pushed to undo.
   */
  public Redo(currentNodes: FlowNode[], currentConnections: FlowConnection[]): FlowSnapshot | null {
    return this.history.Redo({ Nodes: currentNodes, Connections: currentConnections });
  }

  /** Clear all undo/redo history. */
  public Clear(): void {
    this.history.Clear();
  }
}
