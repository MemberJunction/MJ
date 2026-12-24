import type { EventEmitter, Type } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
  BuiltInViewTypeDriverClass,
  BuiltInViewTypeName,
  DisplayRecord,
  IDatasetSchema,
  IFieldDisplayOverride,
  IUniversalDisplaySettings,
} from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '@memberjunction/viewing-core';
import type {
  DataViewerCellEditEventArgs,
  DataViewerEventMoveEventArgs,
  DataViewerEventResizeEventArgs,
  DataViewerKanbanMoveEventArgs,
  DataViewerLinkEventArgs,
  DataViewerNodeReparentEventArgs,
  DataViewerProgressChangeEventArgs,
  DataViewerQuickCreateEventArgs,
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
  DataViewerRowExpandEventArgs,
  DataViewerTaskRescheduleEventArgs,
  DataViewerTaskResizeEventArgs,
  DataViewerDrilldownNavigateEventArgs,
  DataViewerDrilldownRequest,
  DataViewerDataRequest,
} from './data-viewer.events';

/**
 * Canonical L2A contract honored by every PascalCase data renderer mounted inside `<mj-data-viewer>`.
 * Completely source-agnostic — works over Entity, Saved Query, or arbitrary Runtime datasets.
 */
export interface IDataRenderer<TConfig = Record<string, unknown>> {
  /** Canonical built-in or custom ViewType name (e.g. `'Grid'`, `'Gantt'`, `'Graph'`, `'Hierarchy'`). */
  readonly ViewTypeName: BuiltInViewTypeName | string;
  /** Enriched MJ schema or pure L0 dataset schema describing fields, roles, FKs, and FLS. */
  Schema: IMJDatasetSchema | IDatasetSchema | null;
  /** Rows to render after universal filter/sort/FLS projection. */
  Data: DisplayRecord[];
  /** Universal settings that persist across view-type switches (`searchText`, `clientFilter`, `sort`, `fieldOverrides`, `conditionalFormatRules`). */
  UniversalSettings: IUniversalDisplaySettings | null;
  /** Per-view-type configuration object (strict camelCase persisted JSON). */
  Config: TConfig;
  /** Primary keys of currently selected rows. */
  SelectedKeys: string[];
  /** Active metadata provider for multi-provider-safe operations. */
  Provider: IMetadataProvider | null;
  /** When true, interactive mutations (edit/drag/resize/reparent/link) are disabled. */
  ReadOnly: boolean;
  /** True while upstream host or data source is loading. */
  Loading: boolean;
  /** Total row count prior to pagination, when known. */
  TotalRowCount: number;
  /** Accessible label describing this data region. */
  AriaLabel: string;

  /** Fires synchronously before/after row selection. */
  readonly BeforeRowSelect: EventEmitter<DataViewerRowEventArgs>;
  readonly AfterRowSelect: EventEmitter<DataViewerRowEventArgs>;
  /** Fires synchronously before/after row open (double-click / Enter). */
  readonly BeforeRowOpen: EventEmitter<DataViewerRowEventArgs>;
  readonly AfterRowOpen: EventEmitter<DataViewerRowEventArgs>;
  /** Fires synchronously before/after Grid master-detail row expand/collapse. */
  readonly BeforeRowExpand?: EventEmitter<DataViewerRowExpandEventArgs>;
  readonly AfterRowExpand?: EventEmitter<DataViewerRowExpandEventArgs>;
  readonly BeforeRowCollapse?: EventEmitter<DataViewerRowExpandEventArgs>;
  readonly AfterRowCollapse?: EventEmitter<DataViewerRowExpandEventArgs>;
  /** Fires synchronously before/after inline cell edit. */
  readonly BeforeCellEdit?: EventEmitter<DataViewerCellEditEventArgs>;
  readonly AfterCellEdit?: EventEmitter<DataViewerCellEditEventArgs>;
  /** Fires synchronously before/after Gantt task reschedule/resize/progress/link edits. */
  readonly BeforeTaskReschedule?: EventEmitter<DataViewerTaskRescheduleEventArgs>;
  readonly AfterTaskReschedule?: EventEmitter<DataViewerTaskRescheduleEventArgs>;
  readonly BeforeTaskResize?: EventEmitter<DataViewerTaskResizeEventArgs>;
  readonly AfterTaskResize?: EventEmitter<DataViewerTaskResizeEventArgs>;
  readonly BeforeProgressChange?: EventEmitter<DataViewerProgressChangeEventArgs>;
  readonly AfterProgressChange?: EventEmitter<DataViewerProgressChangeEventArgs>;
  readonly BeforeLinkCreate?: EventEmitter<DataViewerLinkEventArgs>;
  readonly AfterLinkCreate?: EventEmitter<DataViewerLinkEventArgs>;
  readonly BeforeLinkDelete?: EventEmitter<DataViewerLinkEventArgs>;
  readonly AfterLinkDelete?: EventEmitter<DataViewerLinkEventArgs>;
  /** Fires synchronously before/after inline quick-add / quick-create requests (Gantt, Kanban, Calendar). */
  readonly BeforeQuickCreate?: EventEmitter<DataViewerQuickCreateEventArgs>;
  readonly AfterQuickCreate?: EventEmitter<DataViewerQuickCreateEventArgs>;
  /** Fires synchronously before/after Kanban card move. */
  readonly BeforeCardMove?: EventEmitter<DataViewerKanbanMoveEventArgs>;
  readonly AfterCardMove?: EventEmitter<DataViewerKanbanMoveEventArgs>;
  /** Fires synchronously before/after Hierarchy node reparent. */
  readonly BeforeNodeReparent?: EventEmitter<DataViewerNodeReparentEventArgs>;
  readonly AfterNodeReparent?: EventEmitter<DataViewerNodeReparentEventArgs>;
  /** Fires synchronously before/after Calendar event move/resize. */
  readonly BeforeEventMove?: EventEmitter<DataViewerEventMoveEventArgs>;
  readonly AfterEventMove?: EventEmitter<DataViewerEventMoveEventArgs>;
  readonly BeforeEventResize?: EventEmitter<DataViewerEventResizeEventArgs>;
  readonly AfterEventResize?: EventEmitter<DataViewerEventResizeEventArgs>;
  /** Fires synchronously before/after related FK or polymorphic FK navigation request. */
  readonly BeforeRelatedRecordOpen: EventEmitter<DataViewerRelatedRecordEventArgs>;
  readonly AfterRelatedRecordOpen: EventEmitter<DataViewerRelatedRecordEventArgs>;
  /** Emitted when this renderer updates its own per-view-type config blob. */
  readonly ConfigChange: EventEmitter<TConfig>;
  /** Emitted when the user resizes, reorders, or hides/shows columns so universalSettings.fieldOverrides persists cleanly. */
  readonly FieldOverridesChange?: EventEmitter<IFieldDisplayOverride[]>;
  /** Emitted when selection changes. */
  readonly SelectionChange: EventEmitter<string[]>;
  /** Emitted when an analytical renderer requests drilling into a filtered Grid slice. */
  readonly DrilldownRequested?: EventEmitter<DataViewerDrilldownRequest>;
  /** Emitted when a nested detail panel requests opening its target View or Query in a full tab. */
  readonly AllowDrilldownNavigation?: boolean;
  DrilldownNavigateRequested?: EventEmitter<DataViewerDrilldownNavigateEventArgs>;
  /** Emitted when the renderer needs the host to re-fetch (sort/page/loadAll). */
  readonly DataRequest?: EventEmitter<DataViewerDataRequest>;
  /** Emitted when the renderer requests opening its configuration panel. */
  readonly ConfigureRequested?: EventEmitter<void>;
  /** Optional user-preferred expanded detail row height in pixels (null = auto-fit). */
  DetailRowHeightPx?: number | null;
  /** Emitted when the user resizes a grid detail panel via the bottom splitter or double-clicks to reset (null). */
  readonly DetailRowHeightChanged?: EventEmitter<number | null>;
  /** Controls whether multi-row selection mode is permitted on Grid renderers (defaults to true at Depth 0, false on nested sub-grids). */
  AllowMultiSelect?: boolean;
  /** Controls whether multi-row checkbox selection mode is currently active (checkboxes hidden at rest). */
  MultiSelectActive?: boolean;
  /** Emitted when the user toggles multi-row selection mode inside the renderer toolbar. */
  readonly MultiSelectActiveChanged?: EventEmitter<boolean>;
  /** Emitted when the renderer asks to create a new record. */
  readonly CreateRecordRequested?: EventEmitter<void>;
  /** Optional imperative refresh hook. */
  Refresh?(): void;
  /** Optional imperative export hook. */
  Export?(format?: 'csv' | 'excel' | 'json' | 'svg' | 'png'): Promise<boolean>;
}

/** Minimal structural projection of an `MJ: View Types` metadata row for UUID resolution. */
export interface ViewTypeRowLike {
  readonly ID: string;
  readonly Name: string;
  readonly DriverClass: string;
}

/** Optional runtime context passed when evaluating view-type availability. */
export interface DataViewAvailabilityContext {
  Provider?: IMetadataProvider | null;
  EnabledViewTypeIds?: readonly string[] | null;
  ViewTypes?: readonly ViewTypeRowLike[] | null;
}

/** Metadata descriptor pairing a ViewType `DriverClass` with its Angular `IDataRenderer` component. */
export interface IDataViewTypeDescriptor {
  /** Built-in canonical ViewType name (or custom name). */
  readonly ViewTypeName: BuiltInViewTypeName | string;
  /** `MJ: View Types.DriverClass` key (e.g. `'GridViewType'`, `'GanttViewType'`). */
  readonly DriverClass: BuiltInViewTypeDriverClass | string;
  /** Human-readable display label shown in view switcher. */
  readonly DisplayName: string;
  /** Font Awesome icon class. */
  readonly Icon: string;
  /** Ascending switcher display order. */
  readonly Sequence: number;
  /** Angular standalone component implementing {@link IDataRenderer}. */
  readonly RendererComponent: Type<IDataRenderer<unknown>>;
  /** True for analytical renderers that benefit from loading the full dataset. */
  readonly RequiresAllRecords?: boolean;
  /** True when this renderer ships its own export affordance. */
  readonly ProvidesOwnExport?: boolean;
  /** True when this renderer reads canonical Grid column layout state. */
  readonly UsesCanonicalGridState?: boolean;
  /** Evaluates whether this view type is usable for `schema`. */
  IsAvailableForSchema(schema: IDatasetSchema | null | undefined, context?: DataViewAvailabilityContext): boolean;
}

/** Resolved switcher option rendered by `<mj-data-viewer>`. */
export interface DataViewTypeOption {
  ViewTypeId: string;
  ViewTypeName: BuiltInViewTypeName | string;
  DriverClass: BuiltInViewTypeDriverClass | string;
  DisplayName: string;
  Icon: string;
  Sequence: number;
  Descriptor: IDataViewTypeDescriptor;
  UnavailableReason?: string;
}
