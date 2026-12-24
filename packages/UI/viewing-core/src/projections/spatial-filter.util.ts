import { SpatialFilterEngine } from '@memberjunction/display-core';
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
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `SpatialFilterEngine`.
 * Preserves backward compatibility for existing consumers without duplicating geometry logic.
 */
export class SpatialFilterUtil {
  /**
   * Returns true if `point` lies inside (inclusive) the geographic `bounds`.
   */
  public static PointInBoundingBox(point: GeoPoint2D, bounds: MapBoundingBoxFilter): boolean {
    return SpatialFilterEngine.PointInBoundingBox(point, bounds);
  }

  /**
   * Returns true if `point` lies inside `polygon` using even-odd ray casting.
   */
  public static PointInPolygon(point: GeoPoint2D, polygon: readonly GeoPoint2D[]): boolean {
    return SpatialFilterEngine.PointInPolygon(point, polygon);
  }

  /**
   * Summarizes geocoded vs unmapped record counts for the Map floating health pill.
   */
  public static ComputeSpatialHealth(
    totalRecords: number,
    mappedCount: number
  ): SpatialHealthSummary {
    return SpatialFilterEngine.ComputeSpatialHealth(totalRecords, mappedCount);
  }
}
