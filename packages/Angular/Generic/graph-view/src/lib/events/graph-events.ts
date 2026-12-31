/**
 * @fileoverview Before/After cancelable event argument classes for `@memberjunction/ng-graph-view`.
 *
 * Built on the canonical L0 event hierarchy (`MJEventArgs` / `MJCancellableEventArgs` from
 * `@memberjunction/display-core`):
 * - `Before*` events extend {@link CancellableGraphEventArgs} (which extends `MJCancellableEventArgs`).
 *   Listeners flip `Cancel = true` (with optional `CancelReason`) to halt the operation before it runs.
 * - `After*` events extend `MJEventArgs` and carry non-cancelable payloads.
 *
 * @module @memberjunction/ng-graph-view
 */

import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type {
    GraphDiagramScopePreview,
    GraphEdge,
    GraphLayoutMode,
    GraphNode,
    GraphViewportTransform,
} from '../models/graph-models';

/**
 * Base class for all cancelable graph events. Extends L0 `MJCancellableEventArgs`
 * so `instanceof MJCancellableEventArgs` holds uniformly across L0 → L3.
 */
export class CancellableGraphEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
    constructor(source: TSource | null = null) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 1. Node Selection Events
// ────────────────────────────────────────────────────────────────────

/**
 * Fired BEFORE a node in the graph is selected. Listeners can cancel selection
 * (e.g. if navigation is restricted or unsaved changes exist in an inspector).
 */
export class BeforeNodeSelectEventArgs<TSource = unknown> extends CancellableGraphEventArgs<TSource> {
    constructor(
        public readonly Node: GraphNode,
        public readonly PreviousNode: GraphNode | null = null,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Fired AFTER a node is successfully selected.
 */
export class NodeSelectedEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly Node: GraphNode,
        public readonly PreviousNode: GraphNode | null = null,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 2. Edge Selection Events
// ────────────────────────────────────────────────────────────────────

/**
 * Fired BEFORE an edge relationship is selected.
 */
export class BeforeEdgeSelectEventArgs<TSource = unknown> extends CancellableGraphEventArgs<TSource> {
    constructor(
        public readonly Edge: GraphEdge,
        public readonly SourceNode: GraphNode | null = null,
        public readonly TargetNode: GraphNode | null = null,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Fired AFTER an edge relationship is selected.
 */
export class EdgeSelectedEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly Edge: GraphEdge,
        public readonly SourceNode: GraphNode | null = null,
        public readonly TargetNode: GraphNode | null = null,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 3. Hop Expansion Events (Incremental Lazy Loading & N-Hop Filtering)
// ────────────────────────────────────────────────────────────────────

/**
 * Fired BEFORE expanding graph hops for a given node.
 */
export class BeforeHopExpandEventArgs<TSource = unknown> extends CancellableGraphEventArgs<TSource> {
    constructor(
        public readonly Node: GraphNode,
        public readonly TargetDepth: number,
        public readonly CurrentDepth: number,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Fired AFTER graph hop expansion completes.
 */
export class HopExpandedEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly Node: GraphNode,
        public readonly AddedNodes: GraphNode[],
        public readonly AddedEdges: GraphEdge[],
        public readonly CurrentDepth: number,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 4. Layout Mode Change Events
// ────────────────────────────────────────────────────────────────────

/**
 * Fired BEFORE the layout algorithm changes.
 */
export class BeforeLayoutChangeEventArgs<TSource = unknown> extends CancellableGraphEventArgs<TSource> {
    constructor(
        public readonly NewMode: GraphLayoutMode,
        public readonly CurrentMode: GraphLayoutMode,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Fired AFTER the layout algorithm has recomputed and applied.
 */
export class LayoutChangedEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly NewMode: GraphLayoutMode,
        public readonly PreviousMode: GraphLayoutMode,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 5. Node Navigation Action Events
// ────────────────────────────────────────────────────────────────────

/**
 * Fired BEFORE an entity navigation action triggers (e.g. user clicks "Open Entity Form").
 */
export class BeforeNodeNavigateEventArgs<TSource = unknown> extends CancellableGraphEventArgs<TSource> {
    constructor(
        public readonly Node: GraphNode,
        public readonly EntityName?: string,
        public readonly RecordID?: string,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Fired AFTER entity navigation request has been handed off to navigation service.
 */
export class NodeNavigatedEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly Node: GraphNode,
        public readonly EntityName?: string,
        public readonly RecordID?: string,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 6. Viewport Transform Events (Zoom / Pan)
// ────────────────────────────────────────────────────────────────────

/**
 * Fired whenever viewport zoom or pan changes.
 */
export class ViewportTransformEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly Transform: GraphViewportTransform,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 7. Governance / Custom Node Action Events (e.g. Approve into Canon)
// ────────────────────────────────────────────────────────────────────

/**
 * Standard governance or inspector actions triggered on a graph node.
 */
export type GraphNodeActionKind =
    | 'approve'
    | 'reject'
    | 'resolve-conflict'
    | 'open-grounding'
    | 'open-chunk'
    | (string & {});

/**
 * Fired BEFORE a governance or custom action executes on a node in the inspector.
 */
export class BeforeNodeActionEventArgs<TSource = unknown> extends CancellableGraphEventArgs<TSource> {
    constructor(
        public readonly Node: GraphNode,
        public readonly Action: GraphNodeActionKind,
        public readonly Payload?: Record<string, unknown>,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Fired AFTER a governance or custom action is requested on a node in the inspector.
 */
export class NodeActionEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly Node: GraphNode,
        public readonly Action: GraphNodeActionKind,
        public readonly Payload?: Record<string, unknown>,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 8. Category Filter Change Events
// ────────────────────────────────────────────────────────────────────

/**
 * Fired BEFORE toggling the active category filter in the legend.
 */
export class BeforeCategoryFilterEventArgs<TSource = unknown> extends CancellableGraphEventArgs<TSource> {
    constructor(
        public readonly NextCategory: string | null,
        public readonly CurrentCategory: string | null,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 9. Multi-Selection Change Events
// ────────────────────────────────────────────────────────────────────

/**
 * Fired AFTER the active node/edge selection set changes (single click, multi-select toggle,
 * keyboard `Shift+Space` / `Ctrl+A`, edge selection, or clear).
 */
export class GraphSelectionChangedEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly SelectedNodes: GraphNode[],
        public readonly SelectedNodeIds: string[],
        public readonly SelectedEdge: GraphEdge | null = null,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

// ────────────────────────────────────────────────────────────────────
// 10. Send Subgraph to MJ Diagram Intent Events (§5.8)
// ────────────────────────────────────────────────────────────────────

/**
 * Fired BEFORE dispatching the "Send Subgraph to MJ Diagram" intent to a host callback.
 * Listeners may inspect the allowlisted preview, refine `Title`, or set `Cancel = true` to veto.
 */
export class BeforeSendToDiagramEventArgs<TSource = unknown> extends CancellableGraphEventArgs<TSource> {
    public Title: string;

    constructor(
        public readonly Preview: GraphDiagramScopePreview,
        title: string,
        source: TSource | null = null,
    ) {
        super(source);
        this.Title = title;
    }
}

/**
 * Fired AFTER the user confirms sending the authorized visible subgraph to MJ Diagram.
 * Carries only allowlisted node/edge DTOs and scope metadata — zero raw `TData` or provenance.
 */
export class SendToDiagramEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly Preview: GraphDiagramScopePreview,
        public readonly Title: string,
        source: TSource | null = null,
    ) {
        super(source);
    }
}
