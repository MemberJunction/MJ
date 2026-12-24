/**
 * Pure L0 spatial filter and projection helpers for the Map view type.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { MapBoundingBoxFilter } from '../types/display-config.js';

/** Geographic latitude/longitude coordinate pair. */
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

const EARTH_RADIUS_KM = 6371.0088; // IUGG mean Earth radius in kilometers

/** Pure L0 spatial filtering, distance, bounds, and projection helpers. */
export class SpatialFilterEngine {
  /** Returns true if `point` lies inside (inclusive) the geographic `bounds` (handles antimeridian wrap). */
  public static PointInBoundingBox(point: GeoPoint2D, bounds: MapBoundingBoxFilter): boolean {
    if (point.Lat < bounds.South || point.Lat > bounds.North) return false;
    return bounds.West <= bounds.East
      ? point.Lng >= bounds.West && point.Lng <= bounds.East
      : point.Lng >= bounds.West || point.Lng <= bounds.East;
  }

  /** Returns true if `point` lies inside `polygon` using even-odd ray casting. */
  public static PointInPolygon(point: GeoPoint2D, polygon: readonly GeoPoint2D[]): boolean {
    if (polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const pi = polygon[i]!;
      const pj = polygon[j]!;
      const intersects =
        pi.Lat > point.Lat !== pj.Lat > point.Lat &&
        point.Lng < ((pj.Lng - pi.Lng) * (point.Lat - pi.Lat)) / (pj.Lat - pi.Lat) + pi.Lng;
      if (intersects) inside = !inside;
    }
    return inside;
  }

  /** Computes great-circle Haversine distance in kilometers between two coordinates. */
  public static HaversineDistanceKm(a: GeoPoint2D, b: GeoPoint2D): number {
    const toRad = (deg: number): number => (deg * Math.PI) / 180;
    const dLat = toRad(b.Lat - a.Lat);
    const dLng = toRad(b.Lng - a.Lng);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.Lat)) * Math.cos(toRad(b.Lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** Computes the tight bounding box enclosing `points`, or `null` when empty. */
  public static ComputeBoundingBox(points: readonly GeoPoint2D[]): MapBoundingBoxFilter | null {
    if (points.length === 0) return null;
    let north = -Infinity; let south = Infinity; let east = -Infinity; let west = Infinity;
    for (const p of points) {
      if (p.Lat > north) north = p.Lat;
      if (p.Lat < south) south = p.Lat;
      if (p.Lng > east) east = p.Lng;
      if (p.Lng < west) west = p.Lng;
    }
    return { North: north, South: south, East: east, West: west };
  }

  /** Summarizes geocoded vs unmapped record counts. */
  public static ComputeSpatialHealth(totalRecords: number, mappedCount: number): SpatialHealthSummary {
    const safeTotal = Math.max(0, totalRecords);
    const safeMapped = Math.max(0, Math.min(safeTotal, mappedCount));
    return {
      TotalRecords: safeTotal,
      MappedCount: safeMapped,
      UnmappedCount: safeTotal - safeMapped,
      MappedPercent: safeTotal > 0 ? Math.round((safeMapped / safeTotal) * 100) : 100,
    };
  }
}
