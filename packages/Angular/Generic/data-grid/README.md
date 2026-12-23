# @memberjunction/ng-data-grid

Pure `L1A` standalone Angular data grid built on **MIT `ag-grid-community`** (**zero AG Grid Enterprise**, zero `@memberjunction/core`, zero `@angular/router`).

## Features

- MIT `ag-grid-community` virtualized rows and columns with full-width **master-detail row-expansion slot** (`isFullWidthRow` + `fullWidthCellRenderer` + dynamic `getRowHeight`).
- Strict PascalCase API aligned to `@memberjunction/display-core` (`IDatasetSchema`) and canonical `MJCancellableEventArgs`.
- Configurable `Density`, `RowHeight`, `HeaderHeight`, `SelectionMode`, `ConditionalFormatRules`, `ColumnSummaries`, inline cell editing, and search bar.
- `ng-template` slots: `DetailRowTemplate`, `CellTemplate`, `ToolbarTemplate`, `EmptyStateTemplate`.
- Full keyboard navigation, live-region announcements, and semantic `--mj-display-*` tokens.

## Usage

```html
<mj-data-grid
  [Rows]="rows"
  [Columns]="columns"
  [RowExpandable]="true"
  [DetailRowTemplate]="detailTpl"
  (BeforeRowExpand)="onBeforeExpand($event)"
  (AfterRowExpand)="onAfterExpand($event)"
  (BeforeCellEdit)="onBeforeEdit($event)">
</mj-data-grid>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeRowExpand`, `BeforeRowCollapse`, `BeforeRowSelect`, `BeforeRowClick`, `BeforeRowDoubleClick`, `BeforeCellEdit`, `BeforeSortChange`, `BeforeColumnResize`, `BeforeColumnMove` — each paired with a corresponding `After*` event.

## Imperative API (`@ViewChild(MJDataGridComponent)`)

- `ExpandRow`, `CollapseRow`, `ToggleRow`, `ExpandAll`, `CollapseAll`, `IsRowExpanded`
- `SelectRows`, `ClearSelection`, `ScrollToRow`, `Refresh`, `ResetColumns`, `ExportTsv`
- `GetState`, `ApplyState`

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `grid` · **Item Role:** `row`

| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown / ArrowLeft / ArrowRight` | Move focus between grid cells and headers |
| `Home / End` | Jump to first or last cell in the current row (Ctrl+Home/End for grid edges) |
| `PageUp / PageDown` | Scroll grid by one page of rows |
| `Enter / F2` | Activate row or begin inline cell editing when editable |
| `Space` | Toggle row selection checkbox or expand/collapse detail panel |
| `Escape` | Cancel active cell edit or close column menu and restore focus |
| `Column menu button` | Move column left/right or adjust column width via stepper |

<!-- WIDGET_KEYBOARD_MAP:END -->

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown / ArrowLeft / ArrowRight` | Move focus between grid cells and headers |
| `Home / End` | Jump to first or last cell in the current row (Ctrl+Home/End for grid edges) |
| `PageUp / PageDown` | Scroll grid by one page of rows |
| `Enter / F2` | Activate row or begin inline cell editing when editable |
| `Space` | Toggle row selection checkbox or expand/collapse detail panel |
| `Escape` | Cancel active cell edit or close column menu and restore focus |
| `M / Shift+F10 / Column menu` | Open column order and width dialog (Move left/right, width stepper) |
<!-- MJ_KEYBOARD_MAP_END -->
