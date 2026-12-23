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

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `list` · **Item Role:** `listitem`
- **Tabular Alternative:** Ships with an `aria-describedby` summary (overridable via `Summary`) and a visible **"View as table"** toggle (suppressed when `HideTableToggle` is true inside `<mj-data-viewer>` with Grid enabled).

| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown / ArrowLeft / ArrowRight` | Pan map viewport when viewport is focused; step markers in roving marker mode |
| `+ / -` | Zoom in or zoom out when map viewport is focused |
| `Enter / M (on viewport)` | Enter roving marker mode in bound-row order; press Enter on a marker to open its popup |
| `Escape` | Close open marker popup (returning focus to marker) or exit roving marker mode to viewport |
| `Select by list / View as table` | Accessible feature selection alternative to lasso and full tabular view |
| `Zoom In / Zoom Out / Recenter buttons` | Dedicated toolbar viewport controls |

<!-- WIDGET_KEYBOARD_MAP:END -->

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown / ArrowLeft / ArrowRight` | Pan map viewport when viewport is focused; step markers in roving marker mode |
| `+ / -` | Zoom in or zoom out when map viewport is focused |
| `Enter / M (on viewport)` | Enter roving marker mode in bound-row order; press Enter on a marker to open its popup |
| `Escape` | Close open marker popup (returning focus to marker) or exit roving marker mode to viewport |
| `Select by list / View as table` | Accessible feature selection alternative to lasso and full tabular view |
| `Zoom In / Zoom Out / Recenter buttons` | Dedicated toolbar viewport controls |
<!-- MJ_KEYBOARD_MAP_END -->
