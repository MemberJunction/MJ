# @memberjunction/ng-cluster-scatter

Pure `L1A` standalone Angular cluster scatter plot widget powered by `@memberjunction/display-core`. Zero `@memberjunction/core` and zero `@angular/router` dependencies.

## Features

- Interactive pan/zoom scatter canvas with convex hulls (`ShowConvexHulls`), outlier callouts (`ShowOutlierCallouts`), semantic cluster labels (`ShowSemanticLabels`), and k-NN neighbor highlighting (`NeighborHighlightCount`).
- Inline cluster label editing (`LabelEdited`) and accessible data-table alternative (`ShowDataTableAlternative`, `ToggleAccessibleTable()`).
- SVG export (`ExportSVG()`) and customizable `ng-template` slots (`TooltipTemplate`, `DetailCardTemplate`, `EmptyTemplate`, `LoadingTemplate`).
- Semantic `--mj-display-*` tokens and WCAG 2.1 AA keyboard navigation.

## Usage

```html
<mj-cluster-scatter-canvas
  [Points]="points"
  [Clusters]="clusters"
  [ShowConvexHulls]="true"
  [ShowLegend]="true"
  [ShowDataTableAlternative]="true"
  (BeforePointClick)="onBeforePoint($event)"
  (ClusterSelected)="onClusterSelected($event)">
</mj-cluster-scatter-canvas>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforePointClick` / `AfterPointClick`, `BeforePointHover` / `AfterPointHover`, `BeforeZoom`.

## Imperative API (`@ViewChild(ClusterScatterCanvasComponent)`)

`Refresh()`, `ZoomIn()`, `ZoomOut()`, `FitToView()`, `ResetViewport()`, `ResetRotation()`, `ZoomToCluster()`, `SelectItems()`, `ClearSelection()`, `HighlightCluster()`, `GetVisiblePoints()`, `GetViewportTransform()`, `SetViewportTransform()`, `ExportSVG()`, `ToggleAccessibleTable()`, `GetState()`, `ApplyState()`.

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `figure` · **Collection Role:** `group` · **Item Role:** `button`
- **Tabular Alternative:** Ships with an `aria-describedby` summary (overridable via `Summary`) and a visible **"View as table"** toggle (suppressed when `HideTableToggle` is true inside `<mj-data-viewer>` with Grid enabled).

| Key / Control | Action |
| --- | --- |
| `ArrowLeft / ArrowRight` | Step across points within the active cluster |
| `ArrowUp / ArrowDown / PageUp / PageDown` | Jump to the previous or next cluster group |
| `Home / End` | Jump to first or last point in the active cluster |
| `Enter / Space` | Select the focused data point |
| `Select cluster buttons` | Accessible alternative to pointer lasso selection |
| `View as table button` | Toggle plain semantic HTML table of points and cluster assignments |
| `Escape` | Dismiss active point tooltip without moving focus |

<!-- WIDGET_KEYBOARD_MAP:END -->

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowLeft / ArrowRight` | Step across points within the active cluster |
| `ArrowUp / ArrowDown / PageUp / PageDown` | Jump to the previous or next cluster group |
| `Home / End` | Jump to first or last point in the active cluster |
| `Enter / Space` | Select the focused data point |
| `Select cluster buttons` | Accessible alternative to pointer lasso selection |
| `View as table button` | Toggle plain semantic HTML table of points and cluster assignments |
| `Escape` | Dismiss active point tooltip without moving focus |
<!-- MJ_KEYBOARD_MAP_END -->
