import { Injectable } from '@angular/core';
import {
  EFConnectableSide,
  type IFConnectionBuilder,
  type IFConnectionBuilderRequest,
  type IFConnectionBuilderResponse,
} from '@foblex/flow';
import {
  ComputeObstacleAvoidingOrthogonalRoute,
  type FlowObstacleRect,
  type OrthogonalSide,
} from './orthogonal-router.util';

/** Custom Foblex `fType` key for obstacle-avoiding Visio-style orthogonal connections. */
export const FLOW_ORTHOGONAL_CONNECTION_TYPE = 'orthogonal-avoid';

/**
 * Component-scoped registry tracking live node bounding rectangles for a single
 * `<mj-flow-editor>` canvas instance so the orthogonal connection builder routes
 * around sibling nodes cleanly without cross-canvas bleed.
 */
@Injectable()
export class FlowObstacleRegistryService {
  private obstacles: FlowObstacleRect[] = [];

  public SetObstacles(rects: readonly FlowObstacleRect[]): void {
    this.obstacles = [...rects];
  }

  public GetObstacles(): readonly FlowObstacleRect[] {
    return this.obstacles;
  }
}

function mapFoblexSide(side: EFConnectableSide): OrthogonalSide {
  switch (side) {
    case EFConnectableSide.LEFT: return 'left';
    case EFConnectableSide.RIGHT: return 'right';
    case EFConnectableSide.TOP: return 'top';
    case EFConnectableSide.BOTTOM: return 'bottom';
    default: return 'auto';
  }
}

/**
 * Computes obstacle-avoiding orthogonal connector geometry for a Foblex connection request.
 */
export class ObstacleAvoidingOrthogonalConnectionBuilder {
  constructor(private readonly registry: FlowObstacleRegistryService) {}

  public Handle(request: IFConnectionBuilderRequest): IFConnectionBuilderResponse {
    const routed = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: request.source.x, Y: request.source.y },
      SourceSide: mapFoblexSide(request.sourceSide),
      Target: { X: request.target.x, Y: request.target.y },
      TargetSide: mapFoblexSide(request.targetSide),
      Obstacles: this.registry.GetObstacles(),
      Radius: request.radius || 10,
      Offset: request.offset || 22,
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
