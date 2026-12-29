/**
 * @fileoverview Canonical L0-rooted event args for `@memberjunction/ng-hierarchy-canvas`.
 */

import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type {
  HierarchyCanvasExportFormat,
  HierarchyCanvasOrientation,
  HierarchyCanvasRenderedNode,
} from './hierarchy-canvas.types';

/** Emitted before a node expands. Set `args.Cancel = true` to suppress. */
export class BeforeHierarchyNodeExpandEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  constructor(source: TSource, node: HierarchyCanvasRenderedNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted after a node expands. */
export class AfterHierarchyNodeExpandEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  constructor(source: TSource, node: HierarchyCanvasRenderedNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted before a node collapses. Set `args.Cancel = true` to suppress. */
export class BeforeHierarchyNodeCollapseEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  constructor(source: TSource, node: HierarchyCanvasRenderedNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted after a node collapses. */
export class AfterHierarchyNodeCollapseEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  constructor(source: TSource, node: HierarchyCanvasRenderedNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted before a node is selected. Set `args.Cancel = true` to suppress. */
export class BeforeHierarchyNodeSelectEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  constructor(source: TSource, node: HierarchyCanvasRenderedNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted after a node is selected. */
export class AfterHierarchyNodeSelectEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  constructor(source: TSource, node: HierarchyCanvasRenderedNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted before a node is reparented (via pointer drag OR keyboard move mode). Set `args.Cancel = true` to reject. */
export class BeforeNodeReparentEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  public readonly OldParentID: string | null;
  public readonly NewParentID: string | null;
  public readonly NewParentNode: HierarchyCanvasRenderedNode<TData> | null;

  constructor(
    source: TSource,
    node: HierarchyCanvasRenderedNode<TData>,
    oldParentId: string | null,
    newParentId: string | null,
    newParentNode: HierarchyCanvasRenderedNode<TData> | null,
  ) {
    super(source);
    this.Node = node;
    this.OldParentID = oldParentId;
    this.NewParentID = newParentId;
    this.NewParentNode = newParentNode;
  }
}

/** Emitted after a node has been reparented. */
export class AfterNodeReparentEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  public readonly OldParentID: string | null;
  public readonly NewParentID: string | null;
  public readonly NewParentNode: HierarchyCanvasRenderedNode<TData> | null;

  constructor(
    source: TSource,
    node: HierarchyCanvasRenderedNode<TData>,
    oldParentId: string | null,
    newParentId: string | null,
    newParentNode: HierarchyCanvasRenderedNode<TData> | null,
  ) {
    super(source);
    this.Node = node;
    this.OldParentID = oldParentId;
    this.NewParentID = newParentId;
    this.NewParentNode = newParentNode;
  }
}

/** Emitted before subtree focus root changes. */
export class BeforeFocusChangeEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly PreviousFocusID: string | null;
  public readonly NextFocusID: string | null;
  constructor(source: TSource, previousFocusId: string | null, nextFocusId: string | null) {
    super(source);
    this.PreviousFocusID = previousFocusId;
    this.NextFocusID = nextFocusId;
  }
}

/** Emitted after subtree focus root changes. */
export class AfterFocusChangeEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly PreviousFocusID: string | null;
  public readonly NextFocusID: string | null;
  constructor(source: TSource, previousFocusId: string | null, nextFocusId: string | null) {
    super(source);
    this.PreviousFocusID = previousFocusId;
    this.NextFocusID = nextFocusId;
  }
}

/** Emitted when a node action button (`open`, `focus`, `add-child`, `reparent`, etc.) is invoked. */
export class HierarchyNodeActionEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  public readonly Action: string;
  public readonly DomEvent?: Event;
  constructor(source: TSource, node: HierarchyCanvasRenderedNode<TData>, action: string, domEvent?: Event) {
    super(source);
    this.Node = node;
    this.Action = action;
    this.DomEvent = domEvent;
  }
}

/** Emitted on node click or double-click. */
export class HierarchyNodeInteractionEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: HierarchyCanvasRenderedNode<TData>;
  public readonly DomEvent?: MouseEvent | KeyboardEvent;
  constructor(source: TSource, node: HierarchyCanvasRenderedNode<TData>, domEvent?: MouseEvent | KeyboardEvent) {
    super(source);
    this.Node = node;
    this.DomEvent = domEvent;
  }
}

/** Emitted when the canvas orientation switches. */
export class HierarchyOrientationChangeEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly PreviousOrientation: HierarchyCanvasOrientation;
  public readonly NextOrientation: HierarchyCanvasOrientation;
  constructor(source: TSource, previousOrientation: HierarchyCanvasOrientation, nextOrientation: HierarchyCanvasOrientation) {
    super(source);
    this.PreviousOrientation = previousOrientation;
    this.NextOrientation = nextOrientation;
  }
}

/** Emitted when a toolbar export action (`svg` or `png`) is requested. Set `args.Cancel = true` to handle externally. */
export class HierarchyExportRequestedEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Format: HierarchyCanvasExportFormat;
  constructor(source: TSource, format: HierarchyCanvasExportFormat) {
    super(source);
    this.Format = format;
  }
}
