# @memberjunction/ng-pivot

Pure `L1A` standalone Angular pivot table wrapping `@memberjunction/display-core`'s `PivotAggregatorEngine`. Zero `@memberjunction/core` and zero `@angular/router` dependencies.

## Features

- Multi-level row/column grouping with collapsible row hierarchies, subtotals, and grand totals (`ShowSubtotals`, `ShowGrandTotals`).
- Built-in date bucketing (`DateBuckets`), sorting (`SortDirection`), and `CellVisualization` modes (heatmap and inline data bars).
- Respects `DeniedFields` projection without requiring MJ runtime.
- CSV and matrix export (`ExportCsv`, `ExportMatrix`) and `ng-template` slots (`CellTemplate`, `ToolbarTemplate`, `EmptyStateTemplate`).

## Usage

```html
<mj-pivot
  [Records]="records"
  [Schema]="schema"
  [RowFields]="['Region', 'Category']"
  [ColumnFields]="['Quarter']"
  [Values]="[{ Field: 'Revenue', Aggregation: 'sum' }]"
  [CellVisualization]="'heatmap'"
  (BeforeCellDrillDown)="onBeforeDrillDown($event)"
  (AfterCellDrillDown)="onAfterDrillDown($event)">
</mj-pivot>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeToggleGroup` / `AfterToggleGroup`, `BeforeSortChange` / `AfterSortChange`, `BeforeCellDrillDown` / `AfterCellDrillDown`, `BeforeVisualizationChange` / `AfterVisualizationChange`.

## Imperative API (`@ViewChild(MJPivotComponent)`)

`Refresh()`, `ToggleGroup()`, `ExpandAll()`, `CollapseAll()`, `SetSortDirection()`, `ToggleSort()`, `SetCellVisualization()`, `ExportMatrix()`, `ExportCsv()`, `GetState()`, `ApplyState()`.
