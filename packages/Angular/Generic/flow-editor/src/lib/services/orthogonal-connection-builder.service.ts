import { Injectable } from '@angular/core';
import {
  EFConnectableSide,
  type IFConnectionBuilder,
  type IFConnectionBuilderRequest,
  type IFConnectionBuilderResponse,
} from '@foblex/flow';
import {
  ComputeOrthogonalRoute,
  DEFAULT_ORTHOGONAL_OFFSET,
  DEFAULT_ORTHOGONAL_RADIUS,
  DiagramRouteCache,
  type DiagramObstacleRect,
  type DiagramSide,
} from '@memberjunction/diagram-core';
import type { FlowObstacleRect } from './orthogonal-router.util';

/** Custom Foblex `fType` key for obstacle-avoiding Visio-style orthogonal connections. */
export const FLOW_ORTHOGONAL_CONNECTION_TYPE = 'orthogonal-avoid';

/**
 * Component-scoped obstacle & route-cache registry tracking live node bounding
 * rectangles for a single `<mj-flow-editor>` canvas instance so Foblex connectors
 * and label placement share one authoritative `@memberjunction/diagram-core` cache.
 */
@Injectable()
export class FlowObstacleRegistryService {
  private readonly cache = new DiagramRouteCache();

  public SetObstacles(rects: readonly FlowObstacleRect[]): void {
    this.cache.SetObstacles(rects as readonly DiagramObstacleRect[]);
  }

  public GetObstacles(): readonly FlowObstacleRect[] {
    return this.cache.GetObstacles();
  }

  public GetRouteCache(): DiagramRouteCache {
    return this.cache;
  }
}

function mapFoblexSide(side: EFConnectableSide): DiagramSide {
  switch (side) {
    case EFConnectableSide.LEFT: return 'left';
    case EFConnectableSide.RIGHT: return 'right';
    case EFConnectableSide.TOP: return 'top';
    case EFConnectableSide.BOTTOM: return 'bottom';
    default: return 'auto';
  }
}

/**
 * Computes obstacle-avoiding orthogonal connector geometry for a Foblex connection
 * request by delegating straight to `@memberjunction/diagram-core`.
 */
export class ObstacleAvoidingOrthogonalConnectionBuilder {
  constructor(private readonly registry: FlowObstacleRegistryService) {}

  public Handle(request: IFConnectionBuilderRequest): IFConnectionBuilderResponse {
    const routed = ComputeOrthogonalRoute({
      Source: { X: request.source.x, Y: request.source.y },
      SourceSide: mapFoblexSide(request.sourceSide),
      Target: { X: request.target.x, Y: request.target.y },
      TargetSide: mapFoblexSide(request.targetSide),
      Obstacles: this.registry.GetObstacles(),
      Radius: request.radius || DEFAULT_ORTHOGONAL_RADIUS,
      Offset: request.offset || DEFAULT_ORTHOGONAL_OFFSET,
    });

    return {
      path: routed.PathD,
      secondPoint: { x: routed.SecondPoint.X, y: routed.SecondPoint.Y },
      penultimatePoint: { x: routed.PenultimatePoint.X, y: routed.PenultimatePoint.Y },
      points: routed.Points.map((pt) => ({ x: pt.X, y: pt.Y })),
      candidates: routed.Candidates.map((pt) => ({ x: pt.X, y: pt.Y })),
    };
  }
}

/** Creates a Foblex `IFConnectionBuilder` adapter backed by {@link ObstacleAvoidingOrthogonalConnectionBuilder}. */
export function CreateObstacleAvoidingOrthogonalBuilder(registry: FlowObstacleRegistryService): IFConnectionBuilder {
  const builder = new ObstacleAvoidingOrthogonalConnectionBuilder(registry);
  return {
    handle: (request: IFConnectionBuilderRequest): IFConnectionBuilderResponse => builder.Handle(request),
  };
}
