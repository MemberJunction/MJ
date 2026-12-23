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
