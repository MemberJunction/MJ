import {
  MJCancellableEventArgs,
  MJEventArgs,
  type DisplayFieldValue,
  type DisplayRecord,
  type SortState,
} from '@memberjunction/display-core';

/** Base row event carrying row data, key, and zero-based master row index. */
export class DataGridRowEventArgs extends MJEventArgs<unknown> {
  public readonly Row: DisplayRecord;
  public readonly RowKey: string;
  public readonly RowIndex: number;

  constructor(source: unknown, row: DisplayRecord, rowKey: string, rowIndex: number) {
    super(source);
    this.Row = row;
    this.RowKey = rowKey;
    this.RowIndex = rowIndex;
  }
}

/** Cancelable base row event using canonical L0 {@link MJCancellableEventArgs}. */
export class DataGridCancelableRowEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly Row: DisplayRecord;
  public readonly RowKey: string;
  public readonly RowIndex: number;

  constructor(source: unknown, row: DisplayRecord, rowKey: string, rowIndex: number) {
    super(source);
    this.Row = row;
    this.RowKey = rowKey;
    this.RowIndex = rowIndex;
  }
}

/** Fired synchronously before a master row expands. Set `args.Cancel = true` to abort expansion. */
export class BeforeDataGridRowExpandEventArgs extends DataGridCancelableRowEventArgs {}

/** Fired after a master row expands and its full-width detail sentinel row is mounted. */
export class AfterDataGridRowExpandEventArgs extends DataGridRowEventArgs {}

/** Fired synchronously before a master row collapses. Set `args.Cancel = true` to keep it open. */
export class BeforeDataGridRowCollapseEventArgs extends DataGridCancelableRowEventArgs {}

/** Fired after a master row collapses and its full-width detail sentinel row is removed. */
export class AfterDataGridRowCollapseEventArgs extends DataGridRowEventArgs {}

/** Fired synchronously before row selection changes for a row. */
export class BeforeDataGridRowSelectEventArgs extends DataGridCancelableRowEventArgs {
  public readonly IsAdditive: boolean;

  constructor(
    source: unknown,
    row: DisplayRecord,
    rowKey: string,
    rowIndex: number,
    isAdditive: boolean,
  ) {
    super(source, row, rowKey, rowIndex);
    this.IsAdditive = isAdditive;
  }
}

/** Fired after a row selection change commits. */
export class AfterDataGridRowSelectEventArgs extends DataGridRowEventArgs {
  public readonly SelectedRowKeys: readonly string[];

  constructor(
    source: unknown,
    row: DisplayRecord,
    rowKey: string,
    rowIndex: number,
    selectedRowKeys: readonly string[],
  ) {
    super(source, row, rowKey, rowIndex);
    this.SelectedRowKeys = [...selectedRowKeys];
  }
}

/** Fired synchronously before row click handling runs. */
export class BeforeDataGridRowClickEventArgs extends DataGridCancelableRowEventArgs {
  public readonly Field?: string;

  constructor(
    source: unknown,
    row: DisplayRecord,
    rowKey: string,
    rowIndex: number,
    field?: string,
  ) {
    super(source, row, rowKey, rowIndex);
    this.Field = field;
  }
}

/** Fired after a row click. */
export class AfterDataGridRowClickEventArgs extends DataGridRowEventArgs {
  public readonly Field?: string;

  constructor(
    source: unknown,
    row: DisplayRecord,
    rowKey: string,
    rowIndex: number,
    field?: string,
  ) {
    super(source, row, rowKey, rowIndex);
    this.Field = field;
  }
}

/** Fired synchronously before row double-click handling runs. */
export class BeforeDataGridRowDoubleClickEventArgs extends DataGridCancelableRowEventArgs {}

/** Fired after a row double-click. */
export class AfterDataGridRowDoubleClickEventArgs extends DataGridRowEventArgs {}

/** Fired synchronously before an inline cell edit commits. Set `args.Cancel = true` to revert. */
export class BeforeDataGridCellEditEventArgs extends DataGridCancelableRowEventArgs {
  public readonly Field: string;
  public readonly OldValue: DisplayFieldValue;
  public readonly NewValue: DisplayFieldValue;
  public ModifiedValue?: DisplayFieldValue;

  constructor(
    source: unknown,
    row: DisplayRecord,
    rowKey: string,
    rowIndex: number,
    field: string,
    oldValue: DisplayFieldValue,
    newValue: DisplayFieldValue,
  ) {
    super(source, row, rowKey, rowIndex);
    this.Field = field;
    this.OldValue = oldValue;
    this.NewValue = newValue;
  }
}

/** Fired after an inline cell edit commits. */
export class AfterDataGridCellEditEventArgs extends DataGridRowEventArgs {
  public readonly Field: string;
  public readonly OldValue: DisplayFieldValue;
  public readonly NewValue: DisplayFieldValue;

  constructor(
    source: unknown,
    row: DisplayRecord,
    rowKey: string,
    rowIndex: number,
    field: string,
    oldValue: DisplayFieldValue,
    newValue: DisplayFieldValue,
  ) {
    super(source, row, rowKey, rowIndex);
    this.Field = field;
    this.OldValue = oldValue;
    this.NewValue = newValue;
  }
}

/** Fired synchronously before a sort state change applies. */
export class BeforeDataGridSortChangeEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly NextSortState: readonly SortState[];

  constructor(source: unknown, nextSortState: readonly SortState[]) {
    super(source);
    this.NextSortState = [...nextSortState];
  }
}

/** Fired after sort state changes. */
export class AfterDataGridSortChangeEventArgs extends MJEventArgs<unknown> {
  public readonly SortState: readonly SortState[];

  constructor(source: unknown, sortState: readonly SortState[]) {
    super(source);
    this.SortState = [...sortState];
  }
}

/** Fired synchronously before a column resize completes. */
export class BeforeDataGridColumnResizeEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly Field: string;
  public readonly NewWidth: number;

  constructor(source: unknown, field: string, newWidth: number) {
    super(source);
    this.Field = field;
    this.NewWidth = newWidth;
  }
}

/** Fired after a column resize. */
export class AfterDataGridColumnResizeEventArgs extends MJEventArgs<unknown> {
  public readonly Field: string;
  public readonly NewWidth: number;

  constructor(source: unknown, field: string, newWidth: number) {
    super(source);
    this.Field = field;
    this.NewWidth = newWidth;
  }
}

/** Fired synchronously before a column reorder completes. */
export class BeforeDataGridColumnMoveEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly Field: string;
  public readonly ToIndex: number;

  constructor(source: unknown, field: string, toIndex: number) {
    super(source);
    this.Field = field;
    this.ToIndex = toIndex;
  }
}

/** Fired after a column reorder. */
export class AfterDataGridColumnMoveEventArgs extends MJEventArgs<unknown> {
  public readonly Field: string;
  public readonly ToIndex: number;

  constructor(source: unknown, field: string, toIndex: number) {
    super(source);
    this.Field = field;
    this.ToIndex = toIndex;
  }
}
