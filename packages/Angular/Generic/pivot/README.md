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
  [Values]="[{ Field: 'Revenue', Op: 'sum' }]"
  [CellVisualization]="'heatmap'"
  (BeforeCellDrillDown)="onBeforeDrillDown($event)"
  (AfterCellDrillDown)="onAfterDrillDown($event)">
</mj-pivot>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeToggleGroup` / `AfterToggleGroup`, `BeforeSortChange` / `AfterSortChange`, `BeforeCellDrillDown` / `AfterCellDrillDown`, `BeforeVisualizationChange` / `AfterVisualizationChange`.

## Imperative API (`@ViewChild(MJPivotComponent)`)

`Refresh()`, `ToggleGroup()`, `ExpandAll()`, `CollapseAll()`, `SetSortDirection()`, `ToggleSort()`, `SetCellVisualization()`, `ExportMatrix()`, `ExportCsv()`, `GetState()`, `ApplyState()`.

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `treegrid` · **Item Role:** `gridcell`

| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown / ArrowLeft / ArrowRight` | Move focus cell-by-cell across rows and columns |
| `Home / End` | Jump to first or last cell in the current row |
| `Enter / Space` | Expand/collapse grouped row headers or drill into aggregate cell |
| `Reorder fields button` | Open accessible field configuration dialog to move fields between Rows, Columns, and Values |
| `Escape` | Close field reorder dialog and restore focus |

<!-- WIDGET_KEYBOARD_MAP:END -->

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown / ArrowLeft / ArrowRight` | Move focus cell-by-cell across rows and columns |
| `Home / End` | Jump to first or last cell in the current row |
| `Enter / Space` | Expand/collapse grouped row headers or drill into aggregate cell |
| `Reorder fields button` | Open accessible field configuration dialog to move fields between Rows, Columns, and Values |
| `Escape` | Close field reorder dialog and restore focus |
<!-- MJ_KEYBOARD_MAP_END -->
