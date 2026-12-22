import { ClusterGeometryEngine } from '@memberjunction/display-core';

/** A 2D projected point belonging to a semantic cluster. */
export interface ClusterPoint2D {
  Id: string;
  X: number;
  Y: number;
  ClusterId: number;
}

/** Computed convex hull, centroid, and outlier metadata for a single cluster. */
export interface ClusterHullSummary {
  ClusterId: number;
  Centroid: { X: number; Y: number };
  /** Ordered counter-clockwise convex hull vertices in projected 2D space. */
  HullVertices: Array<{ X: number; Y: number }>;
  PointCount: number;
  OutlierIds: string[];
}

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `ClusterGeometryEngine`.
 * Eliminates duplicated geometry logic while keeping full backward compatibility.
 */
export class ClusterGeometryUtil {
  /**
   * Computes the 2D convex hull of `points` using Andrew's monotone chain algorithm in O(n log n).
   */
  public static ComputeConvexHull2D(
    points: ReadonlyArray<{ X: number; Y: number }>
  ): Array<{ X: number; Y: number }> {
    return ClusterGeometryEngine.ComputeConvexHull2D(points);
  }

  /**
   * Computes centroids, convex hulls, and 2-sigma outlier IDs for every non-noise cluster (`ClusterId >= 0`).
   */
  public static ComputeClusterHulls(points: readonly ClusterPoint2D[]): ClusterHullSummary[] {
    return ClusterGeometryEngine.ComputeClusterHulls(points);
  }

  /**
   * Returns the `k` nearest neighbor point IDs to `targetId` in 2D projected space.
   */
  public static FindNearestNeighbors(
    points: readonly ClusterPoint2D[],
    targetId: string,
    k: number = 5
  ): Array<{ Id: string; Distance: number }> {
    return ClusterGeometryEngine.FindNearestNeighbors(points, targetId, k);
  }
}
