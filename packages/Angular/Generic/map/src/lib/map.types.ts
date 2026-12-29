/**
 * @fileoverview Pure L1A types for `@memberjunction/ng-map`.
 * Zero MemberJunction runtime dependencies.
 */

/** Rendering modes supported by the standalone map widget. */
export type StandaloneMapRenderMode = 'point' | 'boundary' | 'choropleth' | 'heatmap';

/** Choropleth grouping level. */
export type StandaloneChoroplethGroupBy = 'country' | 'state_province';

/** Persisted/controlled viewport and layer state for the standalone map widget. */
export interface StandaloneMapState {
  ZoomLevel?: number;
  CenterLat?: number;
  CenterLng?: number;
  ClusterMarkers?: boolean;
  ChoroplethGroupBy?: StandaloneChoroplethGroupBy;
  ChoroplethMetric?: 'count' | 'sum' | 'average';
}

/** Geographic coordinate point returned from viewport pixel projection. */
export interface StandaloneMapGeoPoint {
  Lat: number;
  Lng: number;
}

/** Container-relative pixel rectangle used for spatial area/lasso projection. */
export interface StandaloneMapPixelRect {
  MinX: number;
  MinY: number;
  MaxX: number;
  MaxY: number;
}

/** Geographic bounding box returned from viewport pixel projection. */
export interface StandaloneMapGeoBounds {
  North: number;
  South: number;
  East: number;
  West: number;
}

/** Normalized row exposed to the screen-reader accessible data table alternative. */
export interface AccessibleMapRow {
  RecordID: string;
  Name: string;
  Latitude: number | null;
  Longitude: number | null;
  Record: Record<string, unknown>;
}

/** Context passed to the `EmptyTemplate` / `LoadingTemplate` / `ToolbarActionsTemplate` slots. */
export interface MapToolbarSlotContext {
  RenderMode: StandaloneMapRenderMode;
  MarkerCount: number;
  ZoomLevel: number;
}
