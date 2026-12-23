# @memberjunction/ng-map

Pure `L1A` standalone Angular map widget wrapping `@memberjunction/geo-maps` and `@memberjunction/display-core`. Zero `@memberjunction/core` and zero `@angular/router` dependencies.

## Features

- Point markers (with zoom-aware clustering), heatmap, and choropleth region rendering (`RenderMode`, `ClusterMarkers`).
- Pluggable `GeoResolver` interface (or inline GeoJSON `BoundaryField`) with zero hard dependency on `GeoDataEngine`.
- Accessible screen-reader data table alternative (`ShowDataTableAlternative`, `ToggleAccessibleTable()`) and keyboard navigation.
- `ng-template` slots: `LoadingTemplate`, `EmptyTemplate`, `ToolbarActionsTemplate`.

## Usage

```html
<mj-map
  [Records]="locations"
  [LatitudeField]="'Latitude'"
  [LongitudeField]="'Longitude'"
  [RenderMode]="'point'"
  [ClusterMarkers]="true"
  [ShowDataTableAlternative]="true"
  (BeforeMarkerSelect)="onBeforeSelect($event)"
  (AfterMarkerSelect)="onAfterSelect($event)">
</mj-map>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeMarkerSelect` / `AfterMarkerSelect`, `BeforeRegionSelect` / `AfterRegionSelect`, `BeforeRenderModeChange` / `AfterRenderModeChange`, plus `ViewportChange`.

## Imperative API (`@ViewChild(MapComponent)`)

`Refresh()`, `Reinitialize()`, `SetRenderMode()`, `SelectMarker()`, `ClearSelection()`, `ZoomIn()`, `ZoomOut()`, `ResetViewport()`, `FitToView()`, `ToggleAccessibleTable()`, `ContainerPointToLatLng()`, `PixelRectToGeoBounds()`, `GetState()`, `ApplyState()`.
