import type { MapBoundingBoxFilter } from '../types/view-config-schemas.js';

/** A geographic latitude/longitude point. */
export interface GeoPoint2D {
  Lat: number;
  Lng: number;
}

/** Geocoding health breakdown displayed on Map views. */
export interface SpatialHealthSummary {
  TotalRecords: number;
  MappedCount: number;
  UnmappedCount: number;
  MappedPercent: number;
}

/**
 * Pure L0 spatial filtering utilities for Map bounding-box selection, freehand polygon lasso
 * selection (ray-casting), and geocoded-vs-unmapped health metrics.
 */
export class SpatialFilterUtil {
  /**
   * Returns true if `point` lies inside (inclusive) the geographic `bounds`.
   */
  public static PointInBoundingBox(point: GeoPoint2D, bounds: MapBoundingBoxFilter): boolean {
    const latOk = point.Lat >= bounds.South && point.Lat <= bounds.North;
    if (!latOk) return false;
    if (bounds.West <= bounds.East) {
      return point.Lng >= bounds.West && point.Lng <= bounds.East;
    }
    // Handles antimeridian wrap-around
    return point.Lng >= bounds.West || point.Lng <= bounds.East;
  }

  /**
   * Returns true if `point` lies inside `polygon` using even-odd ray casting.
   */
  public static PointInPolygon(point: GeoPoint2D, polygon: readonly GeoPoint2D[]): boolean {
    if (polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const yi = polygon[i].Lat;
      const xi = polygon[i].Lng;
      const yj = polygon[j].Lat;
      const xj = polygon[j].Lng;
      const intersects =
        yi > point.Lat !== yj > point.Lat &&
        point.Lng < ((xj - xi) * (point.Lat - yi)) / (yj - yi) + xi;
      if (intersects) inside = !inside;
    }
    return inside;
  }

  /**
   * Summarizes geocoded vs unmapped record counts for the Map floating health pill.
   */
  public static ComputeSpatialHealth(
    totalRecords: number,
    mappedCount: number
  ): SpatialHealthSummary {
    const safeTotal = Math.max(0, totalRecords);
    const safeMapped = Math.max(0, Math.min(safeTotal, mappedCount));
    const unmapped = safeTotal - safeMapped;
    const pct = safeTotal > 0 ? Math.round((safeMapped / safeTotal) * 100) : 100;
    return {
      TotalRecords: safeTotal,
      MappedCount: safeMapped,
      UnmappedCount: unmapped,
      MappedPercent: pct,
    };
  }
}
