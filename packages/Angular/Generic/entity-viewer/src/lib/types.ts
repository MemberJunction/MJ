import { EntityInfo, CompositeKey } from '@memberjunction/core';
import type { GridDensityMode } from '@memberjunction/viewing-core';
import {
  ViewGridState,
  MJUserViewEntity_IGridSortSetting,
  MJUserViewEntity_IGridColumnSetting,
  MJUserViewEntity_ITimelineState,
  MJUserViewEntity_IDisplayCardState,
  MJUserViewEntity_IGridDisplayState,
} from '@memberjunction/core-entities';

// Re-export core types for backward compatibility
export type ViewColumnPinned = 'left' | 'right' | null;
export type ViewGridSortSetting = MJUserViewEntity_IGridSortSetting;
export type ViewGridColumnSetting = MJUserViewEntity_IGridColumnSetting;
export { ViewGridState };

/**
 * View modes supported by the EntityViewer component
 */
export type EntityViewMode = 'grid' | 'cards' | 'timeline' | 'map';

/**
 * Behavior when a record is selected
 */
export type RecordSelectionBehavior =
  | 'emit-only'      // Only emit the recordSelected event
  | 'show-detail'    // Show the detail panel (if available)
  | 'emit-and-detail'; // Both emit event and show detail panel

/**
 * Field display type for smart rendering in cards
 */
export type CardFieldType = 'number' | 'boolean' | 'text' | 'date';

/**
 * Color categories for status pills based on semantic meaning
 */
export type PillColorType = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/**
 * Metadata for a field to display in a card
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardDisplayField {
  /** Field name from the entity */
  name: string;
  /** Display type for rendering */
  type: CardFieldType;
  /** Human-readable label */
  label: string;
}

/**
 * Auto-generated card template based on entity metadata
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardTemplate {
  /**
   * One or more field names that together form the card title.
   * Multiple IsNameField fields are combined with spaces
   * (e.g., ["FirstName", "LastName"] → "Elizabeth Rodriguez").
   */
  titleFields: string[];
  /** Secondary subtitle field name */
  subtitleField: string | null;
  /** Description/notes field name */
  descriptionField: string | null;
  /** Display fields with type information for smart rendering */
  displayFields: CardDisplayField[];
  /**
   * Array of thumbnail field names in priority order
   * Per-record fallback: if the first field is empty, try the next, etc.
   */
  thumbnailFields: string[];
  /** Badge/priority field name */
  badgeField: string | null;
}

/**
 * Column definition for the grid view
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GridColumnDef {
  /** Field name from the entity */
  field: string;
  /** Column header text */
  headerName: string;
  /** Column width in pixels */
  width?: number;
  /** Minimum column width */
  minWidth?: number;
  /** Maximum column width */
  maxWidth?: number;
  /** Whether column is sortable */
  sortable?: boolean;
  /** Whether column is filterable */
  filter?: boolean;
  /** Whether column is resizable */
  resizable?: boolean;
  /** Whether to hide this column */
  hide?: boolean;
  /** Custom cell renderer type */
  cellRenderer?: string;
  /** Value formatter function name */
  valueFormatter?: string;
}

/**
 * Event emitted when a record is selected (clicked)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RecordSelectedEvent {
  /** The selected record (plain object from ResultType: 'simple') */
  record: Record<string, unknown>;
  /** The entity metadata */
  entity: EntityInfo;
  /** The composite key of the record */
  compositeKey: CompositeKey;
}

/**
 * Event emitted when a record should be opened (double-click or open button)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RecordOpenedEvent {
  /** The record to open (may be undefined for FK navigation where record isn't loaded) */
  record?: Record<string, unknown>;
  /** The entity metadata */
  entity: EntityInfo;
  /** The composite key of the record */
  compositeKey: CompositeKey;
}

/**
 * Event emitted when data is loaded
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DataLoadedEvent {
  /** Total number of records available */
  totalRowCount: number;
  /** Number of records currently loaded */
  loadedRowCount: number;
  /** Time taken to load in milliseconds */
  loadTime: number;
  /** The loaded records - allows parent to access records for state restoration */
  records: Record<string, unknown>[];
}

/**
 * Event emitted when filtered count changes
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FilteredCountChangedEvent {
  /** Number of records after filtering */
  filteredCount: number;
  /** Total number of records before filtering */
  totalCount: number;
}

/**
 * Sort direction for server-side sorting
 */
export type SortDirection = 'asc' | 'desc' | null;

/**
 * Sort state for a column
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SortState {
  /** Field name to sort by */
  field: string;
  /** Sort direction */
  direction: SortDirection;
}

/**
 * Event emitted when sort changes in the grid
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SortChangedEvent {
  /** The new sort state (null if no sorting) */
  sort: SortState | null;
}

/**
 * Pagination state for server-side paging
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PaginationState {
  /** Current page number (0-based) */
  currentPage: number;
  /** Number of records per page */
  pageSize: number;
  /** Total number of records available (from server) */
  totalRecords: number;
  /** Whether there are more records to load */
  hasMore: boolean;
  /** Whether data is currently being loaded */
  isLoading: boolean;
}

/**
 * Event emitted when pagination changes
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PaginationChangedEvent {
  /** The new pagination state */
  pagination: PaginationState;
}

/**
 * Event emitted when requesting to load more data
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LoadMoreEvent {
  /** Current page being requested (0-based) */
  page: number;
  /** Page size */
  pageSize: number;
}

/**
 * Event emitted when grid state changes (column resize, reorder, etc.)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GridStateChangedEvent {
  /** The updated grid state */
  gridState: ViewGridState;
  /** What changed: 'columns', 'sort', 'filter' */
  changeType: 'columns' | 'sort' | 'filter';
}

/**
 * Chrome density for {@link EntityViewerConfig}.
 *
 * - `workspace` — Explorer record page: filter, view-mode toggle, count, pagination, grid toolbar.
 * - `embedded` — dashboard / peek card: none of that chrome. Grid toolbar and pager are seeded off
 *   as well so hosts do not have to know Grid's opaque view-type blob.
 */
export type EntityViewerChrome = 'workspace' | 'embedded';

/**
 * Configuration options for the EntityViewer component
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface EntityViewerConfig {
  /**
   * Chrome density. `embedded` fills in compact defaults (no filter, no view-mode toggle,
   * no record count, no pagination, pageSize 8). Explicit booleans still win.
   * @default 'workspace'
   */
  chrome?: EntityViewerChrome;

  /**
   * Whether to show the filter input box
   * @default true
   */
  showFilter?: boolean;

  /**
   * Whether to show the view mode toggle (grid/cards)
   * @default true
   */
  showViewModeToggle?: boolean;

  /**
   * Behavior when a record is selected
   * @default 'emit-only'
   */
  selectionBehavior?: RecordSelectionBehavior;

  /**
   * Initial view mode
   * @default 'grid'
   */
  defaultViewMode?: EntityViewMode;

  /**
   * Whether to enable multi-select
   * @default false
   */
  enableMultiSelect?: boolean;

  /**
   * Maximum number of records to load per page
   * @default 100
   */
  pageSize?: number;

  /**
   * Whether to show record count in header
   * @default true
   */
  showRecordCount?: boolean;

  /**
   * Placeholder text for the filter input
   * @default 'Filter records...'
   */
  filterPlaceholder?: string;

  /**
   * Debounce time for filter input in milliseconds
   * @default 250
   */
  filterDebounceMs?: number;

  /**
   * Custom grid column definitions (optional - auto-generated if not provided)
   */
  gridColumns?: GridColumnDef[];

  /**
   * Custom card template (optional - auto-generated if not provided)
   */
  cardTemplate?: CardTemplate;

  /**
   * Height of the component (CSS value)
   * @default '100%'
   */
  height?: string;

  /**
   * Whether to use server-side filtering via UserSearchString
   * When true, filter text is sent to the server for SQL-based filtering
   * When false, filtering is done client-side on loaded records
   * @default true
   */
  serverSideFiltering?: boolean;

  /**
   * Whether to use server-side sorting via OrderBy
   * When true, sort changes trigger a new server request
   * When false, sorting is done client-side by AG Grid
   * @default true
   */
  serverSideSorting?: boolean;

  /**
   * Whether to show pagination controls
   * @default true
   */
  showPagination?: boolean;

  /**
   * Default sort field when loading data
   */
  defaultSortField?: string;

  /**
   * Default sort direction when loading data
   * @default 'asc'
   */
  defaultSortDirection?: SortDirection;

  /**
   * Row height in pixels forwarded to grid view renderers (driven by density preference).
   * @default 40
   */
  gridRowHeight?: number;

  /**
   * Grid row density mode (`'compact' | 'comfortable' | 'spacious'`) forwarded to grid view renderers.
   * Leave `null`/`undefined` to let the grid renderer read the user's persisted density preference.
   */
  gridDensity?: GridDensityMode | null;

  /**
   * Explicitly shows or hides the Compact / Comfortable / Spacious density selector inside the grid toolbar.
   * Leave `null`/`undefined` to use the grid renderer's default (`true` when the grid toolbar is shown).
   */
  gridShowDensitySelector?: boolean | null;

  /**
   * Enables AG Grid cell focus ring and Arrow/Tab/Enter/j/k keyboard navigation when true.
   * @default false
   */
  gridAllowCellFocus?: boolean;

  /**
   * Enables FLS-gated inline cell editing inside grid view renderers.
   * @default false
   */
  gridEnableInlineEdit?: boolean;

  /**
   * Controls visibility of the floating multi-select bulk action bar inside grid view renderers.
   * @default false
   */
  gridShowBulkActionBar?: boolean;

  /**
   * Explicitly shows or hides the grid's own toolbar without forcing `chrome: 'embedded'`.
   * Leave `null`/`undefined` to use the grid renderer's default (`true` in workspace, `false` in embedded).
   */
  gridShowToolbar?: boolean | null;

  /**
   * Explicitly shows or hides the Recycle Bin chip inside the grid toolbar.
   * When `null`/`undefined`, automatically suppressed if the viewer header already renders one.
   */
  gridShowRecycleBin?: boolean | null;

  /** Explicitly shows or hides the "+ New" button inside the grid toolbar. */
  gridShowNewButton?: boolean | null;

  /** Explicitly shows or hides the "Refresh" button inside the grid toolbar. */
  gridShowRefreshButton?: boolean | null;

  /** Explicitly shows or hides the "Add to List" button inside the grid toolbar. */
  gridShowAddToListButton?: boolean | null;

  /** Overrides the grid's row selection mode (`'none' | 'single' | 'multiple' | 'checkbox'`). */
  gridSelectionMode?: 'none' | 'single' | 'multiple' | 'checkbox' | null;
}

/**
 * Timeline segment grouping options
 */
export type TimelineSegmentGrouping = 'none' | 'day' | 'week' | 'month' | 'quarter' | 'year';

/**
 * Timeline orientation options
 */
export type TimelineOrientation = 'vertical' | 'horizontal';

/**
 * Timeline-specific configuration state
 * Persisted in UserView.DisplayState JSON
 *
 * Extends the generated {@link MJUserViewEntity_ITimelineState} with Angular-specific fields.
 */
export type TimelineState = MJUserViewEntity_ITimelineState;

/**
 * Card-specific configuration state
 * Persisted in UserView.DisplayState JSON
 *
 * Identical to the generated {@link MJUserViewEntity_IDisplayCardState}.
 */
export type CardState = MJUserViewEntity_IDisplayCardState;

/**
 * Grid-specific configuration state
 * Persisted in UserView.DisplayState JSON
 * Note: Most grid state is already in GridState column, this is for additional settings
 *
 * Extends the generated {@link MJUserViewEntity_IGridDisplayState} with Angular-specific fields.
 */
export type GridDisplayState = MJUserViewEntity_IGridDisplayState;

/**
 * View display state - persisted in UserView.DisplayState
 * Contains the default view mode and mode-specific configuration
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ViewDisplayState {
  /** The default view mode to show when loading this view */
  defaultMode: EntityViewMode;
  /** Which view modes are enabled/visible for this view */
  enabledModes?: {
    grid?: boolean;
    cards?: boolean;
    timeline?: boolean;
  };
  /** Timeline-specific configuration */
  timeline?: TimelineState;
  /** Card-specific configuration */
  cards?: CardState;
  /** Grid-specific configuration */
  grid?: GridDisplayState;
}

/**
 * Default configuration values
 */
/**
 * Summary of what a view configuration includes, for preview in Quick Save dialog
 */
export interface ViewConfigSummary {
  /** Number of visible columns */
  ColumnCount: number;
  /** Number of active filters */
  FilterCount: number;
  /** Number of sort levels */
  SortCount: number;
  /** Whether smart filter is active */
  SmartFilterActive: boolean;
  /** Smart filter prompt text (if active) */
  SmartFilterPrompt: string;
  /** Number of enabled aggregates */
  AggregateCount: number;
}

/**
 * Event emitted by QuickSaveDialog when user saves
 */
export interface QuickSaveEvent {
  /** View name */
  Name: string;
  /** View description (optional) */
  Description: string;
  /** Whether the view is shared */
  IsShared: boolean;
  /** Whether to save as new (true) or update existing (false) */
  SaveAsNew: boolean;
}

/**
 * Data emitted by QuickSaveDialog when user clicks "Customize columns, filters & sorting..."
 * Carries the partially-filled form data so the config panel can continue the new-view creation.
 */
export interface QuickSaveAdvancedEvent {
  /** View name entered so far */
  Name: string;
  /** View description entered so far */
  Description: string;
  /** Whether the view should be shared */
  IsShared: boolean;
}

/**
 * Result of a view save operation (for notification display)
 */
export interface ViewSaveResult {
  /** Whether the save succeeded */
  Success: boolean;
  /** Error message (on failure) */
  ErrorMessage?: string;
  /** Whether this was a new view or update */
  IsNew: boolean;
}

export const DEFAULT_VIEWER_CONFIG: Required<EntityViewerConfig> = {
  chrome: 'workspace',
  showFilter: true,
  showViewModeToggle: true,
  selectionBehavior: 'emit-only',
  defaultViewMode: 'grid',
  enableMultiSelect: false,
  pageSize: 100,
  showRecordCount: true,
  filterPlaceholder: 'Filter records...',
  filterDebounceMs: 250,
  gridColumns: [],
  cardTemplate: {
    titleFields: [],
    subtitleField: null,
    descriptionField: null,
    displayFields: [],
    thumbnailFields: [],
    badgeField: null
  },
  height: '100%',
  serverSideFiltering: true,
  serverSideSorting: true,
  showPagination: true,
  defaultSortField: '',
  defaultSortDirection: 'asc',
  gridRowHeight: 40,
  gridDensity: null,
  gridShowDensitySelector: null,
  gridAllowCellFocus: false,
  gridEnableInlineEdit: false,
  gridShowBulkActionBar: false,
  gridShowToolbar: null,
  gridShowRecycleBin: null,
  gridShowNewButton: null,
  gridShowRefreshButton: null,
  gridShowAddToListButton: null,
  gridSelectionMode: null
};

/** Compact defaults applied when {@link EntityViewerConfig.chrome} is `embedded`. */
export const EMBEDDED_VIEWER_CHROME: Partial<EntityViewerConfig> = {
  showFilter: false,
  showViewModeToggle: false,
  showRecordCount: false,
  showPagination: false,
  pageSize: 8,
};

/**
 * Merge viewer config: workspace defaults, then embedded preset when requested, then explicit fields.
 * Explicit booleans always win over the chrome preset.
 */
export function ResolveViewerConfig(partial: Partial<EntityViewerConfig> = {}): Required<EntityViewerConfig> {
  const chrome = partial.chrome ?? 'workspace';
  const preset = chrome === 'embedded' ? EMBEDDED_VIEWER_CHROME : {};
  return {
    ...DEFAULT_VIEWER_CONFIG,
    ...preset,
    ...partial,
    chrome,
  };
}
