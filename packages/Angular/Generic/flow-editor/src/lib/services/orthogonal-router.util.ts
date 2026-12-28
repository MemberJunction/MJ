/**
 * Thin compatibility adapter delegating all obstacle-avoiding orthogonal
 * routing, rounded SVG path generation, and intersection geometry to the
 * framework-agnostic L0 engine in `@memberjunction/diagram-core`.
 */
import {
  BuildRoundedOrthogonalPath,
  ComputeOrthogonalRoute,
  SegmentIntersectsRect,
  type DiagramInflatedBox,
  type DiagramPoint,
  type DiagramSide,
} from '@memberjunction/diagram-core';

export interface OrthogonalPoint {
  X: number;
  Y: number;
}

export interface FlowObstacleRect {
  ID: string;
  X: number;
  Y: number;
  Width: number;
  Height: number;
}

export type OrthogonalSide = DiagramSide;

export interface OrthogonalRouteRequest {
  Source: OrthogonalPoint;
  SourceSide: OrthogonalSide;
  Target: OrthogonalPoint;
  TargetSide: OrthogonalSide;
  Obstacles: readonly FlowObstacleRect[];
  Radius?: number;
  Offset?: number;
  Clearance?: number;
  /** Optional estimated pixel width of the edge label pill so anchor placement avoids card overlap. */
  LabelWidth?: number;
}

export interface OrthogonalRouteResult {
  PathD: string;
  Points: OrthogonalPoint[];
  SecondPoint: OrthogonalPoint;
  PenultimatePoint: OrthogonalPoint;
  Candidates: OrthogonalPoint[];
  LabelPosition: number;
  LabelPoint: OrthogonalPoint;
}

/**
 * Returns true if the axis-aligned segment `(a, b)` enters the strict interior of `box`.
 * Delegates directly to `@memberjunction/diagram-core`.
 */
export function SegmentIntersectsBox(a: OrthogonalPoint, b: OrthogonalPoint, box: DiagramInflatedBox): boolean {
  return SegmentIntersectsRect(a, b, box);
}

/**
 * Emits a crisp SVG path string with quadratic Bézier rounded elbows at each 90-degree bend.
 * Delegates directly to `@memberjunction/diagram-core`.
 */
export function BuildRoundedOrthogonalSvgPath(points: readonly OrthogonalPoint[], radius: number): string {
  return BuildRoundedOrthogonalPath(points as readonly DiagramPoint[], radius);
}

/**
 * Computes a Visio-style obstacle-avoiding orthogonal route with rounded corners
 * and clear label placement by delegating to `@memberjunction/diagram-core`.
 */
export function ComputeObstacleAvoidingOrthogonalRoute(request: OrthogonalRouteRequest): OrthogonalRouteResult {
  const routed = ComputeOrthogonalRoute({
    Source: request.Source,
    SourceSide: request.SourceSide,
    Target: request.Target,
    TargetSide: request.TargetSide,
    Obstacles: request.Obstacles,
    Radius: request.Radius,
    Offset: request.Offset,
    Clearance: request.Clearance,
    LabelWidth: request.LabelWidth,
  });

  return {
    PathD: routed.PathD,
    Points: routed.Points,
    SecondPoint: routed.SecondPoint,
    PenultimatePoint: routed.PenultimatePoint,
    Candidates: routed.Candidates,
    LabelPosition: routed.LabelPosition,
    LabelPoint: routed.LabelPoint,
  };
}
