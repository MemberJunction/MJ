/**
 * @fileoverview Canonical L0-rooted event args for `@memberjunction/ng-cluster-scatter`.
 */

import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type { ClusterScatterPoint, ClusterViewportRect } from './cluster-scatter.types';

/** Emitted before a point click is processed. Set `args.Cancel = true` to suppress. */
export class BeforePointClickEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Point: ClusterScatterPoint;
  constructor(source: TSource, point: ClusterScatterPoint) {
    super(source);
    this.Point = point;
  }
}

/** Emitted after a point click is processed. */
export class AfterPointClickEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Point: ClusterScatterPoint;
  constructor(source: TSource, point: ClusterScatterPoint) {
    super(source);
    this.Point = point;
  }
}

/** Emitted before a hover tooltip opens. Set `args.Cancel = true` to suppress. */
export class BeforePointHoverEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly Point: ClusterScatterPoint;
  constructor(source: TSource, point: ClusterScatterPoint) {
    super(source);
    this.Point = point;
  }
}

/** Emitted after hover state changes (`null` on leave). */
export class AfterPointHoverEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Point: ClusterScatterPoint | null;
  constructor(source: TSource, point: ClusterScatterPoint | null) {
    super(source);
    this.Point = point;
  }
}

/** Emitted before a zoom/pan viewport change. Set `args.Cancel = true` to reject. */
export class BeforeViewportZoomEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly ProposedViewport: ClusterViewportRect;
  constructor(source: TSource, proposedViewport: ClusterViewportRect) {
    super(source);
    this.ProposedViewport = proposedViewport;
  }
}

/** Emitted after the visible viewport changes. */
export class AfterViewportChangeEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Viewport: ClusterViewportRect;
  constructor(source: TSource, viewport: ClusterViewportRect) {
    super(source);
    this.Viewport = viewport;
  }
}

/** Emitted when a cluster legend swatch or convex hull is selected. */
export class ClusterSelectedEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly ClusterId: number;
  public readonly Label: string;
  public readonly Color: string;
  public readonly MemberCount: number;

  constructor(source: TSource, clusterId: number, label: string, color: string, memberCount: number) {
    super(source);
    this.ClusterId = clusterId;
    this.Label = label;
    this.Color = color;
    this.MemberCount = memberCount;
  }
}

/** Emitted when a cluster label is edited inline. */
export class ClusterLabelEditedEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly ClusterId: number;
  public readonly OldLabel: string;
  public readonly NewLabel: string;

  constructor(source: TSource, clusterId: number, oldLabel: string, newLabel: string) {
    super(source);
    this.ClusterId = clusterId;
    this.OldLabel = oldLabel;
    this.NewLabel = newLabel;
  }
}

/** Emitted when the selected point set changes. */
export class ClusterSelectionChangedEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly SelectedPointIds: ReadonlySet<string>;
  constructor(source: TSource, selectedPointIds: ReadonlySet<string>) {
    super(source);
    this.SelectedPointIds = new Set(selectedPointIds);
  }
}
