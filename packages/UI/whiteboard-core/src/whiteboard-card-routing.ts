/**
 * Pure L0 shared card routing and magnetic snap guides for `@memberjunction/whiteboard-core` (§5.7).
 *
 * Delegates obstacle-avoiding orthogonal connector routing to `@memberjunction/diagram-core`'s
 * `ComputeOrthogonalRoute` and interactive drag alignment snapping to `ComputeAlignmentGuides`.
 */

import {
  ComputeAlignmentGuides,
  ComputeOrthogonalRoute,
  DEFAULT_ALIGNMENT_SNAP_THRESHOLD_PX,
  DEFAULT_ORTHOGONAL_CLEARANCE,
  DEFAULT_ORTHOGONAL_OFFSET,
  DEFAULT_ORTHOGONAL_RADIUS,
  type DiagramObstacleRect,
  type DiagramPoint,
  type DiagramRect,
  type DiagramSide,
  type DiagramSnapGuide,
} from '@memberjunction/diagram-core';
import type { WhiteboardBounds, WhiteboardItem, WhiteboardPoint } from './whiteboard-state.js';

/** Default clearance (px) between orthogonal whiteboard card connectors and sibling cards. */
export const DEFAULT_WHITEBOARD_CONNECTOR_CLEARANCE_PX = DEFAULT_ORTHOGONAL_CLEARANCE; // Reuses diagram-core orthogonal clearance budget.
/** Default elbow corner radius (px) for orthogonal whiteboard card connectors. */
export const DEFAULT_WHITEBOARD_CONNECTOR_RADIUS_PX = DEFAULT_ORTHOGONAL_RADIUS; // Reuses diagram-core orthogonal corner radius.
/** Default straight stub length (px) leaving a whiteboard card edge before the first bend. */
export const DEFAULT_WHITEBOARD_CONNECTOR_OFFSET_PX = DEFAULT_ORTHOGONAL_OFFSET; // Reuses diagram-core orthogonal stub offset.
/** Default magnetic alignment snap threshold (px) when dragging whiteboard cards. */
export const DEFAULT_WHITEBOARD_SNAP_THRESHOLD_PX = DEFAULT_ALIGNMENT_SNAP_THRESHOLD_PX; // Reuses diagram-core alignment snap threshold.

/** Cardinal attachment point on a whiteboard card boundary. */
export interface WhiteboardClippedAnchor {
  Point: WhiteboardPoint;
  Side: DiagramSide;
}

/** Input to {@link RouteWhiteboardOrthogonalCardConnector}. */
export interface WhiteboardOrthogonalRouteInput {
  From: WhiteboardPoint;
  FromSide: DiagramSide;
  To: WhiteboardPoint;
  ToSide: DiagramSide;
  Obstacles: readonly DiagramObstacleRect[];
  SourceObstacleID?: string;
  TargetObstacleID?: string;
  Waypoints?: readonly WhiteboardPoint[];
  Clearance?: number;
  Radius?: number;
  Offset?: number;
}

/** Output of {@link RouteWhiteboardOrthogonalCardConnector}. */
export interface WhiteboardOrthogonalRouteOutput {
  PathD: string;
  Points: WhiteboardPoint[];
  SecondPoint: WhiteboardPoint;
  PenultimatePoint: WhiteboardPoint;
  Degraded: boolean;
}

/** Result of computing magnetic snap guides for a dragged whiteboard card. */
export interface WhiteboardAlignmentSnapOutput {
  Position: WhiteboardPoint;
  Guides: DiagramSnapGuide[];
}

/** True when an item kind represents a rectangular obstacle/snappable box card on the board. */
export function IsWhiteboardBoxObstacleKind(kind: WhiteboardItem['Kind']): boolean {
  return kind === 'sticky'
    || kind === 'shape'
    || kind === 'text'
    || kind === 'image'
    || kind === 'markdown'
    || kind === 'html'
    || kind === 'artifact';
}

/**
 * Clips a connector ray from `bounds` center toward `towards` onto the rectangle's boundary
 * and identifies the intersected cardinal side (`top | right | bottom | left`) for orthogonal stubs.
 */
export function ClipWhiteboardEndpointToBounds(
  bounds: WhiteboardBounds,
  towards: WhiteboardPoint,
): WhiteboardClippedAnchor {
  const cx = bounds.X + bounds.W / 2;
  const cy = bounds.Y + bounds.H / 2;
  const dx = towards.X - cx;
  const dy = towards.Y - cy;
  const hw = Math.max(1, bounds.W / 2);
  const hh = Math.max(1, bounds.H / 2);
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
    return { Point: { X: cx + hw, Y: cy }, Side: 'right' };
  }
  const scaleX = Math.abs(dx) > 0.001 ? hw / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = Math.abs(dy) > 0.001 ? hh / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = Math.min(scaleX, scaleY);
  const px = cx + dx * t;
  const py = cy + dy * t;
  let side: DiagramSide;
  if (scaleX <= scaleY) {
    side = dx >= 0 ? 'right' : 'left';
  }
  else {
    side = dy >= 0 ? 'bottom' : 'top';
  }
  return {
    Point: { X: Math.round(px * 100) / 100, Y: Math.round(py * 100) / 100 },
    Side: side,
  };
}

/**
 * Converts all box items on the active whiteboard page into `DiagramObstacleRect[]`
 * consumable by `@memberjunction/diagram-core`'s orthogonal router.
 */
export function BuildWhiteboardObstacleRects(
  items: readonly WhiteboardItem[],
  itemBounds: (item: WhiteboardItem) => WhiteboardBounds,
): DiagramObstacleRect[] {
  const rects: DiagramObstacleRect[] = [];
  for (const item of items) {
    if (!IsWhiteboardBoxObstacleKind(item.Kind)) {
      continue;
    }
    const b = itemBounds(item);
    if (b.W <= 0 || b.H <= 0) {
      continue;
    }
    rects.push({ ID: item.ID, X: b.X, Y: b.Y, Width: b.W, Height: b.H });
  }
  return rects;
}

/**
 * Routes an orthogonal connector between two whiteboard cards (or detached points) using
 * `@memberjunction/diagram-core`'s obstacle-avoiding A* Manhattan router.
 */
export function RouteWhiteboardOrthogonalCardConnector(
  input: WhiteboardOrthogonalRouteInput,
): WhiteboardOrthogonalRouteOutput {
  const waypoints: DiagramPoint[] | undefined = input.Waypoints?.length
    ? input.Waypoints.map((pt) => ({ X: pt.X, Y: pt.Y }))
    : undefined;
  const route = ComputeOrthogonalRoute({
    Source: { X: input.From.X, Y: input.From.Y },
    SourceSide: input.FromSide,
    Target: { X: input.To.X, Y: input.To.Y },
    TargetSide: input.ToSide,
    Obstacles: input.Obstacles,
    Routing: 'orthogonal',
    Radius: input.Radius ?? DEFAULT_WHITEBOARD_CONNECTOR_RADIUS_PX,
    Offset: input.Offset ?? DEFAULT_WHITEBOARD_CONNECTOR_OFFSET_PX,
    Clearance: input.Clearance ?? DEFAULT_WHITEBOARD_CONNECTOR_CLEARANCE_PX,
    Waypoints: waypoints,
    SourceObstacleID: input.SourceObstacleID,
    TargetObstacleID: input.TargetObstacleID,
  });
  return {
    PathD: route.PathD,
    Points: route.Points.map((pt) => ({ X: pt.X, Y: pt.Y })),
    SecondPoint: { X: route.SecondPoint.X, Y: route.SecondPoint.Y },
    PenultimatePoint: { X: route.PenultimatePoint.X, Y: route.PenultimatePoint.Y },
    Degraded: route.Degraded,
  };
}

/**
 * Computes magnetic horizontal/vertical snap coordinates and guide segments for a dragged
 * whiteboard card against all non-dragged sibling box cards via `@memberjunction/diagram-core`'s
 * `ComputeAlignmentGuides`.
 */
export function ComputeWhiteboardAlignmentGuides(
  movingBounds: WhiteboardBounds,
  items: readonly WhiteboardItem[],
  itemBounds: (item: WhiteboardItem) => WhiteboardBounds,
  excludeIds: ReadonlySet<string>,
  threshold: number = DEFAULT_WHITEBOARD_SNAP_THRESHOLD_PX,
): WhiteboardAlignmentSnapOutput {
  const siblingRects: DiagramRect[] = [];
  for (const item of items) {
    if (excludeIds.has(item.ID) || !IsWhiteboardBoxObstacleKind(item.Kind)) {
      continue;
    }
    const b = itemBounds(item);
    if (b.W <= 0 || b.H <= 0) {
      continue;
    }
    siblingRects.push({ X: b.X, Y: b.Y, Width: b.W, Height: b.H });
  }
  const movingRect: DiagramRect = {
    X: movingBounds.X,
    Y: movingBounds.Y,
    Width: movingBounds.W,
    Height: movingBounds.H,
  };
  const snapped = ComputeAlignmentGuides(movingRect, siblingRects, threshold);
  return {
    Position: { X: snapped.Position.X, Y: snapped.Position.Y },
    Guides: snapped.Guides,
  };
}

/** True when a new connector anchored to `fromItem`/`toItem` should default to orthogonal routing (§5.7). */
export function ShouldDefaultConnectorToOrthogonal(
  fromItem: WhiteboardItem | undefined,
  toItem: WhiteboardItem | undefined,
): boolean {
  return fromItem?.Kind === 'artifact' || toItem?.Kind === 'artifact';
}
