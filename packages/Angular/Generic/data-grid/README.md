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
