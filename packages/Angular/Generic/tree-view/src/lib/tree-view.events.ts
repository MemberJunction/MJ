/**
 * @fileoverview Canonical L0-rooted event args for `@memberjunction/ng-tree-view`.
 */

import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type { TreeViewNode } from './tree-view.types';

/** Emitted before a node is selected. */
export class BeforeTreeNodeSelectEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  public readonly IsAdditive: boolean;
  constructor(source: TSource, node: TreeViewNode<TData>, isAdditive: boolean) {
    super(source);
    this.Node = node;
    this.IsAdditive = isAdditive;
  }
}

/** Emitted after a node is selected. */
export class AfterTreeNodeSelectEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  public readonly SelectedIDs: string[];
  constructor(source: TSource, node: TreeViewNode<TData>, selectedIds: string[]) {
    super(source);
    this.Node = node;
    this.SelectedIDs = selectedIds;
  }
}

/** Emitted before a node is deselected. */
export class BeforeTreeNodeDeselectEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  constructor(source: TSource, node: TreeViewNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted after a node is deselected. */
export class AfterTreeNodeDeselectEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  public readonly SelectedIDs: string[];
  constructor(source: TSource, node: TreeViewNode<TData>, selectedIds: string[]) {
    super(source);
    this.Node = node;
    this.SelectedIDs = selectedIds;
  }
}

/** Emitted before a branch node expands. */
export class BeforeTreeNodeExpandEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  constructor(source: TSource, node: TreeViewNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted after a branch node expands. */
export class AfterTreeNodeExpandEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  constructor(source: TSource, node: TreeViewNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted before a branch node collapses. */
export class BeforeTreeNodeCollapseEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  constructor(source: TSource, node: TreeViewNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted after a branch node collapses. */
export class AfterTreeNodeCollapseEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  constructor(source: TSource, node: TreeViewNode<TData>) {
    super(source);
    this.Node = node;
  }
}

/** Emitted before keyboard navigation moves focus. */
export class BeforeTreeKeyboardNavigateEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Key: string;
  public readonly CurrentNode: TreeViewNode<TData> | null;
  public readonly TargetNode: TreeViewNode<TData>;
  constructor(source: TSource, key: string, currentNode: TreeViewNode<TData> | null, targetNode: TreeViewNode<TData>) {
    super(source);
    this.Key = key;
    this.CurrentNode = currentNode;
    this.TargetNode = targetNode;
  }
}

/** Emitted after keyboard navigation moves focus. */
export class AfterTreeKeyboardNavigateEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Key: string;
  public readonly PreviousNode: TreeViewNode<TData> | null;
  public readonly CurrentNode: TreeViewNode<TData>;
  constructor(source: TSource, key: string, previousNode: TreeViewNode<TData> | null, currentNode: TreeViewNode<TData>) {
    super(source);
    this.Key = key;
    this.PreviousNode = previousNode;
    this.CurrentNode = currentNode;
  }
}

/** Emitted before a node click is processed. */
export class BeforeTreeNodeClickEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  public readonly DomEvent: MouseEvent;
  constructor(source: TSource, node: TreeViewNode<TData>, domEvent: MouseEvent) {
    super(source);
    this.Node = node;
    this.DomEvent = domEvent;
  }
}

/** Emitted after a node click is processed. */
export class AfterTreeNodeClickEventArgs<TData = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Node: TreeViewNode<TData>;
  public readonly DomEvent: MouseEvent;
  constructor(source: TSource, node: TreeViewNode<TData>, domEvent: MouseEvent) {
    super(source);
    this.Node = node;
    this.DomEvent = domEvent;
  }
}
