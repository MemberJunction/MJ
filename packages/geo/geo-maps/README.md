# @memberjunction/geo-maps

Framework-agnostic Leaflet map engine (`L1`) for **point markers**, **heatmaps**, and **choropleth** region rendering. **Zero MemberJunction runtime dependencies**, zero Angular, and zero React dependencies.

## Features

- Point marker mode with built-in zoom-aware spatial clustering (`clusterMarkers`, `clusterPixelRadius`, `clusterMaxZoom`).
- Heatmap density clustering mode (`clusterRadius`).
- Choropleth region mode via an optional `GeoResolver` interface (or inline GeoJSON `boundaryField`).
- Clean DOM mount lifecycle (`render`, `setRenderMode`, `setClusterMarkers`, `invalidateSize`, `destroy`).

## Usage

```typescript
import { createEngine } from '@memberjunction/geo-maps';

const engine = createEngine({
  container: document.getElementById('map') as HTMLDivElement,
  center: { lat: 37.77, lng: -122.41 },
  zoom: 4,
  latitudeField: '__mj_Latitude',
  longitudeField: '__mj_Longitude',
  clusterMarkers: true,
  onMarkerClick: (event) => console.log(event.recordId, event.lat, event.lng),
});

engine.render(records, 'point');
```

## Key Methods (`MapEngine`)

| Method | Description |
| --- | --- |
| `render(records, mode?)` | Renders records in `point`, `heatmap`, or `choropleth` mode. |
| `setRenderMode(mode)` | Switches render mode and re-renders stored records. |
| `setClusterMarkers(enabled)` | Toggles point marker clustering live without resetting zoom/center. |
| `invalidateSize()` | Recomputes tile layout after container resize or visibility changes. |
| `destroy()` | Disposes the underlying Leaflet instance and layers. |
