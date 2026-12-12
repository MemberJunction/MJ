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

/** Standard deviation multiplier beyond which a point is flagged as a cluster outlier. */
const OUTLIER_STD_DEV_MULTIPLIER = 2.0; // Statistical convention: 2-sigma distance from cluster centroid
/** Minimum points needed inside a cluster to compute meaningful outlier statistics. */
const MIN_POINTS_FOR_OUTLIER_DETECTION = 4; // Statistical guard: avoids false outliers on tiny clusters

/**
 * Pure L0 computational geometry utilities for the Cluster view type:
 * Andrew's monotone chain 2D convex hull, cluster centroids, 2-sigma outlier detection,
 * and k-nearest neighbor similarity lookup.
 */
export class ClusterGeometryUtil {
  /**
   * Computes the 2D convex hull of `points` using Andrew's monotone chain algorithm in O(n log n).
   */
  public static ComputeConvexHull2D(
    points: ReadonlyArray<{ X: number; Y: number }>
  ): Array<{ X: number; Y: number }> {
    if (points.length <= 2) {
      return points.map((p) => ({ X: p.X, Y: p.Y }));
    }

    const sorted = [...points].sort((a, b) => (a.X !== b.X ? a.X - b.X : a.Y - b.Y));
    const cross = (
      o: { X: number; Y: number },
      a: { X: number; Y: number },
      b: { X: number; Y: number }
    ): number => (a.X - o.X) * (b.Y - o.Y) - (a.Y - o.Y) * (b.X - o.X);

    const lower: Array<{ X: number; Y: number }> = [];
    for (const p of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
        lower.pop();
      }
      lower.push({ X: p.X, Y: p.Y });
    }

    const upper: Array<{ X: number; Y: number }> = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
      const p = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
        upper.pop();
      }
      upper.push({ X: p.X, Y: p.Y });
    }

    lower.pop();
    upper.pop();
    return [...lower, ...upper];
  }

  /**
   * Computes centroids, convex hulls, and 2-sigma outlier IDs for every non-noise cluster (`ClusterId >= 0`).
   */
  public static ComputeClusterHulls(points: readonly ClusterPoint2D[]): ClusterHullSummary[] {
    const grouped = new Map<number, ClusterPoint2D[]>();
    for (const pt of points) {
      if (pt.ClusterId < 0) continue;
      let list = grouped.get(pt.ClusterId);
      if (!list) {
        list = [];
        grouped.set(pt.ClusterId, list);
      }
      list.push(pt);
    }

    const summaries: ClusterHullSummary[] = [];
    for (const [clusterId, pts] of grouped.entries()) {
      const cx = pts.reduce((acc, p) => acc + p.X, 0) / pts.length;
      const cy = pts.reduce((acc, p) => acc + p.Y, 0) / pts.length;

      const distances = pts.map((p) => ({
        Id: p.Id,
        Dist: Math.hypot(p.X - cx, p.Y - cy),
      }));
      const outlierIds: string[] = [];
      if (pts.length >= MIN_POINTS_FOR_OUTLIER_DETECTION) {
        const meanDist = distances.reduce((acc, d) => acc + d.Dist, 0) / distances.length;
        const variance =
          distances.reduce((acc, d) => acc + (d.Dist - meanDist) ** 2, 0) / distances.length;
        const stdDev = Math.sqrt(variance);
        const threshold = meanDist + OUTLIER_STD_DEV_MULTIPLIER * stdDev;
        if (stdDev > 0) {
          for (const d of distances) {
            if (d.Dist > threshold) outlierIds.push(d.Id);
          }
        }
      }

      summaries.push({
        ClusterId: clusterId,
        Centroid: { X: cx, Y: cy },
        HullVertices: this.ComputeConvexHull2D(pts),
        PointCount: pts.length,
        OutlierIds: outlierIds,
      });
    }

    return summaries.sort((a, b) => a.ClusterId - b.ClusterId);
  }

  /**
   * Returns the `k` nearest neighbor point IDs to `targetId` in 2D projected space.
   */
  public static FindNearestNeighbors(
    points: readonly ClusterPoint2D[],
    targetId: string,
    k: number = 5
  ): Array<{ Id: string; Distance: number }> {
    const target = points.find((p) => p.Id === targetId);
    if (!target || k <= 0) return [];
    return points
      .filter((p) => p.Id !== targetId)
      .map((p) => ({ Id: p.Id, Distance: Math.hypot(p.X - target.X, p.Y - target.Y) }))
      .sort((a, b) => a.Distance - b.Distance)
      .slice(0, k);
  }
}
