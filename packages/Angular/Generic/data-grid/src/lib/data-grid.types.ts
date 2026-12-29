import type { TemplateRef } from '@angular/core';
import type {
  DisplayFieldValue,
  DisplayRecord,
  GridColumnSummaryOp,
  GridConditionalFormatRule,
  SortState,
} from '@memberjunction/display-core';

/** Row selection behavior supported by {@link MJDataGridComponent}. */
export type DataGridSelectionMode = 'none' | 'single' | 'multiple' | 'checkbox';

/** Row density preset controlling default row heights. */
export type DataGridDensity = 'compact' | 'comfortable' | 'spacious';

/** Supported logical column formatting hints. */
export type DataGridColumnDataType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'uuid'
  | 'json';

/** Column definition for the standalone L1A data grid. */
export interface DataGridColumnDef {
  Field: string;
  HeaderName?: string;
  DataType?: DataGridColumnDataType;
  IsDateOnly?: boolean;
  Width?: number;
  MinWidth?: number;
  MaxWidth?: number;
  Flex?: number;
  Sortable?: boolean;
  Filterable?: boolean;
  Resizable?: boolean;
  Editable?: boolean;
  Pinned?: 'left' | 'right' | null;
  Hidden?: boolean;
  SummaryOp?: GridColumnSummaryOp;
  HeaderTooltip?: string;
  ValueFormatter?: (value: DisplayFieldValue, row: DisplayRecord) => string;
}

/** Context passed to the consumer's `DetailRowTemplate` inside a full-width expanded row. */
export interface DataGridDetailRowContext {
  $implicit: DisplayRecord;
  Row: DisplayRecord;
  RowKey: string;
  RowIndex: number;
  Collapse: () => void;
}

/** Context passed to the optional custom `CellTemplate` slot. */
export interface DataGridCellTemplateContext {
  $implicit: DisplayFieldValue;
  Value: DisplayFieldValue;
  Row: DisplayRecord;
  Field: string;
  RowKey: string;
}

/** Internal sentinel row interleaved immediately beneath an expanded master row. */
export interface DataGridDetailSentinelRow {
  readonly __mjIsDetailRow: true;
  readonly __mjDetailKey: string;
  readonly __mjParentKey: string;
  readonly __mjParentRow: DisplayRecord;
  readonly __mjParentIndex: number;
}

/** Union of normal master records and full-width detail sentinel rows handed to AG Grid. */
export type DataGridInternalRow = DisplayRecord | DataGridDetailSentinelRow;

/** Serializable runtime state of the grid for persistence or container orchestration. */
export interface DataGridState {
  ExpandedRowKeys: string[];
  SelectedRowKeys: string[];
  SortState: SortState[];
  SearchText: string;
  ColumnWidths: Record<string, number>;
  ColumnOrder: string[];
}

/** Params passed into {@link MJDataGridDetailCellRendererComponent} via `fullWidthCellRendererParams`. */
export interface DataGridDetailRendererParams {
  Template: TemplateRef<DataGridDetailRowContext> | null;
  OnCollapse: (rowKey: string) => void;
  AriaLabelPrefix: string;
}

/** Params passed into {@link MJDataGridExpanderCellRendererComponent}. */
export interface DataGridExpanderRendererParams {
  IsExpanded: (rowKey: string) => boolean;
  OnToggle: (rowKey: string) => void;
  GetRowKey: (row: DisplayRecord, rowIndex: number) => string;
  GetRowLabel: (row: DisplayRecord, rowKey: string) => string;
}

/** Parameters accepted by {@link MJDataGridComponent} conditional formatting & footer helpers. */
export interface DataGridResolvedOptions {
  ConditionalFormatRules: readonly GridConditionalFormatRule[];
  ColumnSummaries: Readonly<Record<string, GridColumnSummaryOp>>;
}

/** Type guard identifying synthetic full-width master-detail sentinel rows. */
export function IsDataGridDetailRow(row: unknown): row is DataGridDetailSentinelRow {
  return (
    typeof row === 'object' &&
    row !== null &&
    '__mjIsDetailRow' in row &&
    (row as { __mjIsDetailRow: unknown }).__mjIsDetailRow === true
  );
}

/** Default pixel row heights per density preset. */
export const DATA_GRID_DENSITY_ROW_HEIGHTS: Readonly<Record<DataGridDensity, number>> = {
  compact: 32, // Compact high-density table row height in px
  comfortable: 40, // Default balanced table row height in px
  spacious: 48, // Touch-friendly spacious row height in px
};
