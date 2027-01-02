import { RegisterAgentComponent } from '@memberjunction/ui-primitives-core/angular';
import { ViewerAgent } from '../agent/view-agent';
import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, AfterViewInit, ChangeDetectorRef, ElementRef, ViewChild, NgZone, ViewContainerRef, ComponentRef, reflectComponentType } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged, takeUntil } from 'rxjs/operators';
import { AggregateValue, EntityInfo, EntityFieldInfo, type IMetadataProvider, RunView, RunViewParams, type RunViewResult, LogError, ViewPropertyValues, ViewPropertyValuesKey, UserViewRequiresRuntimeFilterCompilation, type CompositeFilterDescriptor, type PlatformSQL, IsPlatformSQL } from '@memberjunction/core';
import { BULK_EDIT_AUTH_NAMES } from '@memberjunction/core';
import { ExportColumn } from '@memberjunction/export-engine';
import { IndexByUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { GeoDataEngine, MJUserViewEntityExtended, MJUserViewEntity_IGridAggregate as ViewGridAggregate, UserInfoEngine } from '@memberjunction/core-entities';
import { NormalizeBuiltInViewTypeName, type DisplayRecord, type IDisplayConfiguration } from '@memberjunction/display-core';
import type { MapGeoResolver } from '@memberjunction/display-core/dom';
import { BuildCompositeKey, BuildPkString, NormalizeViewTypeConfigs, ViewerQueryPlanner, type ExtendedCompositeFilterDescriptor, type BulkFieldEditResult, type GridDensityMode, type GridMutationProvider, type IMJDatasetSchema, type ViewingRecord } from '@memberjunction/viewing-core';
import { BulkEditAuthPolicy, type BulkExecuteFieldRulesOutput } from '@memberjunction/viewing-core';
import type { EntityViewDataSource } from '@memberjunction/viewing-core/datasources';
import {
  MJDataViewerComponent,
  type DataViewerCellEditEventArgs,
  type DataViewerDataRequest,
  type DataViewerDrilldownNavigateEventArgs,
  type DataViewerDrilldownRequest,
  BuildRowKey,
  type DataViewerEventMoveEventArgs,
  type DataViewerEventResizeEventArgs,
  type DataViewerKanbanMoveEventArgs,
  type DataViewerLinkEventArgs,
  type DataViewerNodeReparentEventArgs,
  type DataViewerProgressChangeEventArgs,
  type DataViewerQuickCreateEventArgs,
  type DataViewerRelatedRecordEventArgs,
  type DataViewerRowEventArgs,
  type DataViewerTaskRescheduleEventArgs,
  type DataViewerTaskResizeEventArgs,
  type ViewTypeRowLike,
} from '@memberjunction/ng-data-viewer';
import type { ListManagementDialogConfig } from '@memberjunction/ng-list-management';
import { PageChangeEvent } from '@memberjunction/ng-pagination';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { IsPhoneViewport } from '@memberjunction/ng-ui-components';
import {
  EntityViewerConfig,
  ResolveViewerConfig,
  RecordSelectedEvent,
  RecordOpenedEvent,
  DataLoadedEvent,
  FilteredCountChangedEvent,
  SortState,
  SortDirection,
  PaginationState,
  ViewGridState
} from '../types';
import { IViewTypeDescriptor, IViewRenderer, ViewTypeEngine, ViewDataRequest, ViewRelatedRecordNavigation, ViewDrilldownFilterRequest } from '../view-types';
import { BuildViewPropertyChips, ViewPropertyChip } from './view-property-chips';
import {
  CreateViewerQueryCursorState,
  PlanEntityViewerQuery,
  RecordEntityViewerLoadOutcome,
  ResetViewerQueryCursorState,
  ResolveRendererRequiredFields,
  ComputeFieldsSignature,
  type ViewerQueryCursorState,
} from './viewer-query-planner.util';
import {
  BuildCanonicalDisplayConfiguration,
  ComputeSafeDisplayConfigSignature,
  MergeFieldOverridesIntoGridState,
  ProjectGridStateToFieldOverrides,
  StripUniversalSearchText,
  BuildEntityDatasetSchemaSafe,
  ResolveDataViewerActiveViewType,
  ShouldMountInDataViewer,
  ToViewDataRequest,
  ToViewDrilldownFilterRequest,
  ToViewRelatedRecordNavigation,
  type EntityViewerDataViewerMode,
} from './entity-viewer-data-bridge.helper';
import {
  BuildCalendarPatch,
  BuildCellEditPatch,
  BuildGanttDatePatch,
  BuildGanttLinkPatch,
  BuildGanttProgressPatch,
  BuildKanbanMovePatch,
  BuildNodeReparentPatch,
  BuildQuickCreateFieldValues,
  DeleteEntityViewerRecords,
  PersistEntityViewerPatch,
  PersistEntityViewerQuickCreate,
} from './entity-viewer-mutation.bridge';

/**
 * A single entry in the view-type switcher, built from the {@link ViewTypeEngine} registry
 * (`MJ: View Types`). Every view type is a dynamic-mounted plug-in implementing `IViewRenderer`;
 * the container has zero knowledge of any specific view type — it mounts the descriptor's
 * `RendererComponent` and feeds it the generic contract.
 */
export interface ViewModeOption {
  /**
   * Stable key for this option — the descriptor's `Name` (== `MJ: View Types.DriverClass`),
   * e.g. "GridViewType", "ClusterViewType". Used as the `@for` track key and to identify the
   * active option.
   */
  key: string;
  /**
   * Always `null` — retained on the interface only so any external reader doesn't break. Every
   * view type is now dynamic-mounted; there is no legacy built-in render mode.
   */
  mode: null;
  /** User-facing label. */
  label: string;
  /** Font Awesome icon class. */
  icon: string;
  /** Always `true` — every view type is dynamic-mounted via the descriptor's RendererComponent. */
  isDynamic: boolean;
  /** The resolved descriptor (carries the RendererComponent + PropSheetComponent). */
  descriptor: IViewTypeDescriptor;
  /** The `MJ: View Types` row ID — for ViewTypeID persistence + per-view-type config keying. */
  viewTypeId: string;
}

/**
 * Event payload for the view-type change lifecycle. Emitted (cancelable) via
 * {@link EntityViewerComponent.BeforeViewTypeChange} and (notification) via
 * {@link EntityViewerComponent.AfterViewTypeChange}. A handler may set `Cancel = true` on the
 * *Before* event to veto the switch (mirrors the grid's `BeforeRowClick` / `BeforeCellEdit`
 * cancelable pattern).
 */
export interface ViewTypeChangeEventArgs {
  /** The `MJ: View Types` row ID being switched to. */
  ViewTypeID: string;
  /** The descriptor `DriverClass` / Name being switched to (e.g. "ClusterViewType"). */
  DriverClass: string;
  /** The `MJ: View Types` row ID being switched FROM (null on the first selection). */
  PreviousViewTypeID: string | null;
  /** Set to true in a {@link EntityViewerComponent.BeforeViewTypeChange} handler to veto the switch. */
  Cancel: boolean;
}

/**
 * Event payload for the per-view-type configuration change lifecycle.
 */
export interface ViewTypeConfigChangeEventArgs {
  /** The `MJ: View Types` row ID whose config changed. */
  ViewTypeID: string;
  /** The new configuration payload (shape owned by the plug-in). */
  Config: Record<string, unknown>;
  /** Set to true in a {@link EntityViewerComponent.BeforeViewTypeConfigChange} handler to veto. */
  Cancel: boolean;
}

/**
 * Where the entity viewer persists view-type/render-state when {@link EntityViewerComponent.AutoSaveView}
 * is enabled:
 * - `'record'` — onto the loaded `UserView` row (shared; everyone who opens that view sees it).
 * - `'user-settings'` — per-user via `UserInfoEngine` (the default-view case, or a personal layer).
 * - `'none'` — nothing to persist to (no view + settings disabled).
 */
export type ViewPersistenceTarget = 'record' | 'user-settings' | 'none';

/**
 * EntityViewerComponent - Full-featured composite component for viewing entity data
 *
 * This component provides a complete data viewing experience with:
 * - Switchable grid (AG Grid) and card views
 * - Server-side filtering with UserSearchString
 * - Server-side pagination with StartRow/MaxRows
 * - Server-side sorting with OrderBy
 * - Selection handling with configurable behavior
 * - Loading, empty, and error states
 * - Beautiful pagination UI with "Load More" pattern
 *
 * @example
 * ```html
 * <!-- Basic usage - loads data automatically -->
 * <mj-entity-viewer
 *   [Entity]="selectedEntity"
 *   (RecordSelected)="onRecordSelected($event)"
 *   (RecordOpened)="onRecordOpened($event)">
 * </mj-entity-viewer>
 *
 * <!-- With external state control (like Data Explorer) -->
 * <mj-entity-viewer
 *   [Entity]="selectedEntity"
 *   [ViewTypeID]="state.viewTypeId"
 *   [FilterText]="state.filterText"
 *   [SelectedRecordID]="state.selectedRecordId"
 *   (RecordSelected)="onRecordSelected($event)"
 *   (RecordOpened)="onRecordOpened($event)">
 * </mj-entity-viewer>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-entity-viewer',
  templateUrl: './entity-viewer.component.html',
  styleUrls: ['./entity-viewer.component.css'],
  host: {
    'style': 'display: block; height: 100%;',
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-entity-viewer'
  }
})
export class EntityViewerComponent extends BaseAngularComponent implements OnInit, OnDestroy, AfterViewInit  {
  /**
   * Safety cap on the number of records loaded when a plug-in renderer asks the container to
   * load the full set (via a {@link ViewDataRequest} with `loadAll: true`). Prevents unbounded
   * queries on very large entities. Generic — not tied to any specific view type.
   */
  private static readonly LOAD_ALL_MAX_RECORDS = 10000;

  /**
   * Safety cap for the EXPORT / add-all-to-list path (distinct from the in-memory render cap above).
   * Exports must cover the full result set, so this is deliberately large; it exists only to prevent
   * a runaway browser (out-of-memory) on a pathologically large entity. When the true result count
   * exceeds this, the user is warned that the export/add was capped rather than silently truncated.
   * Kept in lockstep with the query-viewer's equivalent so Export behaves the same everywhere.
   */
  private static readonly EXPORT_MAX_RECORDS = 100000;

  // ========================================
  // INPUTS (using getter/setter pattern)
  // ========================================

  private _entity: EntityInfo | null = null;
  private _records: Record<string, unknown>[] | null = null;
  private _config: Partial<EntityViewerConfig> = {};
  private _filterText: string | null = null;
  private _sortState: SortState | null = null;
  private _viewEntity: MJUserViewEntityExtended | null = null;
  private _alternateBaseView: string | null = null;
  private _initialized = false;
  private hasExplicitViewSelection = false;

  /**
   * When true, the next {@link LoadData} loads the full record set (up to
   * {@link LOAD_ALL_MAX_RECORDS}) instead of paginating. Set generically from a plug-in's
   * {@link ViewDataRequest} (`loadAll`) — never from any view-type check.
   */
  private _loadAllRecords = false;

  /** Whether a deferred reload has been queued via deferReload() */
  private _reloadDeferred = false;

  /**
   * Tracks the initial `ensureViewTypesLoaded()` promise started in `ngOnInit()` so the first
   * `deferReload()` waits for view-type resolution before firing `LoadData()`. Ensures Chart/Pivot
   * views start their very first `RunView` with `LoadAll: true` and full fields (zero double-fetch).
   */
  private _viewTypesResolutionPromise: Promise<void> | null = null;

  /** Tracks an in-flight `loadViewById()` promise started by `[ViewID]` so `deferReload()` awaits it before firing `LoadData()`. */
  private _viewLoadPromise: Promise<void> | null = null;
  /** Monotonic sequence guarding rapid `[ViewID]` A->B changes against out-of-order completion. */
  private _viewLoadSequence = 0;

  /**
   * The entity to display records for
   */
  @Input()
  get Entity(): EntityInfo | null {
    return this._entity;
  }
  set Entity(value: EntityInfo | null) {
    const previousEntity = this._entity;
    this._entity = value;

    const entityIdentityChanged =
      previousEntity !== value &&
      !(previousEntity && value && UUIDsEqual(previousEntity.ID, value.ID));
    if (entityIdentityChanged) {
      this.entityEpoch++;
      this.rowMutationSeq.clear();
    }

    const entityChanged = !!(this._initialized && value && previousEntity && !UUIDsEqual(value.ID, previousEntity.ID));

    // On a real entity change, drop per-entity state BEFORE we recompute view types + re-seed config,
    // so the new entity starts clean:
    //  - The per-view-type config map (grid columnSettings, timeline date field, …) is per-ENTITY.
    //    Keeping the old entity's config applies its columnSettings to the new entity, so only fields
    //    common to both survive (e.g. just Name/Description) — the "no/too-few columns" symptom.
    //  - The loaded UserView record belongs to the old entity; clear it so re-seeding reads the new
    //    entity's saved view / per-user default-view setting.
    //  - Sort state references old-entity fields and would produce an invalid ORDER BY.
    if (entityChanged) {
      this.hasExplicitViewSelection = false;
      if (this._viewEntity && value && !UUIDsEqual(this._viewEntity.EntityID, value.ID)) {
        this._viewEntity = null;
      }
      if (!this.hasExplicitViewTypeConfigsInput) {
        this.viewTypeConfigById.Clear();
      }
      this.InternalSortState = null;
      this.IsMultiSelectMode = false;
      this.DataViewerSelectedKeys = [];
      // The canonical grid state, when WE captured it from the renderer. It was the other entity's
      // column list, and `resolveCanonicalGridState()` prefers this field over the new entity's own
      // saved view — so leaving it set applies the old entity's columnSettings to the new one and
      // only the fields common to both survive. That is the same "no/too-few columns" symptom the
      // lines above already guard against; this field was simply missed when the canonical store
      // was introduced (MemberJunction/MJ#4244). Clearing it lets the new entity's saved view, or
      // its metadata, supply the columns.
      //
      // A host-supplied `[GridState]` is deliberately NOT cleared: it is the host's instruction
      // about the view it is binding, and a host that rebinds the entity rebinds that too.
      if (this._gridStateFromRenderer) {
        this._gridState = null;
        this._gridStateFromRenderer = false;
      }
      // Throw out the cached plug-in instances — they belong to the previous entity. The next
      // selection rebuilds them fresh for the new entity (correct columns / date fields / geo).
      this.clearDynamicRendererCache();
    }

    // Before ngOnInit completes all sibling inputs ([ViewEntity], [ViewTypeID]) may still be binding:
    // only seed configs now and defer view-type selection to ensureViewTypesLoaded() in ngOnInit so
    // we never mount/flash a fallback Grid before a Chart/Pivot/Kanban ViewEntity binds.
    // When already initialized and the entity changed, pass `forceReselect = true` so a newly-bound
    // ViewEntity (e.g. switching from an Order Grid to a People Map Saved View) always resolves its
    // saved ViewTypeID against the new entity's available view types instead of staying stuck on Grid.
    if (this._initialized) {
      this.refreshAvailableViewTypes(entityChanged);
    } else {
      this.seedViewTypeConfigsIfEmpty();
    }

    if (this._initialized) {

      if (value && !this._records) {
        // Reset state for new entity - synchronously clear all data and force change detection
        // before starting the async load to prevent stale data display
        this.resetPaginationState();
        this.InternalRecords = [];
        this.TotalRecordCount = 0;
        this.FilteredRecordCount = 0;
        this.cdr.detectChanges();
        // Defer the actual load so all input bindings (viewEntity, gridState, etc.)
        // complete before we fire the RunView — prevents duplicate loads with stale state
        this.deferReload();
      } else if (!value) {
        this.InternalRecords = [];
        this.TotalRecordCount = 0;
        this.FilteredRecordCount = 0;
        this.resetPaginationState();
        this.cdr.detectChanges();
      }

      // The cache was thrown out above, so re-create the active view type FRESH for the new entity
      // (unless refreshAvailableViewTypes already re-selected because the active type became
      // unavailable). This rebuilds columns / date fields / geo cleanly; records flow in via the
      // deferred reload. The container stays generic — it re-creates whatever plug-in is active
      // without knowing what it is.
      if (entityChanged && !this.dynamicRendererRef) {
        const activeOption = this.AvailableViewTypes.find(o => o.key === this.ActiveViewTypeKey) ?? this.AvailableViewTypes[0];
        if (activeOption) {
          this.ActiveViewTypeKey = activeOption.key;
          this.ActiveDynamicOption = activeOption;
          this._loadAllRecords = activeOption.descriptor.RequiresAllRecords === true;
          this.syncDataViewerState(activeOption);
          if (!this.UseDataViewerHost) {
            this.selectDynamicRenderer(activeOption);
          }
        }
      }
    }
  }

  /**
   * Convenience input: the entity to display by **name**. Resolved internally to an `EntityInfo`
   * via the active provider and applied through the {@link entity} setter. Use this OR `[entity]`
   * OR `[EntityID]` — whichever is most convenient for the consumer.
   */
  @Input()
  set EntityName(value: string | null) {
    if (!value) {
      return;
    }
    const resolved = this.ProviderToUse?.EntityByName(value) ?? null;
    if (resolved) {
      this.Entity = resolved;
    }
  }

  /**
   * Convenience input: the entity to display by **ID**. Resolved internally to an `EntityInfo`
   * and applied through the {@link entity} setter.
   */
  @Input()
  set EntityID(value: string | null) {
    if (!value) {
      return;
    }
    const resolved = this.ProviderToUse?.Entities.find(e => UUIDsEqual(e.ID, value)) ?? null;
    if (resolved) {
      this.Entity = resolved;
    }
  }

  /**
   * Convenience input: load and display a saved view by its `MJ: User Views` **ID**. The viewer
   * loads the record via the active provider and applies it through the {@link viewEntity} setter
   * (which also resolves the entity if `[entity]`/`[EntityName]`/`[EntityID]` weren't supplied).
   */
  @Input()
  set ViewID(value: string | null) {
    const seq = ++this._viewLoadSequence;
    if (value) {
      const loadPromise = this.loadViewById(value, seq);
      this._viewLoadPromise = loadPromise;
      const clearIfCurrent = (): void => {
        if (this._viewLoadPromise === loadPromise) {
          this._viewLoadPromise = null;
        }
      };
      void loadPromise.then(clearIfCurrent, clearIfCurrent);
    } else {
      this._viewLoadPromise = null;
    }
  }

  /**
   * Pre-loaded records (optional - if not provided, component loads data)
   */
  @Input()
  get Records(): Record<string, unknown>[] | null {
    return this._records;
  }
  set Records(value: Record<string, unknown>[] | null) {
    this._records = value;

    if (value) {
      this.InternalRecords = value;
      this.TotalRecordCount = value.length;
      this.FilteredRecordCount = value.length;
      this.pushDynamicRendererInputs();
    }
  }

  /**
   * Configuration options for the viewer
   */
  @Input()
  get Config(): Partial<EntityViewerConfig> {
    return this._config;
  }
  set Config(value: Partial<EntityViewerConfig>) {
    this._config = value;
    this.applyConfig();
    this.pushDynamicRendererInputs();
  }

  /**
   * Currently selected record ID (primary key string)
   */
  @Input()
  get SelectedRecordID(): string | null {
    return this._selectedRecordId;
  }
  set SelectedRecordID(value: string | null) {
    this._selectedRecordId = value;
    if (this.IsMultiSelectMode || this.DataViewerSelectedKeys.length > 1) {
      // Preserve multi-row selection when the host re-binds single-record SelectedRecordID.
      this.pushDynamicRendererInputs();
      return;
    }
    if (
      value &&
      this.DataViewerSelectedKeys.length === 1 &&
      this.doesSelectedRecordIdMatchKey(value, this.DataViewerSelectedKeys[0]!)
    ) {
      this.pushDynamicRendererInputs();
      return;
    }
    this.DataViewerSelectedKeys = value ? [value] : [];
    this.pushDynamicRendererInputs();
  }
  private _selectedRecordId: string | null = null;

  /**
   * Optional ephemeral draft structured filter overriding saved view filters without mutating the view.
   * Pass `undefined` to use the saved view as-is; pass `null` to clear saved Rule-Builder filters.
   */
  @Input()
  get OverrideFilterState(): CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null | undefined {
    return this._overrideFilterState;
  }
  set OverrideFilterState(value: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null | undefined) {
    if (value === this._overrideFilterState) {
      return;
    }
    this._overrideFilterState = value;
    if (this._initialized) {
      if (!this._suppressFilterDrilldownReset) {
        this.resetDrilldownTabsOnFilterChange();
      }
      if (!this._records) {
        this.resetPaginationState(false);
        this.refreshCanonicalGridStateRenderer();
        this.deferReload();
      }
    }
  }
  private _overrideFilterState: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null | undefined = undefined;

  /**
   * Optional ephemeral SQL WHERE clause preview (for AI Smart Filter preview) without mutating or saving the view.
   */
  @Input()
  get OverrideWhereClause(): string | undefined {
    return this._overrideWhereClause;
  }
  set OverrideWhereClause(value: string | undefined) {
    if (value === this._overrideWhereClause) {
      return;
    }
    this._overrideWhereClause = value;
    if (this._initialized) {
      if (!this._suppressFilterDrilldownReset) {
        this.resetDrilldownTabsOnFilterChange();
      }
      if (!this._records) {
        this.resetPaginationState(false);
        this.refreshCanonicalGridStateRenderer();
        this.deferReload();
      }
    }
  }
  private _overrideWhereClause: string | undefined = undefined;
  private _extraFilter: string | PlatformSQL | undefined = undefined;
  private _replaceViewWhereClause: boolean = false;
  private _suppressFilterDrilldownReset: boolean = false;

  /**
   * Optional additive SQL `ExtraFilter` predicate ANDed onto the active saved view's `WhereClause`
   * (unlike {@link OverrideWhereClause}, which replaces the saved view's `WhereClause`).
   */
  @Input()
  get ExtraFilter(): string | PlatformSQL | undefined {
    return this._extraFilter;
  }
  set ExtraFilter(value: string | PlatformSQL | undefined) {
    if (value === this._extraFilter) {
      return;
    }
    this._extraFilter = value;
    if (this._initialized) {
      if (!this._suppressFilterDrilldownReset) {
        this.resetDrilldownTabsOnFilterChange();
      }
      if (!this._records) {
        this.resetPaginationState(false);
        this.refreshCanonicalGridStateRenderer();
        this.deferReload();
      }
    }
  }

  /**
   * When `true`, explicitly supersedes/clears the active saved view's `WhereClause` (even for
   * Smart Filter or Custom SQL views) instead of ANDing draft filters onto the saved view.
   */
  @Input()
  get ReplaceViewWhereClause(): boolean {
    return this._replaceViewWhereClause;
  }
  set ReplaceViewWhereClause(value: boolean) {
    const next = Boolean(value);
    if (next === this._replaceViewWhereClause) {
      return;
    }
    this._replaceViewWhereClause = next;
    if (this._initialized) {
      if (!this._suppressFilterDrilldownReset) {
        this.resetDrilldownTabsOnFilterChange();
      }
      if (!this._records) {
        this.resetPaginationState(false);
        this.refreshCanonicalGridStateRenderer();
        this.deferReload();
      }
    }
  }

  /**
   * External filter text - allows parent to control filter
   * Supports two-way binding: [(filterText)]="state.filterText"
   */
  @Input()
  get FilterText(): string | null {
    return this._filterText;
  }
  set FilterText(value: string | null) {
    const oldFilter = this.DebouncedFilterText;
    this._filterText = value;

    const newFilter = value ?? '';
    this.InternalFilterText = newFilter;
    this.DebouncedFilterText = newFilter;

    if (this._initialized) {
      if (newFilter !== oldFilter && !this._suppressFilterDrilldownReset) {
        this.resetDrilldownTabsOnFilterChange();
      }
      // If server-side filtering and filter changed, reload from page 1
      // Keep existing records visible during refresh for better UX
      if (this.EffectiveConfig.serverSideFiltering && newFilter !== oldFilter && !this._records) {
        this.resetPaginationState(false);
        this.LoadData();
      } else {
        this.updateFilteredCount();
        if (!this.EffectiveConfig.serverSideFiltering && newFilter !== oldFilter && !this._records) {
          this.refreshIfRequiredFieldsChanged();
        }
      }
      this.cdr.detectChanges();
    }
  }

  /**
   * External sort state - allows parent to control sorting
   */
  @Input()
  get SortState(): SortState | null {
    return this._sortState;
  }
  set SortState(value: SortState | null) {
    const oldSort = this.InternalSortState;
    this._sortState = value;

    if (value !== null) {
      this.InternalSortState = value;

      if (this._initialized) {
        // If sort changed and using server-side sorting, reload
        // Keep existing records visible during refresh for better UX
        if (this.EffectiveConfig.serverSideSorting && !this._records) {
          const sortChanged = !oldSort || !value ||
            oldSort.field !== value.field ||
            oldSort.direction !== value.direction;

          if (sortChanged) {
            this.resetPaginationState(false);
            this.LoadData();
          }
        }
      }
    }
  }

  /**
   * Optional User View entity that provides view configuration
   * When provided, the component will use the view's WhereClause, GridState, SortState, etc.
   * The view's filter is additive - UserSearchString is applied ON TOP of the view's WhereClause
   */
  @Input()
  get ViewEntity(): MJUserViewEntityExtended | null {
    return this._viewEntity;
  }
  set ViewEntity(value: MJUserViewEntityExtended | null) {
    const previousViewId = this._viewEntity?.ID ?? null;
    const nextViewId = value?.ID ?? null;
    const sameView =
      previousViewId !== null && nextViewId !== null
        ? UUIDsEqual(previousViewId, nextViewId)
        : previousViewId === nextViewId;
    const identityChanged = !sameView;
    const viewChanged = this._initialized && identityChanged;
    const referenceChanged = this._viewEntity !== value;
    const previousViewEntityId = this._viewEntity?.EntityID ?? null;
    const nextViewEntityId = value?.EntityID ?? null;
    this._viewEntity = value;
    if (
      !this._entity &&
      previousViewEntityId !== nextViewEntityId &&
      !(previousViewEntityId && nextViewEntityId && UUIDsEqual(previousViewEntityId, nextViewEntityId))
    ) {
      this.entityEpoch++;
      this.rowMutationSeq.clear();
    }

    // A changed view (including during initial cold-load template binding when [Entity] ran
    // before [ViewEntity], as well as runtime default↔saved and saved↔different switches) is a
    // new data context: throw out cached plug-in instances + seeded per-view-type config so they
    // rebuild/re-seed cleanly from the new view's `ViewTypeID` and `DisplayState.viewTypeConfigs`.
    if (identityChanged) {
      if (this._initialized) {
        this._suppressFilterDrilldownReset = true;
        Promise.resolve().then(() => {
          this._suppressFilterDrilldownReset = false;
        });
      }
      if (!this.hasExplicitViewTypeConfigsInput) {
        this.viewTypeConfigById.Clear();
      }
      this.clearDynamicRendererCache();
    }

    // Re-resolve available view types + the initial view type/config from the new view record
    // (self-contained: the viewer reads ViewTypeID + DisplayState.viewTypeConfigs off the record).
    // Before ngOnInit, seed configs immediately so GetActiveViewTypeConfigs() is fresh while
    // deferring actual renderer mount to ensureViewTypesLoaded() (prevents Grid -> Chart flash).
    if (this._initialized) {
      if (identityChanged) {
        this.refreshAvailableViewTypes(true);
      }
    } else {
      this.seedViewTypeConfigsIfEmpty();
    }

    // If the cache was thrown out at runtime but refreshAvailableViewTypes didn't re-select (active type still
    // valid), re-create the active view type fresh for the new view.
    if (this._initialized && identityChanged && !this.dynamicRendererRef) {
      const activeOption = this.AvailableViewTypes.find(o => o.key === this.ActiveViewTypeKey) ?? this.AvailableViewTypes[0];
      if (activeOption) {
        this.ActiveViewTypeKey = activeOption.key;
        this.ActiveDynamicOption = activeOption;
        this._loadAllRecords = activeOption.descriptor.RequiresAllRecords === true;
        this.syncDataViewerState(activeOption);
        if (!this.UseDataViewerHost) {
          this.selectDynamicRenderer(activeOption);
        }
      }
    }

    if (this._initialized && (viewChanged || referenceChanged)) {
      this.pushDynamicRendererInputs();
    }

    if (this._initialized && this._entity && !this._records && (viewChanged || referenceChanged)) {
      // Apply view's sort state if available, then defer the reload.
      // Deferring ensures all sibling input bindings (gridState, etc.) are
      // updated before we fire the RunView — prevents duplicate loads.
      this.applySortStateFromView(value);
      this.resetPaginationState();
      this.deferReload();
    }
  }

  /**
   * ID of the persisted `MJ: User Views` record backing the current view, or `null` for a dynamic /
   * unsaved view. Pushed to view-type plug-ins so saved-view affordances (e.g. Open in Excel) work.
   */
  public get EffectiveSavedViewID(): string | null {
    const view = this._viewEntity;
    if (!view || view.IsSaved === false) {
      return null;
    }
    return view.ID?.trim() || null;
  }

  /**
   * Optional semantic `Name` of a registered alternate base view on the entity (`MJ: Entity Alternate Base Views.Name`).
   * When provided, takes precedence over `ViewEntity.AlternateBaseView` for all `RunView` / `RunViews` queries.
   */
  @Input()
  get AlternateBaseView(): string | null {
    return this._alternateBaseView;
  }
  set AlternateBaseView(value: string | null) {
    const normalized = value?.trim() || null;
    const previous = this._alternateBaseView;
    this._alternateBaseView = normalized;

    if (this._initialized && normalized !== previous) {
      this.pushDynamicRendererInputs();
      if (this._entity && !this._records) {
        this.resetPaginationState(false);
        this.deferReload();
      }
    }
  }

  /**
   * Effective alternate base view semantic name: explicit `[AlternateBaseView]` input wins over
   * `ViewEntity.AlternateBaseView`.
   */
  public get EffectiveAlternateBaseView(): string | null {
    const raw = this._alternateBaseView ?? this.ViewEntity?.AlternateBaseView ?? null;
    return raw?.trim() || null;
  }

  /**
   * Values for the view's declared properties (`MJ: User Views.Properties`), keyed by property
   * name. Used only when the view declares properties: the viewer then runs the view by its ID with
   * these values, so the server applies the view's own filter and every property, including those
   * only the server may set. The server refuses a value for a property that does not allow override.
   */
  @Input()
  get Properties(): ViewPropertyValues | null {
    return this._properties;
  }
  set Properties(value: ViewPropertyValues | null) {
    const changed = ViewPropertyValuesKey(value ?? undefined) !== ViewPropertyValuesKey(this._properties ?? undefined);
    this._properties = value;
    if (changed && this._initialized && this._entity && !this._records && this.ViewHasProperties) {
      this.resetPaginationState();
      this.deferReload();
    }
  }
  private _properties: ViewPropertyValues | null = null;

  /** True when the current view declares properties, so its rows are loaded by running it by ID. */
  public get ViewHasProperties(): boolean {
    return (this._viewEntity?.PropertiesObject?.length ?? 0) > 0;
  }

  /**
   * True when the active saved view uses runtime-compiled structured filters (related-entity hops,
   * rolling dates, or list memberships) and must therefore execute by `ViewID` rather than
   * passing its fail-closed placeholder `WhereClause` (`1 = 0`) as `ExtraFilter`.
   */
  public get ViewRequiresRuntimeFilterCompilation(): boolean {
    return UserViewRequiresRuntimeFilterCompilation(this._viewEntity);
  }

  /** The read-only chips above the grid: one per view property, with the value this run gives it. */
  public get PropertyChips(): ViewPropertyChip[] {
    return this.ViewHasProperties ? BuildViewPropertyChips(this._viewEntity?.PropertiesObject, this._properties) : [];
  }

  /** The server's message when a view with properties could not be run (for example, a refused value). */
  public ViewRunError: string | null = null;
  private _gridState: ViewGridState | null = null;

  /**
   * True when {@link _gridState} was CAPTURED FROM THE RENDERER (the user resized, reordered or
   * hid a column and the grid handed its state back), rather than supplied by the host through
   * {@link GridState}.
   *
   * The distinction decides one thing only: whether an entity change may throw the state away.
   * A captured state describes the entity that was on screen when it was captured, so it is
   * meaningless — and actively harmful — against a different entity. A host-supplied one is the
   * host's instruction about the view it is binding, and is never discarded on our own initiative.
   */
  private _gridStateFromRenderer: boolean = false;

  /**
   * Canonical grid state for the current view — the single, framework-wide source of truth for a
   * view's columns (visibility / order / width / formatting), sort, filter and aggregates. It is
   * the `UserView.GridState` column, also read by `MJUserViewEntity.Columns`, the GraphQL data
   * provider's server-side field list, the config panel, and export.
   *
   * Any view type that {@link IViewTypeDescriptor.UsesCanonicalGridState} is backed by this store
   * rather than by an opaque per-view-type blob (see {@link effectiveRendererConfig}). Reactive:
   * when the host updates this after the renderer is mounted (e.g. the config panel just saved new
   * columns), we re-push the active renderer's config so the change reflects without a full reload.
   */
  @Input()
  set GridState(value: ViewGridState | null) {
    const previous = this._gridState;
    this._gridState = value;
    // Host-supplied, so it is no longer ours to discard on an entity change.
    this._gridStateFromRenderer = false;
    if (this._initialized && value !== previous) {
      this.refreshCanonicalGridStateRenderer();
    }
  }
  get GridState(): ViewGridState | null {
    return this._gridState;
  }

  /**
   * Whether to render the Recycle Bin chip in the viewer header.
   * The chip auto-hides itself when the entity has no deleted records,
   * doesn't track changes, or the user lacks Delete permission — so it
   * stays out of the way on entities where it's not relevant.
   * @default true
   */
  @Input() ShowRecycleBin: boolean = true;

  // ========================================
  // OUTPUTS
  // ========================================

  /**
   * Emitted when a record is selected (single click)
   */
  @Output() RecordSelected = new EventEmitter<RecordSelectedEvent>();

  /**
   * Emitted when a record should be opened (double-click or open button)
   */
  @Output() RecordOpened = new EventEmitter<RecordOpenedEvent>();

  /** A new server load, including pagination, invalidates the previous page's provenance. */
  @Output() DataLoadStarted = new EventEmitter<void>();

  /** A failed load clears the page. A successful empty page still emits DataLoaded. */
  @Output() DataLoadError = new EventEmitter<Error>();

  /**
   * Emitted when data is loaded
   */
  @Output() DataLoaded = new EventEmitter<DataLoadedEvent>();

  /**
   * Emitted when filter text changes (for two-way binding)
   */
  @Output() FilterTextChange = new EventEmitter<string>();

  /**
   * Emitted when filtered count changes
   */
  @Output() FilteredCountChanged = new EventEmitter<FilteredCountChangedEvent>();

  /**
   * NAVIGATION request bubbled up from a plug-in renderer to open a *related* record on a
   * (possibly different) entity — e.g. a grid foreign-key drill-through. Routing lives in the
   * outer app, so this is one of the few signals that legitimately bubbles up. The container
   * forwards it untouched.
   */
  @Output() OpenRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();
  @Output() DrilldownToGridRequested = new EventEmitter<ViewDrilldownFilterRequest>();

  /**
   * NAVIGATION request bubbled up from a plug-in renderer to create a new record of the current
   * entity (e.g. a grid's "New" button). Opening the create form is a routing concern owned by
   * the outer app; the container forwards it without acting on it.
   */
  @Output() CreateRecordRequested = new EventEmitter<void>();

  /**
   * Bubbled up from a plug-in renderer asking the host to open this view's configuration UI
   * (e.g. the grid's "Manage Columns" affordance). The host (the view workspace) owns the config
   * panel; the container just forwards the request. See {@link IViewRenderer.configureRequested}.
   */
  @Output() ConfigureRequested = new EventEmitter<void>();
  /** Fired when a nested detail panel or target-bound drilldown requests opening a View or Query in a full tab. */
  @Input() AllowDrilldownNavigation?: boolean;
  @Output() DrilldownNavigateRequested = new EventEmitter<DataViewerDrilldownNavigateEventArgs>();

  /**
   * The initial/active view type to open in, by `MJ: View Types` row ID. Hosts that persist
   * the selection (e.g. Explorer's `UserView.ViewTypeID`) bind this so the viewer opens in the
   * saved type — built-in OR plug-in. Applied once the registry resolves; later user switches
   * emit {@link viewTypeChange} for the host to persist.
   */
  @Input()
  set ViewTypeID(value: string | null) {
    this._initialViewTypeId = value;
    // If options are already loaded, apply immediately; otherwise refreshAvailableViewTypes will.
    if (value && this.AvailableViewTypes.length > 0) {
      const opt = this.findViewTypeOption(this.AvailableViewTypes, value);
      if (opt && opt.key !== this.ActiveViewTypeKey) {
        this.applyViewTypeSelection(opt, false);
      }
    }
  }
  get ViewTypeID(): string | null {
    return this._initialViewTypeId;
  }
  private _initialViewTypeId: string | null = null;

  // ========================================
  // INTERNAL STATE
  // ========================================

  /**
   * The view-type options shown in the switcher, sourced from {@link ViewTypeEngine}
   * (the `MJ: View Types` registry), filtered by each descriptor's availability predicate.
   * Every option is a dynamic-mounted plug-in.
   */
  public AvailableViewTypes: ViewModeOption[] = [];

  /** Whether the registry (ViewTypeEngine) successfully sourced the available view types. */
  public ViewTypesFromRegistry: boolean = false;

  /**
   * True while the initial `ViewTypeEngine` + `UserInfoEngine` resolution is still in flight.
   * Set synchronously in `ngOnInit()` before `ensureViewTypesLoaded()` so frame 1 keeps the
   * dynamic renderer host hidden behind the loading state and never flashes Grid before a
   * saved Chart/Kanban/Pivot view mounts.
   */
  public IsResolvingViewType: boolean = false;

  /**
   * True between `ensureViewTypesLoaded()` completing and the queued initial `LoadData()` starting.
   * Keeps the loading container visible and dynamic host hidden across that single microtask so
   * analytical renderers (Chart/Pivot) never flash an empty state before the first RunView begins.
   */
  public get IsInitialLoadPending(): boolean {
    return this._reloadDeferred && this.isInitialLoad && !this._records && !!this.EffectiveEntity;
  }

  /**
   * The currently-active view type's stable key (descriptor Name). Null until the registry resolves.
   */
  public ActiveViewTypeKey: string | null = null;

  /**
   * The currently-active view type's option (the plug-in being mounted). Null until the
   * registry resolves / a type is selected. Drives the dynamic-mount host in the template.
   */
  public ActiveDynamicOption: ViewModeOption | null = null;

  /** True once a plug-in view type is mounted (drives the dynamic host's visibility). */
  public get IsDynamicViewActive(): boolean {
    return this.ActiveDynamicOption !== null;
  }

  /**
   * Controls when `<mj-entity-viewer>` delegates rendering to L2A `<mj-data-viewer>`:
   * - `'always'` (default) & `'auto'`: mounts all 13 built-in modalities via `<mj-data-viewer>`;
   *   only custom third-party `IViewRenderer` plugins fall back to `#dynamicViewHost`.
   * - `'off'`: forces legacy `#dynamicViewHost` (for custom-plugin harnesses).
   */
  @Input() DataViewerMode: EntityViewerDataViewerMode = 'always';

  /**
   * Enriched `IMJDatasetSchema` passed to `<mj-data-viewer>`.
   *
   * Note (REQ-1 deviation): `<mj-entity-viewer>` intentionally retains `PlanEntityViewerQuery` +
   * `RunView.FromMetadataProvider(provider).RunViews(...)` for data loading instead of routing
   * through `EntityViewDataSource`, because saved-view execution relies on `ViewID`, `Properties`,
   * `DraftFilter`, `ReplaceViewWhereClause`, batched `CountParams`, and cursor-cached totals
   * not modeled by `ViewingDataLoadRequest`.
   */
  public EntitySchema: IMJDatasetSchema | null = null;
  private cachedEntitySchemaKey = '';

  /** Computed server-side aggregate values rendered by `<mj-aggregate-panel>` when configured in `GridState.aggregates`. */
  public AggregateValues: Map<string, AggregateValue> = new Map();
  public IsLoadingAggregates = false;

  /** L3A Grid bulk action / record action modal states (Add to List, Bulk Edit, Delete Confirm). */
  public ShowBulkEditDialog = false;
  public ShowAddToListDialog = false;
  public AddToListDialogConfig: ListManagementDialogConfig | null = null;
  public ShowDeleteConfirmDialog = false;
  public DeleteConfirmMessage = '';
  private lastCanonicalDisplayConfigSignature = '';
  /** Canonical `IDisplayConfiguration` synced with `MJ: User Views.DisplayState`. */
  public CanonicalDisplayConfig: IDisplayConfiguration | null = null;
  /** True when the active view type renders inside `<mj-data-viewer>` rather than `#dynamicViewHost`. */
  public UseDataViewerHost = false;
  /** Effective ViewType name passed to `<mj-data-viewer>`. */
  public DataViewerActiveViewType: string = 'Grid';
  /** Prefix for per-entity Grid Master-Detail row height preferences stored in `UserInfoEngine`. */
  private static readonly DETAIL_ROW_HEIGHT_SETTING_PREFIX = 'MJ.Grid.DetailRowHeight.';
  /** User-preferred expanded detail row height in pixels for the current entity (null = auto-fit). */
  public PreferredDetailRowHeightPx: number | null = null;
  /** Whether explicit checkbox multi-row selection mode is currently active on the Grid view (hidden at rest). */
  public IsMultiSelectMode = false;
  private loadedDetailHeightEntityKey = '';

  /** Selected primary-key strings forwarded to `<mj-data-viewer>`. */
  public DataViewerSelectedKeys: string[] = [];

  /** Multi-provider geographic boundary resolver wired to `GeoDataEngine.Instance` for Map choropleth polygons. */
  public readonly MapGeoResolver: MapGeoResolver = {
    get Loaded(): boolean {
      return GeoDataEngine.Instance.Loaded;
    },
    EnsureLoaded: (): Promise<void> =>
      GeoDataEngine.Instance.Config(false, undefined, this.ProviderToUse),
    ResolvePointToLocation: (lat: number, lng: number) =>
      GeoDataEngine.Instance.ResolvePointToLocation(lat, lng),
  };

  /** Reference to the hosted L2A `<mj-data-viewer>` instance when active. */
  @ViewChild(MJDataViewerComponent) DataViewer?: MJDataViewerComponent;

  /** Typed view over `FilteredRecords` passed into `<mj-data-viewer>`. */
  public get DisplayRows(): DisplayRecord[] {
    return this.FilteredRecords as DisplayRecord[];
  }

  /** True when the current user lacks Update permission on `EffectiveEntity`. */
  public get IsDataViewerReadOnly(): boolean {
    const entity = this.EffectiveEntity;
    const user = this.ProviderToUse?.CurrentUser;
    if (!entity || !user) {
      return true;
    }
    try {
      return !entity.GetUserPermisions(user)?.CanUpdate;
    } catch {
      return true;
    }
  }

  /** `MJ: View Types` metadata rows exposed for `<mj-data-viewer>` UUID resolution. */
  public get ViewTypeRowsForDataViewer(): readonly ViewTypeRowLike[] {
    try {
      return ViewTypeEngine.Instance.ViewTypes ?? [];
    } catch {
      return [];
    }
  }

  /** Whether the view-type dropdown menu is currently open. */
  public ViewTypeDropdownOpen = false;

  /**
   * Per-view-type configuration payloads, keyed case-insensitively by `MJ: View Types` row ID
   * via `UUIDMap`. Seeded from {@link viewTypeConfigsInput} and updated as plug-in renderers emit
   * config changes; handed to each dynamic renderer on mount.
   */
  private viewTypeConfigById = new UUIDMap<{ viewTypeId: string; config: Record<string, unknown> }>();
  private hasExplicitViewTypeConfigsInput = false;

  /**
   * Per-view-type configuration provided by the host (e.g. Explorer reading
   * `UserView.DisplayState.viewTypeConfigs`). The active type is controlled separately via
   * the `viewMode` / ViewTypeID inputs; this carries only the config payloads.
   */
  @Input()
  set ViewTypeConfigs(
    value:
      | Array<{ viewTypeId: string; config: Record<string, unknown> }>
      | Record<string, Record<string, unknown>>
      | null
  ) {
    const prevSerialized = this._initialized ? JSON.stringify(this.serializeViewTypeConfigs()) : null;
    this.hasExplicitViewTypeConfigsInput = value !== null && value !== undefined && typeof value === 'object';
    this.viewTypeConfigById.Clear();
    for (const entry of NormalizeViewTypeConfigs(value)) {
      this.viewTypeConfigById.Set(entry.viewTypeId, { viewTypeId: entry.viewTypeId, config: entry.config });
    }
    if (this.ActiveDynamicOption) {
      const changed = !this._initialized || JSON.stringify(this.serializeViewTypeConfigs()) !== prevSerialized;
      if (changed) {
        if (this._initialized) {
          this.syncDataViewerState(this.ActiveDynamicOption);
        }
        if (this.dynamicRendererRef) {
          this.pushDynamicRendererInputs();
        }
        this.refreshIfRequiredFieldsChanged();
      }
    }
  }

  /**
   * When true, the viewer persists view-type/config changes itself — to the loaded `UserView`
   * record (when a `ViewEntity`/`ViewID` is present) or to per-user User Settings (the default-view
   * case). When false (the default), the viewer only emits the `Before…`/`After…` events and the
   * consumer is responsible for persistence. Persistence is provider-based (generic-safe) — never
   * routing, which stays with the host app.
   */
  @Input() AutoSaveView: boolean = false;

  /**
   * Emitted (cancelable) BEFORE the active view type changes. A handler may set
   * `args.Cancel = true` to veto the switch. Fires for both built-in and plug-in types.
   */
  @Output() BeforeViewTypeChange = new EventEmitter<ViewTypeChangeEventArgs>();

  /**
   * Emitted AFTER the active view type has changed (and, when {@link AutoSaveView} is on, after
   * it has been persisted). Notification only.
   */
  @Output() AfterViewTypeChange = new EventEmitter<ViewTypeChangeEventArgs>();

  /**
   * Emitted whenever the active view type changes — including the initial registry reconciliation
   * (where {@link AfterViewTypeChange} is intentionally suppressed because the user didn't initiate
   * a switch). Hosts use this to sync fallback chrome (such as a fallback Export button for view
   * types whose descriptor does not set `ProvidesOwnExport`).
   */
  @Output() ActiveViewTypeResolved = new EventEmitter<void>();

  /**
   * Emitted (cancelable) BEFORE a plug-in renderer's configuration change is applied/persisted.
   */
  @Output() BeforeViewTypeConfigChange = new EventEmitter<ViewTypeConfigChangeEventArgs>();

  /**
   * Emitted AFTER a plug-in renderer's configuration change has been applied (and persisted when
   * {@link AutoSaveView} is on).
   */
  @Output() AfterViewTypeConfigChange = new EventEmitter<ViewTypeConfigChangeEventArgs>();

  /** Anchor for dynamically-mounted plug-in view renderers. */
  @ViewChild('dynamicViewHost', { read: ViewContainerRef }) private dynamicViewHost?: ViewContainerRef;

  /** The currently-ACTIVE (visible) plug-in renderer, if any. */
  private dynamicRendererRef: ComponentRef<IViewRenderer> | null = null;

  /** Input names the active plug-in declares (from `reflectComponentType`), used to push only the
   *  generic inputs it accepts. Mirrors the active cache entry's input set. */
  private dynamicInputNames = new Set<string>();

  /**
   * Cache of mounted plug-in renderer instances for the CURRENT data context (entity + view),
   * keyed by `MJ: View Types` row ID. Switching view types within the same entity+view SHOWS/HIDES
   * cached instances (preserving their state — e.g. a computed cluster scatter, grid scroll) instead
   * of destroy/recreate. The whole cache is destroyed + rebuilt only when the data context changes:
   * entity change, or view (record / ViewID, including default↔saved) change. See
   * {@link clearDynamicRendererCache}.
   */
  private dynamicRendererCache = new UUIDMap<{ ref: ComponentRef<IViewRenderer>; inputs: Set<string> }>();

  public InternalFilterText: string = '';
  public DebouncedFilterText: string = '';
  public IsLoading: boolean = false;
  public LoadingMessage: string = 'Loading...';
  public InternalRecords: Record<string, unknown>[] = [];
  private readonly queryCursorState: ViewerQueryCursorState = CreateViewerQueryCursorState();
  public TotalRecordCount: number = 0;
  public FilteredRecordCount: number = 0;

  /** Track which records matched on hidden (non-visible) fields */
  public HiddenFieldMatches = new Map<string, string>();

  /** Current sort state */
  public InternalSortState: SortState | null = null;

  /** Pagination state */
  public Pagination: PaginationState = {
    currentPage: 0,
    pageSize: 100,
    totalRecords: 0,
    hasMore: false,
    isLoading: false
  };

  private destroy$ = new Subject<void>();
  private isDestroyed = false;
  private entityEpoch = 0;
  private rowMutationSeq = new Map<string, number>();
  private cachedSelectedRowsKey = '';
  private cachedSelectedRowsSource: readonly DisplayRecord[] | null = null;
  private cachedSelectedRows: DisplayRecord[] = [];
  private cachedFilteredSource: Record<string, unknown>[] | null = null;
  private cachedFilteredText = '';
  private cachedFilteredEntityId = '';
  private cachedFilteredResult: Record<string, unknown>[] = [];
  private cachedAggSig = '';
  private cachedCardAggregates: ViewGridAggregate[] = [];
  private cachedColumnAggregates: ViewGridAggregate[] = [];
  private filterInput$ = new Subject<string>();

  /** Track if this is the first load (vs. load more) */
  private isInitialLoad: boolean = true;

  constructor(private cdr: ChangeDetectorRef, private ngZone: NgZone, private elementRef: ElementRef<HTMLElement>) {
    super();
    RegisterAgentComponent(ViewerAgent(this, () => this.ProviderToUse?.CurrentUser ?? null));
  }

  /** IntersectionObserver used to detect when this viewer is re-attached/re-shown (Explorer caches +
   *  reattaches resource components without firing Angular lifecycle hooks). See {@link ngAfterViewInit}. */
  private _visibilityObserver: IntersectionObserver | null = null;
  private _wasVisible = false;

  // ========================================
  // PUBLIC METHODS
  // ========================================

  /**
   * Hook retained for hosts (e.g. the workspace) that call this before switching views/entities.
   * View-type-specific persistence (e.g. a grid's live column/sort state) is now owned by the
   * mounted plug-in renderer, so the container has nothing to flush — this is a no-op.
   */
  public EnsurePendingChangesSaved(): void {
    // no-op: plug-in renderers own their own pending-state persistence
  }

  // ========================================
  // COMPUTED PROPERTIES
  // ========================================

  /**
   * Get the effective entity - uses entity input if provided, otherwise derives from viewEntity
   * This allows callers to provide just a viewEntity without explicitly setting the entity input.
   * Uses fallback resolution when ViewEntityInfo is not available.
   */
  get EffectiveEntity(): EntityInfo | null {
    if (this.Entity) {
      return this.Entity;
    }
    // Auto-derive from viewEntity if available
    if (this.ViewEntity) {
      return this.getEntityInfoFromViewEntity(this.ViewEntity);
    }
    return null;
  }

  /** Title shown in the "no records" empty state — varies with the active filter. */
  get NoRecordsTitle(): string {
    if (this.DebouncedFilterText) {
      return 'No matching records';
    }
    // Prefer the entity's business-friendly plural ("No Contacts to display") over the generic
    // "No records found" so the empty state speaks the user's own domain language. Same wording
    // as the grid and cards plug-ins so the copy does not shift between view types.
    // Falls back to "records" when no entity is in scope.
    const plural = this.EffectiveEntity?.DisplayNamePlural;
    return plural ? `No ${plural} to display` : 'No records found';
  }

  /** True when the "no records" empty state is the result of an active filter. */
  get IsNoRecordsFiltered(): boolean {
    return !!this.DebouncedFilterText;
  }

  /**
   * Gets EntityInfo from a ViewEntity with multiple fallback strategies.
   * Priority: 1) ViewEntityInfo property (set by Load)
   *           2) Entity name lookup (virtual field)
   *           3) EntityID lookup
   * Returns null if entity cannot be determined.
   */
  private getEntityInfoFromViewEntity(viewEntity: MJUserViewEntityExtended): EntityInfo | null {
    // First try: ViewEntityInfo is the preferred source (set by MJUserViewEntityExtended.Load)
    if (viewEntity.ViewEntityInfo) {
      return viewEntity.ViewEntityInfo;
    }

    const md = this.ProviderToUse;

    // Second try: Look up by Entity name (virtual field that returns entity name)
    if (viewEntity.Entity) {
      const entityByName = md.Entities.find(e => e.Name === viewEntity.Entity);
      if (entityByName) {
        return entityByName;
      }
    }

    // Third try: Look up by EntityID
    if (viewEntity.EntityID) {
      const entityById = md.Entities.find(e => UUIDsEqual(e.ID, viewEntity.EntityID));
      if (entityById) {
        return entityById;
      }
    }

    console.warn(`[EntityViewer] Could not determine entity for view "${viewEntity.Name}" (ID: ${viewEntity.ID})`);
    return null;
  }

  /**
   * Get the effective filter text (external or internal)
   */
  get EffectiveFilterText(): string {
    return this.FilterText ?? this.InternalFilterText;
  }

  /**
   * Get the effective sort state (external or internal)
   */
  get EffectiveSortState(): SortState | null {
    return this.SortState ?? this.InternalSortState;
  }

  /**
   * Get merged configuration with defaults
   */
  get EffectiveConfig(): Required<EntityViewerConfig> {
    return ResolveViewerConfig(this.Config);
  }

  /**
   * Get the records to display (external or internal)
   */
  get DisplayRecords(): Record<string, unknown>[] {
    return this.Records ?? this.InternalRecords;
  }

  /**
   * Get filtered records - when using server-side filtering, records are already filtered
   * When using client-side filtering, apply filter locally
   */
  get FilteredRecords(): Record<string, unknown>[] {
    const records = this.DisplayRecords;

    // If server-side filtering is enabled, records are already filtered
    if (this.EffectiveConfig.serverSideFiltering) {
      return records;
    }

    // Client-side filtering fallback (memoized on records ref + filter text + entity ID so child bindings stay referentially stable)
    const filterText = this.DebouncedFilterText?.trim().toLowerCase() ?? '';
    if (!filterText || !this.Entity) {
      if (this.HiddenFieldMatches.size > 0) {
        this.HiddenFieldMatches.clear();
        this.cachedFilteredSource = null;
      }
      return records;
    }
    if (
      records === this.cachedFilteredSource &&
      filterText === this.cachedFilteredText &&
      UUIDsEqual(this.Entity.ID, this.cachedFilteredEntityId)
    ) {
      return this.cachedFilteredResult;
    }

    this.HiddenFieldMatches.clear();
    const visibleFields = this.getVisibleFieldNames();
    const filtered = records.filter(record => {
      const matchResult = this.recordMatchesFilter(record, filterText, visibleFields);
      if (matchResult.matches && matchResult.matchedField && !matchResult.matchedInVisibleField) {
        const recordKey = BuildPkString(record, this.Entity!);
        this.HiddenFieldMatches.set(recordKey, matchResult.matchedField);
      }
      return matchResult.matches;
    });
    this.cachedFilteredSource = records;
    this.cachedFilteredText = filterText;
    this.cachedFilteredEntityId = this.Entity.ID;
    this.cachedFilteredResult = filtered;
    return filtered;
  }

  /**
   * Check if a record matches the filter text (client-side)
   */
  private recordMatchesFilter(
    record: Record<string, unknown>,
    filterText: string,
    visibleFields: Set<string>
  ): { matches: boolean; matchedField: string | null; matchedInVisibleField: boolean } {
    if (!this.Entity) return { matches: true, matchedField: null, matchedInVisibleField: false };

    let matchedField: string | null = null;
    let matchedInVisibleField = false;

    for (const field of this.Entity.Fields) {
      if (!this.shouldSearchField(field)) continue;

      const value = record[field.Name];
      if (value == null) continue;

      const stringValue = String(value).toLowerCase();
      if (this.matchesSearchTerm(stringValue, filterText)) {
        matchedField = field.Name;
        if (visibleFields.has(field.Name)) {
          matchedInVisibleField = true;
          break;
        }
      }
    }

    return {
      matches: matchedField !== null,
      matchedField,
      matchedInVisibleField
    };
  }

  /**
   * Determine if a field should be included in search
   */
  private shouldSearchField(field: EntityFieldInfo): boolean {
    if (field.Name.startsWith('__mj_')) return false;
    if (field.TSType === 'Date') return false;
    if (field.SQLFullType?.trim().toLowerCase() === 'uniqueidentifier') return false;
    return true;
  }

  /**
   * Check if a value matches the search term (supports SQL-style % wildcards)
   */
  private matchesSearchTerm(value: string, searchTerm: string): boolean {
    if (!searchTerm.includes('%')) {
      return value.includes(searchTerm);
    }

    const fragments = searchTerm.split('%').filter(s => s.length > 0);
    if (fragments.length === 0) return true;

    let searchStartIndex = 0;
    for (const fragment of fragments) {
      const foundIndex = value.indexOf(fragment, searchStartIndex);
      if (foundIndex === -1) return false;
      searchStartIndex = foundIndex + fragment.length;
    }
    return true;
  }

  /**
   * Get set of field names that are visible in the current view
   */
  private getVisibleFieldNames(): Set<string> {
    const visible = new Set<string>();
    if (!this.Entity) return visible;

    for (const field of this.Entity.Fields) {
      if (field.DefaultInView === true) {
        visible.add(field.Name);
      }
    }

    if (this.Entity.NameField) {
      visible.add(this.Entity.NameField.Name);
    }

    return visible;
  }

  /**
   * Check if a record matched on a hidden field
   */
  public HasHiddenFieldMatch(record: Record<string, unknown>): boolean {
    if (!this.DebouncedFilterText || !this.Entity) return false;
    return this.HiddenFieldMatches.has(BuildPkString(record, this.Entity));
  }

  /**
   * Get the name of the hidden field that matched for display
   */
  public GetHiddenMatchFieldName(record: Record<string, unknown>): string {
    if (!this.Entity) return '';
    const fieldName = this.HiddenFieldMatches.get(BuildPkString(record, this.Entity));
    if (!fieldName || !this.Entity) return '';
    const field = this.Entity.Fields.find(f => f.Name === fieldName);
    return field ? field.DisplayNameOrName : fieldName;
  }

  // ========================================
  // LIFECYCLE HOOKS
  // ========================================

  ngOnInit(): void {
    this.applyConfig();
    this.setupFilterDebounce();

    // Initialize debounced filter from external filter text if provided
    if (this.FilterText !== null) {
      this.DebouncedFilterText = this.FilterText;
    }

    // Initialize sort state from config
    if (this.EffectiveConfig.defaultSortField) {
      this.InternalSortState = {
        field: this.EffectiveConfig.defaultSortField,
        direction: this.EffectiveConfig.defaultSortDirection ?? 'asc'
      };
    }

    // Mark as initialized - setters will now trigger data loading
    this._initialized = true;

    // Load the view-type registry and source the available-modes list from it.
    // Set IsResolvingViewType synchronously before the first template check so frame 1 shows
    // the loading state instead of flashing a fallback Grid before Chart/Kanban/Pivot resolves.
    this.IsResolvingViewType = true;
    this._viewTypesResolutionPromise = this.ensureViewTypesLoaded();

    // If viewEntity was set before initialization, extract its sort state now.
    // The viewEntity setter skips this when _initialized is false.
    if (this._viewEntity) {
      this.applySortStateFromView(this._viewEntity);
    }

    // If entity was set before initialization, load data now.
    // Use deferReload so all inputs and initial view-type resolution settle before the first RunView.
    if (this._entity && !this._records) {
      this.deferReload();
    }
  }

  /**
   * Defers a data reload to a microtask so that all Angular input bindings
   * (entity, viewEntity, gridState, etc.) complete before we fire a RunView.
   * Multiple calls within the same change detection cycle collapse into one load.
   */
  private deferReload(): void {
    if (this._reloadDeferred) {
      return; // already queued for this microtask
    }
    this._reloadDeferred = true;
    Promise.resolve().then(async () => {
      // Await initial view-type resolution so the very first RunView already knows
      // the active descriptor's RequiresAllRecords & field requirements (eliminates
      // the Chart/Pivot paged-then-loadAll double-fetch waterfall).
      try {
        while (this._viewLoadPromise) {
          await this._viewLoadPromise;
        }
        if (this._viewTypesResolutionPromise) {
          await this._viewTypesResolutionPromise;
        }
      } catch (err) {
        LogError(`EntityViewer: error while resolving view before data load: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        // Always clear BEFORE awaiting LoadData() so any view switch or retry can never deadlock.
        this._reloadDeferred = false;
      }
      if (this._initialized && this._entity && !this._records) {
        await this.LoadData();
      }
    });
  }

  ngAfterViewInit(): void {
    // CRITICAL: the active view type is selected during ngOnInit (Entity setter → refreshAvailableViewTypes
    // → applyViewTypeSelection → selectDynamicRenderer), but `dynamicViewHost` is a NON-static @ViewChild
    // that only resolves now (ngAfterViewInit). So that earlier selectDynamicRenderer() returned early
    // (host undefined) and never created the renderer — leaving a stale ActiveDynamicOption with no
    // mounted ref (symptom: "171 records" header but an empty grid, pushInputs SKIPPED ref=null). Now
    // that the host exists, mount the active renderer if it hasn't been.
    if (this.ActiveDynamicOption && !this.dynamicRendererRef && this.dynamicViewHost && !this.IsResolvingViewType) {
      this.syncDataViewerState(this.ActiveDynamicOption);
      if (!this.UseDataViewerHost) {
        this.selectDynamicRenderer(this.ActiveDynamicOption);
      }
    }

    // Detect re-attach: Explorer caches resource components and detaches/re-attaches their VIEW
    // without firing ngOnInit/ngOnDestroy. When the dashboard tab is re-focused, this viewer's host
    // re-enters the DOM/viewport — but the mounted plug-in (e.g. AG Grid) was rendered while detached
    // and may show an empty body even though the data is still loaded. An IntersectionObserver gives
    // us a reliable "became visible again" signal with no lifecycle hook.
    if (typeof IntersectionObserver !== 'undefined' && this.elementRef?.nativeElement) {
      this.ngZone.runOutsideAngular(() => {
        this._visibilityObserver = new IntersectionObserver((entries) => {
          const visible = entries.some(e => e.isIntersecting);
          if (visible && !this._wasVisible) {
            this._wasVisible = true;
            this.ngZone.run(() => this.onViewerReattached());
          } else if (!visible) {
            this._wasVisible = false;
          }
        });
        this._visibilityObserver.observe(this.elementRef.nativeElement);
      });
    }
  }

  /**
   * Called when the viewer becomes visible again after being detached (cached-tab reattach). Mounts
   * the active plug-in if it was never created (host wasn't ready at selection time), or re-pushes the
   * current inputs so a host-fed grid re-renders its rows (the "N records in header but empty grid on
   * return" symptom).
   */
  private onViewerReattached(): void {
    const active = this.ActiveDynamicOption;
    if (active && !this.dynamicRendererRef && this.dynamicViewHost) {
      // Active view type selected but never mounted (host wasn't ready at selection time) — mount now.
      this.syncDataViewerState(active);
      if (!this.UseDataViewerHost) {
        this.selectDynamicRenderer(active);
      }
    } else if (active && this.UseDataViewerHost) {
      this.syncDataViewerState(active);
      this.DataViewer?.Refresh();
    } else if (active && this.dynamicRendererRef && !this.UseDataViewerHost) {
      // Re-assert visibility (force display:block) + re-push inputs so the mounted renderer re-renders.
      this.setRendererVisible(this.dynamicRendererRef, true);
      this.pushDynamicRendererInputs();
      this.dynamicRendererRef.changeDetectorRef.detectChanges();
    }
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    this._visibilityObserver?.disconnect();
    this._visibilityObserver = null;
    this.clearDynamicRendererCache();
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ========================================
  // CONFIGURATION
  // ========================================

  /**
   * Extracts sort state from a view entity, checking ViewSortInfo first then
   * falling back to GridState.sortSettings. Resets internalSortState if the
   * view has no sort defined (prevents stale sort from a previous view).
   */
  private applySortStateFromView(view: MJUserViewEntityExtended | null): void {
    // Always clear any programmatic SortState (e.g. from Just Ask ApplySort on the previous view)
    // so it never leaks into EffectiveSortState when switching to Default or another view.
    this._sortState = null;

    if (!view) {
      this.InternalSortState = null;
      return;
    }

    // Priority 1: SortState column (via ViewSortInfo)
    const viewSortInfo = view.ViewSortInfo;
    if (viewSortInfo && viewSortInfo.length > 0) {
      this.InternalSortState = {
        field: viewSortInfo[0].field,
        direction: viewSortInfo[0].direction?.toLowerCase() === 'desc' ? 'desc' : 'asc'
      };
      return;
    }

    // Priority 2: GridState.sortSettings (sort may only be stored here)
    if (view.GridState) {
      const gridState = view.GridStateObject;
      if (gridState?.sortSettings && gridState.sortSettings.length > 0) {
        const firstSort = gridState.sortSettings[0];
        this.InternalSortState = {
          field: firstSort.field,
          direction: firstSort.dir === 'desc' ? 'desc' : 'asc'
        };
        return;
      }
    }

    // No sort defined — reset to prevent stale sort from previous view
    this.InternalSortState = null;
  }

  private applyConfig(): void {
    const config = this.EffectiveConfig;
    this.Pagination.pageSize = config.pageSize;
  }

  private setupFilterDebounce(): void {
    this.filterInput$
      .pipe(
        debounceTime(this.EffectiveConfig.filterDebounceMs),
        distinctUntilChanged(),
        takeUntil(this.destroy$)
      )
      .subscribe(filterText => {
        const oldFilter = this.DebouncedFilterText;
        this.DebouncedFilterText = filterText;
        this.FilterTextChange.emit(filterText);

        // If server-side filtering and filter changed, reload from page 1
        // Keep existing records visible during refresh for better UX
        if (this.EffectiveConfig.serverSideFiltering && filterText !== oldFilter && !this.Records) {
          this.resetPaginationState(false);
          this.LoadData();
        } else {
          this.updateFilteredCount();
          if (!this.EffectiveConfig.serverSideFiltering && filterText !== oldFilter && !this.Records) {
            this.refreshIfRequiredFieldsChanged();
          }
        }
        this.pushDynamicRendererInputs();   // client-side filter changed — refresh a mounted plug-in
        this.cdr.detectChanges();
      });
  }

  /**
   * Update the filtered record count and emit event
   */
  private updateFilteredCount(): void {
    const newCount = this.FilteredRecords.length;
    if (this.FilteredRecordCount !== newCount) {
      this.FilteredRecordCount = newCount;
      this.FilteredCountChanged.emit({
        filteredCount: newCount,
        totalCount: this.TotalRecordCount
      });
    }
  }

  /**
   * Reset pagination state for a fresh load.
   * When clearRecords is true (default), clears all record data - use for entity switches.
   * When clearRecords is false, keeps existing records visible during refresh - use for sort/filter changes.
   */
  private resetPaginationState(clearRecords: boolean = true): void {
    this.Pagination = {
      currentPage: 0,
      pageSize: this.EffectiveConfig.pageSize,
      totalRecords: clearRecords ? 0 : this.Pagination.totalRecords,
      hasMore: false,
      isLoading: false
    };
    if (clearRecords) {
      this.InternalRecords = [];
      this.TotalRecordCount = 0;
      this.FilteredRecordCount = 0;
    }
    ResetViewerQueryCursorState(this.queryCursorState, clearRecords);
    this.isInitialLoad = true;
  }

  // ========================================
  // DATA LOADING
  // ========================================

  // Sequence counter for tracking load requests and detecting stale responses
  private _loadSequence = 0;
  // Flag: a reload was requested while a load was already in progress
  private _pendingReload = false;
  // Whether that pending reload preserves the active pagination state (explicit page
  // navigation, page-size override, or in-place refresh) rather than resetting to page 1.
  private _pendingReloadKeepsPage = false;

  /** Fetch the full export shape. Preserve the grid's loaded-page fallback for export callers. */
  public FetchAllRowsForExport = async (): Promise<ViewingRecord[]> => {
    const entity = this.EffectiveEntity;
    if (entity) {
      try {
        const result = await this.fetchMatchingRows(entity);
        this.warnIfCapped(result);
        return result.Results;
      } catch {
        // Export can still use the loaded page. List membership must never use this fallback.
      }
    }
    return this.InternalRecords;
  };

  /** The built-in list dialog only needs each compact key and an optional readable display name. */
  private readonly fetchAllRowsForList = async (project: boolean): Promise<ViewingRecord[]> => {
    const entity = this.EffectiveEntity;
    if (!entity) {
      return [];
    }
    const provider = this.ProviderToUse;
    const userID = provider.CurrentUser?.ID;
    const view = this.ViewEntity;
    const sequence = this._loadSequence;
    const fields = this.listFields(entity);
    const result = await this.fetchMatchingRows(entity, project ? fields : undefined);

    // A late result must not open a dialog in a different provider, user or view.
    if (provider !== this.ProviderToUse || !UUIDsEqual(userID, provider.CurrentUser?.ID) ||
        entity !== this.EffectiveEntity || view !== this.ViewEntity || sequence !== this._loadSequence) {
      return [];
    }
    const rows = result.Results;
    const cap = EntityViewerComponent.EXPORT_MAX_RECORDS;
    // A lower bound can also indicate a mid-scan error. Even a full page at the cap
    // cannot tell us the size of the selection or whether the scan completed.
    if (result.TotalRowCountIsLowerBound || rows.length < Math.min(result.TotalRowCount ?? 0, cap)) {
      throw new Error('The provider returned only a partial list of matching records.');
    }
    const keys = entity.PrimaryKeys;
    if (rows.some(row => keys.some(key => row[key.Name] == null || row[key.Name] === ''))) {
      throw new Error('List results contain an incomplete primary key.');
    }
    if (rows.length > cap) {
      MJNotificationService.Instance?.CreateSimpleNotification(
        `This operation is limited to the first ${cap.toLocaleString()} matching records. Narrow the view with a filter to include the rest.`,
        'warning', 6000
      );
      return rows.slice(0, cap);
    }
    this.warnIfCapped(result);
    return rows;
  };

  private listFields(entity: EntityInfo): string[] {
    const user = this.ProviderToUse.CurrentUser;
    const keys = entity.PrimaryKeys;
    if (!keys.length || keys.some(key => !entity.IsFieldReadableByUser(key.Name, user))) {
      throw new Error('List membership requires a readable primary key.');
    }
    const fields = new Set(keys.map(key => key.Name));
    const name = entity.NameField;
    if (name && !name.IsBinaryFieldType && entity.IsFieldReadableByUser(name.Name, user)) {
      fields.add(name.Name);
    }
    return [...fields];
  }

  /** Keep the same target, search, order and ceiling for both full-set operations. */
  private async fetchMatchingRows(entity: EntityInfo, fields?: string[]): Promise<RunViewResult<ViewingRecord>> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const routing = this.resolveFilterRouting();
    const result = await rv.RunView<ViewingRecord>({
      ...this.BuildViewTargetParams(entity),
      // Property and runtime-compiled views supply full Fields in the target. Override those last.
      // BypassCache reaches the server through GraphQL. Avoid caching a wide copy of this one-off read.
      ...(fields ? { Fields: fields, BypassCache: true } : {}),
      ResultType: 'simple',
      // Stay within MaxViewRows (100,000); detect overflow via TotalRowCount > EXPORT_MAX_RECORDS.
      MaxRows: EntityViewerComponent.EXPORT_MAX_RECORDS,
      StartRow: 0,
      OrderBy: this.resolveOrderBy(),
      UserSearchString: this.EffectiveConfig.serverSideFiltering && (!this.ViewEntity?.SmartFilterEnabled || routing.replaceViewWhereClause)
        ? this.DebouncedFilterText || undefined
        : undefined
    });
    if (!result.Success) {
      throw new Error(result.ErrorMessage || 'Unable to load matching records.');
    }
    return result;
  }

  private warnIfCapped(result: RunViewResult<ViewingRecord>): void {
    if ((result.TotalRowCount ?? 0) > EntityViewerComponent.EXPORT_MAX_RECORDS) {
      MJNotificationService.Instance?.CreateSimpleNotification(
        `This operation is limited to the first ${EntityViewerComponent.EXPORT_MAX_RECORDS.toLocaleString()} of ` +
        `${(result.TotalRowCount ?? 0).toLocaleString()} matching records. Narrow the view with a filter to include the rest.`,
        'warning',
        6000
      );
    }
  }

  private resolveOrderBy(): string | undefined {
    const sort = this.EffectiveSortState;
    if (this.EffectiveConfig.serverSideSorting && sort?.field && sort.direction) {
      return `${sort.field} ${sort.direction.toUpperCase()}`;
    }
    if (this.ViewEntity?.OrderByClause) {
      return this.ViewEntity.OrderByClause;
    }
    return this.GridState?.sortSettings?.length
      ? this.GridState.sortSettings.map(s => `${s.field} ${(s.dir || 'asc').toUpperCase()}`).join(', ')
      : undefined;
  }

  /**
   * The params that aim a run at this view's rows. A view with properties runs by its ID, with
   * {@link Properties}, so the server applies the view's own filter and every property, including
   * those only it may set. Every other view keeps the dynamic run it has always had: the entity
   * plus the view's WhereClause as ExtraFilter.
   */
  private resolveFilterRouting(): {
    draftFiltersEmpty: boolean;
    replaceViewWhereClause: boolean;
    hasDraftChanges: boolean;
    effectiveExtraFilter: string | PlatformSQL | undefined;
  } {
    const view = this._viewEntity;
    const isPathB = Boolean(view && (this.ViewHasProperties || view.CustomWhereClause || view.SmartFilterEnabled));
    const draftFiltersEmpty =
      this._overrideFilterState !== undefined &&
      !(this._overrideFilterState?.filters && this._overrideFilterState.filters.length > 0);
    const replaceViewWhereClause =
      this._replaceViewWhereClause ||
      this._overrideWhereClause !== undefined ||
      (draftFiltersEmpty && !isPathB);
    const hasDraftChanges = this._overrideFilterState !== undefined || replaceViewWhereClause;

    const overrideClause = this._overrideWhereClause?.trim() || undefined;
    const additiveClause: string | PlatformSQL | undefined =
      typeof this._extraFilter === 'string'
        ? (this._extraFilter.trim() || undefined)
        : this._extraFilter && IsPlatformSQL(this._extraFilter)
          ? this._extraFilter
          : undefined;
    let effectiveExtraFilter: string | PlatformSQL | undefined;
    if (replaceViewWhereClause) {
      if (overrideClause && additiveClause) {
        if (IsPlatformSQL(additiveClause)) {
          effectiveExtraFilter = {
            default: `(${overrideClause}) AND (${additiveClause.default})`,
            ...(additiveClause.sqlserver ? { sqlserver: `(${overrideClause}) AND (${additiveClause.sqlserver})` } : {}),
            ...(additiveClause.postgresql ? { postgresql: `(${overrideClause}) AND (${additiveClause.postgresql})` } : {}),
          };
        } else {
          effectiveExtraFilter = `(${overrideClause}) AND (${additiveClause})`;
        }
      } else {
        effectiveExtraFilter = overrideClause ?? additiveClause;
      }
    } else {
      effectiveExtraFilter = additiveClause;
    }

    return {
      draftFiltersEmpty,
      replaceViewWhereClause,
      hasDraftChanges,
      effectiveExtraFilter,
    };
  }

  public BuildViewTargetParams(entity: EntityInfo): RunViewParams {
    const view = this._viewEntity;
    const altBaseView = this.EffectiveAlternateBaseView || undefined;
    const routing = this.resolveFilterRouting();

    const plan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      User: this.ProviderToUse?.CurrentUser ?? null,
      ViewEntity: view,
      Properties: this._properties,
      AlternateBaseView: altBaseView,
      DraftFilter: routing.draftFiltersEmpty ? null : this._overrideFilterState,
      ExtraFilter: routing.effectiveExtraFilter,
      ReplaceViewWhereClause: routing.replaceViewWhereClause,
      HasDraftChanges: routing.hasDraftChanges,
    });
    const planned = plan.DataParams;
    const needsFullFields = Boolean(planned.ViewID && (this.ViewHasProperties || this.ViewRequiresRuntimeFilterCompilation));
    return {
      EntityName: entity.Name,
      ...(planned.ViewID ? { ViewID: planned.ViewID, ViewEntity: planned.ViewEntity } : {}),
      ...(planned.Properties ? { Properties: planned.Properties } : {}),
      ...(planned.Filter ? { Filter: planned.Filter } : {}),
      ...(planned.ExtraFilter ? { ExtraFilter: planned.ExtraFilter } : {}),
      ...(planned.AlternateBaseView ? { AlternateBaseView: planned.AlternateBaseView } : {}),
      // A stored view returns only its saved columns; ask for what the dynamic run returns, so
      // every view type and the export get the same columns either way.
      ...(needsFullFields ? { Fields: entity.Fields.filter(f => !f.IsBinaryFieldType).map(f => f.Name) } : {}),
    };
  }

  /**
   * Load data for the current entity with server-side filtering/sorting/pagination
   */
  public async LoadData(options?: { keepPage?: boolean }): Promise<void> {
    // Even a cleared entity invalidates an outstanding request for its old page.
    const loadId = ++this._loadSequence;
    const entity = this.EffectiveEntity;
    if (!entity) {
      this.clearFailedLoad('No entity selected.');
      return;
    }

    // If a load is already in progress, set a flag so we reload once the current
    // load completes. We can't use deferReload() here because the microtask would
    // fire while isLoading is still true, causing an infinite loop.
    if (this.IsLoading) {
      this._pendingReload = true;
      this._pendingReloadKeepsPage = options?.keepPage === true;
      return;
    }

    this.IsLoading = true;
    this.Pagination.isLoading = true;
    this.DataLoadStarted.emit();
    this.LoadingMessage = `Loading ${entity.Name}...`;
    this.cdr.detectChanges();

    const startTime = Date.now();
    const config = this.EffectiveConfig;

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);

      const orderBy = this.resolveOrderBy();
      const view = this._viewEntity;
      const routing = this.resolveFilterRouting();
      const userSearchString = config.serverSideFiltering && (!this.ViewEntity?.SmartFilterEnabled || routing.replaceViewWhereClause)
        ? this.DebouncedFilterText || undefined
        : undefined;
      const resolvedGridState = this.resolveCanonicalGridState(
        this.ActiveDynamicOption ? this.resolveStoredConfigForOption(this.ActiveDynamicOption) : {}
      );
      const activeRendererConfig = this.ActiveDynamicOption
        ? this.effectiveRendererConfig(this.ActiveDynamicOption)
        : undefined;

      const effectiveLoadAll = this._loadAllRecords || this.ActiveDynamicOption?.descriptor?.RequiresAllRecords === true;
      const planned = PlanEntityViewerQuery({
        EntityInfo: entity,
        User: this.ProviderToUse?.CurrentUser ?? null,
        ViewEntity: view,
        Properties: this._properties,
        AlternateBaseView: this.EffectiveAlternateBaseView || null,
        GridState: resolvedGridState,
        ActiveRenderer: this.dynamicRendererRef?.instance ?? null,
        ActiveDescriptor: this.ActiveDynamicOption?.descriptor ?? null,
        ActiveViewTypeConfig: activeRendererConfig,
        DisplayConfig: this.CanonicalDisplayConfig ?? null,
        ActiveViewTypeKey: this.ActiveViewTypeKey || null,
        ActiveViewTypeId: this.ActiveDynamicOption?.viewTypeId ?? null,
        DraftFilter: routing.draftFiltersEmpty ? null : this._overrideFilterState,
        ExtraFilter: routing.effectiveExtraFilter,
        ReplaceViewWhereClause: routing.replaceViewWhereClause,
        HasDraftChanges: routing.hasDraftChanges,
        UserSearchString: userSearchString,
        ClientSearchActive: config.serverSideFiltering === false && Boolean(this.DebouncedFilterText?.trim()),
        OrderBy: orderBy,
        PageIndex: this.Pagination.currentPage,
        PageSize: this.Pagination.pageSize || config.pageSize,
        LoadAll: effectiveLoadAll,
        LoadAllMaxRows: EntityViewerComponent.LOAD_ALL_MAX_RECORDS,
        State: this.queryCursorState,
      });

      const isGridActive = this.UseDataViewerHost && this.DataViewerActiveViewType === 'Grid';
      const activeAggExpressions = isGridActive
        ? (resolvedGridState?.aggregates?.expressions ?? []).filter((a) => a.enabled !== false && Boolean(a.expression?.trim()))
        : [];
      if (activeAggExpressions.length > 0) {
        planned.DataParams.Aggregates = activeAggExpressions.map((a) => ({
          expression: a.expression,
          alias: a.id || a.expression,
        }));
        this.IsLoadingAggregates = true;
      } else {
        this.AggregateValues = new Map();
        this.IsLoadingAggregates = false;
      }

      const batchParams = planned.CountParams
        ? [planned.DataParams, planned.CountParams]
        : [planned.DataParams];
      const runViewResults = await rv.RunViews<EntityViewerComponent['InternalRecords'][number]>(batchParams);
      const result = runViewResults[0];
      const countResult = runViewResults.length > 1 ? runViewResults[1] : undefined;

      // Check if this load is still the current one (detect stale responses)
      if (loadId !== this._loadSequence || this.isDestroyed) {
        return;
      }

      this.ViewRunError = !result.Success && planned.DataParams.ViewID ? result.ErrorMessage || 'The view could not be run.' : null;
      if (result.Success) {
        const total = countResult?.Success && countResult.TotalRowCount != null
          ? countResult.TotalRowCount
          : planned.Plan.ReusedCachedCount && this.queryCursorState.CachedTotalRowCount != null
            ? this.queryCursorState.CachedTotalRowCount
            : result.TotalRowCount ?? 0;
        RecordEntityViewerLoadOutcome(this.queryCursorState, {
          EntityInfo: entity,
          Planned: planned,
          OrderBy: orderBy,
          PageIndex: this.Pagination.currentPage,
          LoadAll: effectiveLoadAll,
          Records: result.Results,
          TotalRowCount: total,
        });
        if (!effectiveLoadAll && this.queueLastPageIfPastEnd(total)) {
          return;
        }

        // Always replace records (page-based navigation, not accumulation)
        this.InternalRecords = result.Results;
        this.TotalRecordCount = total;
        this.FilteredRecordCount = this.InternalRecords.length;
        if (result.AggregateResults && result.AggregateResults.length > 0) {
          const nextAggs = new Map<string, AggregateValue>();
          for (const aggRes of result.AggregateResults) {
            const key = aggRes.alias || aggRes.expression;
            if (key) {
              nextAggs.set(key, aggRes.value ?? null);
            }
          }
          this.AggregateValues = nextAggs;
        }
        this.IsLoadingAggregates = false;

        // Update pagination state
        this.Pagination.totalRecords = total;
        this.Pagination.hasMore = false; // No longer used with page-based paging

        // If an in-place refresh landed past the end because rows were filtered/deleted/bulk-edited out,
        // clamp to the last valid page and reload that page instead of emitting an empty flash.
        let clampingEmptyPage = false;
        if (this.Pagination.currentPage > 0 && this.InternalRecords.length === 0 && total > 0) {
          const maxPage = Math.max(0, Math.ceil(total / Math.max(1, this.Pagination.pageSize)) - 1);
          if (this.Pagination.currentPage > maxPage) {
            this.Pagination.currentPage = maxPage;
            this._pendingReload = true;
            this._pendingReloadKeepsPage = true;
            clampingEmptyPage = true;
          }
        }

        if (!clampingEmptyPage) {
          this.DataLoaded.emit({
            totalRowCount: total,
            loadedRowCount: this.InternalRecords.length,
            loadTime: Date.now() - startTime,
            records: this.InternalRecords
          });

          this.FilteredCountChanged.emit({
            filteredCount: this.InternalRecords.length,
            totalCount: total
          });
        }
      } else {
        this.clearFailedLoad(result.ErrorMessage || 'The view could not be run.');
        if (result.ErrorMessage) {
          LogError(`[EntityViewer] Failed to load data for "${entity.Name}": ${result.ErrorMessage}`);
          MJNotificationService.Instance?.CreateSimpleNotification(result.ErrorMessage, 'error', 5000);
        }
      }
    } catch (error) {
      if (loadId !== this._loadSequence || this.isDestroyed) return;
      const errMsg = error instanceof Error ? error.message : String(error);
      this.ViewRunError = this.ViewHasProperties ? errMsg : null;
      this.clearFailedLoad(errMsg);
      LogError(`[EntityViewer] Exception loading data for "${entity.Name}": ${errMsg}`);
    } finally {
      // Use ngZone.run() to ensure state changes trigger change detection.
      // With es2022 native async/await + zone.js 0.16, the await resumes
      // outside Angular's zone, so detectChanges() alone may not flush properly.
      this.ngZone.run(() => {
        if (this.isDestroyed) return;
        this.IsLoading = false;
        this.IsLoadingAggregates = false;
        this.Pagination.isLoading = false;
        this.isInitialLoad = false;
        this.pushDynamicRendererInputs();   // keep a mounted plug-in renderer in sync with new data
        this.cdr.detectChanges();
      });

      // If a reload was requested while we were loading, trigger it now.
      // isLoading is false at this point so loadData() won't re-enter the pending path.
      if (!this.isDestroyed && this._pendingReload) {
        const keepPage = this._pendingReloadKeepsPage;
        this._pendingReload = false;
        this._pendingReloadKeepsPage = false;
        if (!keepPage) this.resetPaginationState();
        this.LoadData();
      }
    }
  }

  private clearFailedLoad(message: string): void {
    this.InternalRecords = [];
    this.TotalRecordCount = 0;
    this.FilteredRecordCount = 0;
    this.Pagination.totalRecords = 0;
    this.DataLoadError.emit(new Error(message));
  }

  /**
   * When the current page is past the end of a non-empty result, moves to the last page and queues its load.
   * Returns true when a load was queued.
   */
  private queueLastPageIfPastEnd(total: number): boolean {
    const pageSize = this.Pagination.pageSize;
    if (total <= 0 || pageSize <= 0) {
      return false;
    }
    const lastPage = Math.ceil(total / pageSize) - 1;
    if (this.Pagination.currentPage <= lastPage) {
      return false;
    }
    this.Pagination.currentPage = lastPage;
    this._pendingReload = true;
    this._pendingReloadKeepsPage = true;
    return true;
  }

  /**
   * Handle page change from PaginationComponent
   */
  public OnPageChange(event: PageChangeEvent): void {
    this.Pagination.currentPage = event.PageNumber - 1; // Convert 1-based to 0-based
    if (event.PageSize != null && Number.isFinite(event.PageSize) && event.PageSize > 0) {
      const nextSize = Math.floor(event.PageSize);
      if (nextSize !== this.Pagination.pageSize) {
        this.Pagination.pageSize = nextSize;
        this.queryCursorState.PageTailKeys.clear();
      }
    }
    this.isInitialLoad = true; // Treat page navigation as a fresh load for loading state
    this.LoadData({ keepPage: true });
  }

  /**
   * Refresh data from server. Resets to page 1 by default; pass `{ PreservePage: true }`
   * (or call {@link RefreshInPlace}) to reload the current page in place (e.g. after Bulk Edit).
   */
  public Refresh(options?: { PreservePage?: boolean }): void {
    if (options?.PreservePage) {
      this.RefreshInPlace();
      return;
    }
    if (!this.Records) {
      this.resetPaginationState(false);
      this.LoadData();
    }
  }

  /**
   * Re-loads the page the user is on, with the same sort and filters, keeping the rows visible
   * meanwhile. For refreshes the user didn't ask for (another tab or the server changed rows):
   * unlike {@link Refresh}, it doesn't send them back to page 1.
   */
  public RefreshInPlace(): void {
    if (this.Records) return;
    if (this.IsLoading) {
      // Reload when the current load finishes, still on this page (unless another reload also waits).
      if (!this._pendingReload) this._pendingReloadKeepsPage = true;
      this._pendingReload = true;
      return;
    }
    this.LoadData();
  }

  // ========================================
  // PROGRAMMATIC GRID CONTROL (agent / external driver)
  // ========================================
  // These thin, public methods expose the same pagination/sort the user drives
  // interactively so an external driver (e.g. the AI agent, via the dashboard's
  // ViewWorkspace passthrough) can page and sort the grid. They are no-ops when
  // records are externally supplied (no internal RunView to retrigger).

  /** Current (1-based) page number the grid is showing. Internally stored 0-based. */
  public get CurrentPageNumber(): number {
    return this.Pagination.currentPage + 1;
  }

  /** Number of records loaded per page. */
  public get CurrentPageSize(): number {
    return this.Pagination.pageSize;
  }

  /** Total records available for the current entity/view/filter (from the server). */
  public get TotalRecords(): number {
    return this.Pagination.totalRecords;
  }

  /** The grid's active sort state, or null when unsorted. */
  public get CurrentSortState(): SortState | null {
    return this.InternalSortState;
  }

  /**
   * Navigate to a specific (1-based) page. Clamps to the valid range. Returns the
   * page actually navigated to, or null when paging isn't applicable (externally
   * supplied records).
   */
  public GoToPageNumber(pageNumber: number): number | null {
    if (this._records) {
      return null;
    }
    const totalPages = this.TotalPageCount;
    const clamped = Math.min(Math.max(1, Math.floor(pageNumber)), Math.max(1, totalPages));
    this.OnPageChange({ PageNumber: clamped, PageSize: this.Pagination.pageSize } as PageChangeEvent);
    return clamped;
  }

  /** Total page count derived from total records and page size (min 1). */
  public get TotalPageCount(): number {
    const size = this.Pagination.pageSize;
    if (size <= 0 || this.Pagination.totalRecords <= 0) {
      return 1;
    }
    return Math.ceil(this.Pagination.totalRecords / size);
  }

  /** Advance to the next page (no-op past the last page). Returns the new 1-based page or null. */
  public NextPage(): number | null {
    return this.GoToPageNumber(this.CurrentPageNumber + 1);
  }

  /** Go to the previous page (no-op before the first page). Returns the new 1-based page or null. */
  public PreviousPage(): number | null {
    return this.GoToPageNumber(this.CurrentPageNumber - 1);
  }

  /**
   * Set the server-side page size and reload from page 1. Returns the size applied,
   * or null when paging isn't applicable (externally supplied records).
   */
  public SetServerPageSize(pageSize: number): number | null {
    if (this._records || !Number.isFinite(pageSize) || pageSize <= 0) {
      return null;
    }
    const size = Math.floor(pageSize);
    if (size !== this.Pagination.pageSize) {
      this.Pagination.pageSize = size;
      this.queryCursorState.PageTailKeys.clear();
    }
    this.OnPageChange({ PageNumber: 1, PageSize: size } as PageChangeEvent);
    return size;
  }

  /**
   * Apply a server-side sort by field + direction and reload. Returns true when the
   * sort was applied, false when sorting isn't applicable (externally supplied records).
   */
  public ApplySort(field: string, direction: SortDirection): boolean {
    if (this._records) {
      return false;
    }
    // Drive through the public SortState input so the reload logic stays in one place.
    this.SortState = { field, direction };
    return true;
  }

  /**
   * Programmatically select a record — the no-UI equivalent of a user row-click. Highlights
   * the row (by pushing {@link SelectedRecordID} down to the active renderer) AND emits
   * {@link RecordSelected} so the host runs its selection path (open the detail panel, etc.).
   * Returns false when there's no entity context. This is the entry point for an external
   * driver (the AI agent's SelectRecord tool); the record must be one of the loaded rows.
   *
   * @param record - a record from the currently-loaded set
   * @returns true when selection was applied, false when no entity context is available
   */
  public SelectRecord(record: Record<string, unknown>): boolean {
    const entity = this.EffectiveEntity;
    if (!entity || !record) {
      return false;
    }
    const compositeKey = BuildCompositeKey(record, entity);
    // Drive the highlight through the same input the user-click path uses.
    this.SelectedRecordID = compositeKey.ToConcatenatedString();
    this.RecordSelected.emit({ record, entity, compositeKey });
    return true;
  }

  /**
   * Export the current view's records via the active renderer's optional imperative export
   * ({@link IViewRenderer.exportRecords}). Returns false when no renderer is mounted or the
   * active view type doesn't support export (e.g. timeline/map). The grid renderer downloads
   * the file itself; this is the no-UI entry point for an external driver (the AI agent).
   */
  public async ExportRecords(format?: 'csv' | 'excel' | 'json'): Promise<boolean> {
    const renderer = this.dynamicRendererRef?.instance;
    if (!renderer || typeof renderer.exportRecords !== 'function') {
      return false;
    }
    return renderer.exportRecords(format);
  }

  /**
   * The active renderer's on-screen columns ({@link IViewRenderer.GetExportColumns}), or an empty
   * array when no renderer is mounted or the active view type has no column layout.
   */
  public GetExportColumns(): ExportColumn[] {
    const renderer = this.dynamicRendererRef?.instance;
    if (!renderer || typeof renderer.GetExportColumns !== 'function') {
      return [];
    }
    return renderer.GetExportColumns();
  }

  /** Wait for resolution, then let the active descriptor decide if the workspace should offer Export. */
  public get ActiveViewTypeHasOwnExport(): boolean {
    const opt = this.ActiveDynamicOption;
    return !opt || opt.descriptor?.ProvidesOwnExport === true;
  }

  // ========================================
  // VIEW MODE
  // ========================================

  /**
   * Loads the ViewTypeEngine once, then recomputes the available view types for the
   * current entity. Fire-and-forget from lifecycle/setters — failures simply leave the
   * switcher empty until the registry is available.
   */
  private async ensureViewTypesLoaded(): Promise<void> {
    this.IsResolvingViewType = true;
    try {
      const provider = this.ProviderToUse;
      await Promise.all([
        ViewTypeEngine.Instance.Config(false, provider?.CurrentUser, provider ?? undefined),
        UserInfoEngine.Instance.Config(false).catch(() => undefined),
      ]);
      // Let plug-in descriptors (e.g. Cluster) preload availability data before predicates run.
      await ViewTypeEngine.Instance.EnsureAvailabilityData(provider ?? undefined);
      this.ngZone.run(() => {
        this.IsResolvingViewType = false;
        this.loadedDetailHeightEntityKey = '';
        this.loadPreferredDetailRowHeight();
        this.refreshAvailableViewTypes(true);
      });
    } catch {
      // Engine unavailable / not seeded — leave the switcher empty.
      this.ngZone.run(() => {
        this.ViewTypesFromRegistry = false;
        this.IsResolvingViewType = false;
        this.cdr.markForCheck();
      });
    } finally {
      this._viewTypesResolutionPromise = null;
      if (this.IsResolvingViewType) {
        this.ngZone.run(() => {
          this.IsResolvingViewType = false;
          this.cdr.markForCheck();
        });
      }
    }
  }

  /**
   * Recomputes {@link AvailableViewTypes} from the registry for the current entity. Every
   * available view type is a dynamic-mounted plug-in. Reconciles the active selection when the
   * previously-active type is no longer available (e.g. the entity changed).
   */
  private refreshAvailableViewTypes(forceReselect: boolean = false): void {
    const entity = this.EffectiveEntity;
    if (!entity) {
      this.AvailableViewTypes = [];
      this.ViewTypesFromRegistry = false;
      return;
    }
    // Self-contained config seeding: pull per-view-type config from the loaded view record or
    // the per-user default-view setting when the consumer didn't supply it via [ViewTypeConfigs].
    this.seedViewTypeConfigsIfEmpty();

    let rows: Array<{ ViewType: { ID: string }; Descriptor: IViewTypeDescriptor }> = [];
    try {
      rows = ViewTypeEngine.Instance.GetAvailableViewTypeRows(entity, this.ProviderToUse ?? undefined);
    } catch {
      rows = [];
    }

    const options: ViewModeOption[] = [];
    for (const { ViewType, Descriptor } of rows) {
      options.push({
        key: Descriptor.Name,
        mode: null,                    // every view type is dynamic-mounted
        label: Descriptor.DisplayName,
        icon: Descriptor.Icon ?? '',
        isDynamic: true,
        descriptor: Descriptor,
        viewTypeId: ViewType.ID,
      });
    }

    this.AvailableViewTypes = options;
    this.ViewTypesFromRegistry = options.length > 0;

    // Keep the active key valid: if the previously-active type is no longer available
    // (entity changed) or the view context changed (`forceReselect`), select — in priority order —
    // the resolved initial ViewTypeID (explicit input → loaded view record → per-user default-view
    // setting), then the first available type.
    if (options.length > 0 && (forceReselect || !options.some(o => o.key === this.ActiveViewTypeKey))) {
      const desiredId = this.resolveInitialViewTypeId();
      const desired = desiredId ? this.findViewTypeOption(options, desiredId) : undefined;
      const fallback = desired ?? this.resolveDefaultFallbackViewType(options);
      this.applyViewTypeSelection(fallback, false);
    }

    this.cdr.detectChanges();
  }

  /**
   * Resolves the fallback view type when neither an explicit `ViewTypeID`, a saved `UserView`
   * view type, nor a persisted per-user default is present. On phone viewports (`<= 768px`),
   * prefers `CardsViewType` so phone browsing starts in Card view while still allowing users
   * to switch back to Grid at any time.
   */
  private resolveDefaultFallbackViewType(options: ViewModeOption[]): ViewModeOption {
    if (!this.hasExplicitViewSelection && IsPhoneViewport()) {
      const cardsOption = options.find(o => o.key === 'CardsViewType');
      if (cardsOption) {
        return cardsOption;
      }
    }
    return options[0];
  }

  /**
   * Returns the switcher option for the active view type (for the current-type chip in the
   * switcher), or null before the registry resolves.
   */
  get ActiveViewTypeOption(): ViewModeOption | null {
    return this.AvailableViewTypes.find(o => o.key === this.ActiveViewTypeKey) ?? null;
  }

  /**
   * Selects a view type from the switcher. Built-in types route to {@link setViewMode}
   * (preserving the rich grid/cards/timeline/map integration); plug-in types are
   * dynamic-mounted via the descriptor's RendererComponent. Emits {@link viewTypeChange}
   * so hosts can persist `UserView.ViewTypeID`.
   */
  SelectViewType(option: ViewModeOption): void {
    this.ViewTypeDropdownOpen = false;
    this.hasExplicitViewSelection = true;
    this.applyViewTypeSelection(option, true);
  }

  /**
   * Selects a view type by its `MJ: View Types` row ID. This is the entry point used by external
   * chrome (e.g. the workspace toolbar's {@link ViewTypeSwitcherComponent}) that surfaces the
   * switcher outside the viewer's own header. Resolves the matching available option and applies
   * it through the same lifecycle as a header-driven switch (cancelable events + persistence).
   * No-op when the ID isn't an available view type or is already active.
   *
   * @param viewTypeId the `MJ: View Types` row ID to switch to.
   */
  public SelectViewTypeById(viewTypeId: string | null): void {
    if (!viewTypeId) {
      return;
    }
    const option = this.AvailableViewTypes.find(o => UUIDsEqual(o.viewTypeId, viewTypeId));
    if (option && option.key !== this.ActiveViewTypeKey) {
      this.hasExplicitViewSelection = true;
      this.applyViewTypeSelection(option, true);
    }
  }

  /**
   * Selects a view type by driver class or user-facing label (case-insensitive, e.g., `'Grid'`,
   * `'GridViewType'`, `'Kanban'`, `'Chart'`, `'Pivot'`, `'Cards'`, `'Calendar'`, `'Timeline'`),
   * optionally merging a configuration patch (such as `groupByField`, `categoryField`, or `rowFields`)
   * before activating.
   *
   * Pass `{ persist: false }` for draft previews (e.g. Just Ask) so the viewer switches visually
   * without firing a premature partial `view.Save()` before the user explicitly saves.
   */
  public SelectViewTypeByName(
    nameOrDriverClass: string | null | undefined,
    configPatch?: Record<string, unknown>,
    options?: { persist?: boolean }
  ): boolean {
    const normalized = nameOrDriverClass?.trim().toLowerCase();
    if (!normalized) {
      return false;
    }
    const option = this.AvailableViewTypes.find(o => {
      const key = o.key.toLowerCase();
      const label = o.label.toLowerCase();
      const shortKey = key.replace(/viewtype$/, '');
      return (
        key === normalized ||
        label === normalized ||
        shortKey === normalized ||
        label.includes(normalized) ||
        shortKey.includes(normalized)
      );
    });
    if (!option) {
      return false;
    }
    if (configPatch && Object.keys(configPatch).length > 0) {
      const existing = this.resolveStoredConfigForOption(option);
      this.viewTypeConfigById.Set(option.viewTypeId, { viewTypeId: option.viewTypeId, config: { ...existing, ...configPatch } });
      this.deleteAliasEntriesFromConfigMap(option.viewTypeId);
    }
    const shouldPersist = options?.persist !== false;
    if (option.key !== this.ActiveViewTypeKey) {
      this.hasExplicitViewSelection = true;
      this.applyViewTypeSelection(option, true, shouldPersist);
    } else if (configPatch && Object.keys(configPatch).length > 0) {
      this.syncDataViewerState(option);
      this.pushDynamicRendererInputs();
      this.refreshIfRequiredFieldsChanged();
      if (shouldPersist && this.AutoSaveView) {
        void this.persistViewTypeConfig(option.viewTypeId);
      }
      this.cdr.markForCheck();
    }
    return true;
  }

  /**
   * Returns a snapshot of the viewer's live per-view-type configurations (e.g. Kanban `groupByField`,
   * Chart `categoryField`, Pivot `rowFields`) so explicit Save flows in `ViewWorkspaceComponent`
   * persist them alongside `ViewTypeID` inside `DisplayStateObject.viewTypeConfigs`.
   */
  public GetActiveViewTypeConfigs(): Array<{ viewTypeId: string; config: Record<string, unknown> }> {
    return this.serializeViewTypeConfigs().map(entry => ({
      viewTypeId: entry.viewTypeId,
      config: { ...entry.config },
    }));
  }

  /**
   * Persists the viewer's current default view-type selection and per-type configs to `UserInfoEngine`
   * (used when saving per-user default view settings without a named `MJ: User Views` record).
   * When optional overrides are supplied (e.g. from View Config Studio's "Save Default Layout"),
   * applies the new view type and canonicalized configs onto the live viewer before persisting.
   */
  public SaveDefaultViewTypeSettings(
    overrideViewTypeId?: string | null,
    overrideConfigs?: ReadonlyArray<{ viewTypeId: string; config: Record<string, unknown> }>
  ): void {
    const optionById = IndexByUUID(this.AvailableViewTypes, o => o.viewTypeId);
    if (overrideConfigs && overrideConfigs.length > 0) {
      const optionByAlias = new Map<string, ViewModeOption>();
      for (const opt of this.AvailableViewTypes) {
        for (const alias of this.resolveAliasKeysForViewType(opt.viewTypeId)) {
          if (!optionByAlias.has(alias)) {
            optionByAlias.set(alias, opt);
          }
        }
      }
      for (const entry of overrideConfigs) {
        if (!entry?.viewTypeId) {
          continue;
        }
        const matchedOption =
          optionById.Get(entry.viewTypeId) ?? optionByAlias.get(entry.viewTypeId.trim().toLowerCase());
        const canonicalId = matchedOption ? matchedOption.viewTypeId : entry.viewTypeId;
        const existing = matchedOption
          ? this.resolveStoredConfigForOption(matchedOption)
          : (this.viewTypeConfigById.Get(canonicalId)?.config ?? {});
        this.viewTypeConfigById.Set(canonicalId, {
          viewTypeId: canonicalId,
          config: { ...existing, ...(entry.config ?? {}) },
        });
        this.deleteAliasEntriesFromConfigMap(canonicalId);
      }
    }

    let resolvedOverrideId: string | null | undefined = overrideViewTypeId;
    if (overrideViewTypeId) {
      const option = optionById.Get(overrideViewTypeId);
      if (option) {
        resolvedOverrideId = option.viewTypeId;
        if (option.key !== this.ActiveViewTypeKey) {
          this.applyViewTypeSelection(option, true, false);
        } else {
          this.syncDataViewerState(option);
          this.pushDynamicRendererInputs();
          this.refreshIfRequiredFieldsChanged();
        }
      } else {
        this.syncDataViewerState(this.ActiveDynamicOption);
        this.pushDynamicRendererInputs();
        this.refreshIfRequiredFieldsChanged();
      }
      this.cdr.markForCheck();
    } else if (overrideConfigs && overrideConfigs.length > 0) {
      this.syncDataViewerState(this.ActiveDynamicOption);
      this.pushDynamicRendererInputs();
      this.refreshIfRequiredFieldsChanged();
      this.cdr.markForCheck();
    }

    this.saveDefaultViewSetting(true, resolvedOverrideId);
  }

  /**
   * Discards unsaved in-memory per-view-type configs (such as Chart/Pivot drill-down tabs or splitter
   * changes) and re-seeds them from the persisted `ViewEntity` or default-view setting.
   */
  public RevertViewTypeConfigs(): void {
    this.viewTypeConfigById.Clear();
    this.seedViewTypeConfigsIfEmpty();
    this.syncDataViewerState(this.ActiveDynamicOption);
    this.pushDynamicRendererInputs();
    this.refreshIfRequiredFieldsChanged();
    this.cdr.markForCheck();
  }

  /**
   * Closes open analytical drill-down tabs on every mounted/cached renderer when active filters
   * change, while strictly preserving `drilldownSplitSize` preferences.
   */
  public ResetActiveDrilldownTabs(): void {
    this.resetDrilldownTabsOnFilterChange();
  }

  private resetDrilldownTabsOnFilterChange(): void {
    let updatedDefaultConfigs = false;
    for (const entry of Array.from(this.viewTypeConfigById.Values())) {
      const cfg = entry.config;
      const hasTabs =
        (Array.isArray(cfg['drilldownTabs']) && cfg['drilldownTabs'].length > 0) ||
        cfg['activeDrilldownTabId'] != null ||
        cfg['drilldownCategory'] != null ||
        cfg['drilldown'] != null;
      if (hasTabs) {
        const nextCfg: Record<string, unknown> = {
          ...cfg,
          drilldownTabs: [],
          activeDrilldownTabId: null,
        };
        if ('drilldownCategory' in nextCfg) {
          nextCfg['drilldownCategory'] = null;
        }
        if ('drilldown' in nextCfg) {
          nextCfg['drilldown'] = null;
        }
        // Preserve `drilldownSplitSize` untouched.
        this.viewTypeConfigById.Set(entry.viewTypeId, { viewTypeId: entry.viewTypeId, config: nextCfg });
        updatedDefaultConfigs = true;
      }
    }

    for (const entry of this.dynamicRendererCache.Values()) {
      entry.ref.instance.ResetDrilldownTabs?.();
    }

    if (updatedDefaultConfigs && this.AutoSaveView && this.persistenceTarget() === 'user-settings') {
      this.saveDefaultViewSetting(true);
    }
  }

  /**
   * The `MJ: View Types` row ID of the currently-active view type, or null before the registry
   * resolves. Lets external chrome (the workspace toolbar switcher) reflect the viewer's active
   * type without reaching into the viewer's internal {@link ViewModeOption}s.
   */
  public get ActiveViewTypeId(): string | null {
    return this.ActiveViewTypeOption?.viewTypeId ?? null;
  }

  /**
   * Applies a view-type selection. `emit` is true for user-initiated switches (fires the
   * cancelable {@link BeforeViewTypeChange}, persists when {@link AutoSaveView} and `persist` are on,
   * then fires {@link AfterViewTypeChange}) and false for internal reconciliation (no events, no persist).
   *
   * Every view type is a dynamic-mounted plug-in: this tears down the previous renderer and mounts
   * the selected descriptor's `RendererComponent`. The container resets its generic load mode (a
   * fresh plug-in that needs the full set will re-request it via `dataRequest({loadAll:true})`) and
   * reloads page-based data when the active type changes.
   */
  private applyViewTypeSelection(option: ViewModeOption, emit: boolean, persist: boolean = true): void {
    const previousViewTypeId = this.ActiveViewTypeOption?.viewTypeId ?? null;

    if (emit) {
      const before: ViewTypeChangeEventArgs = {
        ViewTypeID: option.viewTypeId,
        DriverClass: option.key,
        PreviousViewTypeID: previousViewTypeId,
        Cancel: false,
      };
      this.BeforeViewTypeChange.emit(before);
      if (before.Cancel) {
        return; // a handler vetoed the switch — leave the switcher unchanged
      }
    }

    const prevFieldsSig = this.queryCursorState.LastFieldsSignature;
    const prevLoadAll = this._loadAllRecords;
    const nextLoadAll = option.descriptor.RequiresAllRecords === true;
    const typeChanged = this.ActiveViewTypeKey !== option.key;
    this.ActiveViewTypeKey = option.key;
    this.ActiveDynamicOption = option;
    // Set _loadAllRecords BEFORE mounting the renderer so descriptors that declare
    // RequiresAllRecords (Chart, Pivot) suppress a duplicate dataRequest({ loadAll: true })
    // reload and execute their very first RunView with LoadAll: true.
    this._loadAllRecords = nextLoadAll;
    this.syncDataViewerState(option);
    if (!this.UseDataViewerHost) {
      this.selectDynamicRenderer(option);
    }

    const nextFieldsSig = this.computeCurrentRequiredFieldsSignature(option);

    const fieldsChanged = Boolean(prevFieldsSig && nextFieldsSig && prevFieldsSig !== nextFieldsSig);
    const loadAllChanged = prevLoadAll !== this._loadAllRecords;

    // On a real type switch, reload when load-all mode changed (e.g. Grid <-> Chart/Pivot)
    // OR when the newly selected renderer requires a different set of fields than already loaded.
    // Use deferReload() so view-entity switches collapse with the ViewEntity setter's own deferReload().
    const switchedToGridMissingAggregates =
      typeChanged &&
      this.UseDataViewerHost &&
      this.DataViewerActiveViewType === 'Grid' &&
      this.AggregateValues.size === 0 &&
      (this.ActiveCardAggregates.length > 0 || this.ActiveColumnAggregates.length > 0);
    if (typeChanged && previousViewTypeId !== null && !this._records && (loadAllChanged || fieldsChanged || switchedToGridMissingAggregates)) {
      if (loadAllChanged || fieldsChanged) {
        this.resetPaginationState(false);
      }
      this.deferReload();
    }

    if (typeChanged) {
      this.ActiveViewTypeResolved.emit();
    }

    if (emit) {
      if (this.AutoSaveView && persist) {
        void this.persistActiveViewType(option);
      }
      this.AfterViewTypeChange.emit({
        ViewTypeID: option.viewTypeId,
        DriverClass: option.key,
        PreviousViewTypeID: previousViewTypeId,
        Cancel: false,
      });
    }
    this.cdr.detectChanges();
  }

  // ========================================
  // VIEW-TYPE PERSISTENCE (provider-based; never routing)
  // ========================================

  /**
   * Where view-type/config persists when {@link AutoSaveView} is on: a loaded `UserView` record,
   * per-user User Settings (the default-view case), or nowhere.
   */
  private persistenceTarget(): ViewPersistenceTarget {
    if (this._viewEntity?.ID && this._viewEntity.UserCanEdit) {
      return 'record';
    }
    if (this.EffectiveEntity) {
      return 'user-settings';
    }
    return 'none';
  }

  /** Persist the active view-type selection to the resolved target. */
  private async persistActiveViewType(option: ViewModeOption): Promise<void> {
    const target = this.persistenceTarget();
    if (target === 'record') {
      const ve = this._viewEntity!;
      ve.ViewTypeID = option.viewTypeId;
      await this.saveViewEntity(ve);
    } else if (target === 'user-settings') {
      this.saveDefaultViewSetting(true);
    }
  }

  /** Persist a per-view-type config change to the resolved target, collapsing any name/key alias into the canonical UUID entry. */
  private async persistViewTypeConfig(viewTypeId: string): Promise<void> {
    this.deleteAliasEntriesFromConfigMap(viewTypeId);
    const target = this.persistenceTarget();
    if (target === 'record') {
      const ve = this._viewEntity!;
      const displayState = ve.DisplayStateObject ?? { defaultMode: 'grid' };
      const aliases = this.resolveAliasKeysForViewType(viewTypeId);
      const existing = NormalizeViewTypeConfigs(displayState.viewTypeConfigs);
      const configs = existing.filter(c => !this.matchesViewTypeIdOrAlias(c.viewTypeId, viewTypeId, aliases));
      configs.push({ viewTypeId, config: this.viewTypeConfigById.Get(viewTypeId)?.config ?? {} });
      displayState.viewTypeConfigs = configs;
      ve.DisplayStateObject = displayState;
      await this.saveViewEntity(ve);
    } else if (target === 'user-settings') {
      this.saveDefaultViewSetting(true);
    }
  }

  /**
   * Returns all lowercased name/key aliases for the view type identified by `viewTypeId`
   * (its option `key`, `label`, `descriptor.Name`, `descriptor.DisplayName`, and short name without `ViewType`).
   */
  private resolveAliasKeysForViewType(viewTypeId: string): Set<string> {
    const aliases = new Set<string>();
    const option = this.AvailableViewTypes.find(o => UUIDsEqual(o.viewTypeId, viewTypeId));
    if (!option) {
      return aliases;
    }
    const candidates = [
      option.key,
      option.label,
      option.descriptor?.Name,
      option.descriptor?.DisplayName,
      option.key?.replace(/ViewType$/i, ''),
      option.descriptor?.Name?.replace(/ViewType$/i, ''),
    ];
    for (const raw of candidates) {
      const normalized = raw?.trim().toLowerCase();
      if (normalized) {
        aliases.add(normalized);
      }
    }
    return aliases;
  }

  private matchesViewTypeIdOrAlias(
    candidateId: string,
    canonicalViewTypeId: string,
    aliases: ReadonlySet<string>
  ): boolean {
    if (UUIDsEqual(candidateId, canonicalViewTypeId)) {
      return true;
    }
    const normalized = candidateId.trim().toLowerCase();
    return normalized.length > 0 && aliases.has(normalized);
  }

  private deleteAliasEntriesFromConfigMap(viewTypeId: string): void {
    const aliases = this.resolveAliasKeysForViewType(viewTypeId);
    if (aliases.size === 0) {
      return;
    }
    for (const entry of Array.from(this.viewTypeConfigById.Values())) {
      if (!UUIDsEqual(entry.viewTypeId, viewTypeId) && aliases.has(entry.viewTypeId.trim().toLowerCase())) {
        this.viewTypeConfigById.Delete(entry.viewTypeId);
      }
    }
  }

  /** Matches a view-type option by UUID first, then by DriverClass, then by normalized built-in ViewType name. */
  private findViewTypeOption(options: readonly ViewModeOption[], identifier: string | null | undefined): ViewModeOption | undefined {
    const trimmed = identifier?.trim();
    if (!trimmed) {
      return undefined;
    }
    const byId = options.find(o => UUIDsEqual(o.viewTypeId, trimmed));
    if (byId) {
      return byId;
    }
    const lower = trimmed.toLowerCase();
    const byDriverClass = options.find(
      o => o.key.trim().toLowerCase() === lower || o.descriptor?.Name?.trim().toLowerCase() === lower
    );
    if (byDriverClass) {
      return byDriverClass;
    }
    const targetBuiltIn = NormalizeBuiltInViewTypeName(trimmed);
    if (targetBuiltIn) {
      return options.find(o => NormalizeBuiltInViewTypeName(o.descriptor?.Name ?? o.key) === targetBuiltIn);
    }
    return undefined;
  }

  /** Maps a ViewType ID or name/DriverClass alias to its canonical `AvailableViewTypes` UUID when known. */
  private resolveCanonicalViewTypeId(rawId: string): string {
    const matched = this.findViewTypeOption(this.AvailableViewTypes, rawId);
    return matched ? matched.viewTypeId : rawId;
  }

  /** Reads `DisplayStateObject` from `view`, falling back to parsing raw `DisplayState` JSON when needed. */
  private readViewDisplayStateObject(
    view: MJUserViewEntityExtended | null | undefined
  ): { defaultMode?: string; viewTypeConfigs?: unknown } | null {
    if (!view) {
      return null;
    }
    if (view.DisplayStateObject) {
      return view.DisplayStateObject as { defaultMode?: string; viewTypeConfigs?: unknown };
    }
    const raw = typeof view.DisplayState === 'string' ? view.DisplayState.trim() : '';
    if (!raw) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as { defaultMode?: string; viewTypeConfigs?: unknown }) : null;
    } catch {
      return null;
    }
  }

  /** Computes the normalized required-fields signature for `option` (or the currently active view type). */
  private computeCurrentRequiredFieldsSignature(
    option: ViewModeOption | null = this.ActiveDynamicOption,
    displayConfig: IDisplayConfiguration | null = this.CanonicalDisplayConfig ?? null
  ): string | null {
    const entity = this.EffectiveEntity;
    if (!entity) {
      return null;
    }
    const effectiveConfig = option ? this.effectiveRendererConfig(option) : undefined;
    const required = ResolveRendererRequiredFields({
      EntityInfo: entity,
      User: this.ProviderToUse?.CurrentUser ?? null,
      GridState: this.resolveCanonicalGridState(effectiveConfig ?? {}),
      ViewEntity: this._viewEntity,
      ActiveRenderer: this.dynamicRendererRef?.instance ?? null,
      ActiveDescriptor: option?.descriptor ?? null,
      ActiveViewTypeConfig: effectiveConfig,
      DisplayConfig: displayConfig,
      ActiveViewTypeKey: option?.key ?? (this.ActiveViewTypeKey || null),
      ActiveViewTypeId: option?.viewTypeId ?? null,
      OrderBy: this.resolveOrderBy(),
      ClientSearchActive: this.EffectiveConfig.serverSideFiltering === false && Boolean(this.DebouncedFilterText?.trim()),
    });
    return ComputeFieldsSignature(required);
  }

  /** Triggers an in-place data reload when the active view-type config changed the required projection fields. */
  private refreshIfRequiredFieldsChanged(displayConfig: IDisplayConfiguration | null = this.CanonicalDisplayConfig ?? null): void {
    if (!this._initialized || !this.EffectiveEntity || this._records || !this.queryCursorState.LastFieldsSignature) {
      return;
    }
    const nextFieldsSig = this.computeCurrentRequiredFieldsSignature(this.ActiveDynamicOption, displayConfig);
    if (nextFieldsSig && nextFieldsSig !== this.queryCursorState.LastFieldsSignature) {
      this.RefreshInPlace();
    }
  }

  /** Save the loaded view record, logging (not throwing) on failure. */
  private async saveViewEntity(viewEntity: MJUserViewEntityExtended): Promise<void> {
    const saved = await viewEntity.Save();
    if (!saved) {
      LogError(`EntityViewer: failed to persist view: ${viewEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
  }

  /** User Settings key for this entity's per-user default-view state. */
  private defaultViewSettingKey(): string | null {
    const entity = this.EffectiveEntity;
    return entity ? `mj.entityViewer.${entity.ID.toLowerCase()}.view` : null;
  }

  /**
   * Persist the per-user default-view state (active view type + per-type configs) to User Settings.
   * Pass `immediate = true` for explicit user choices (view type, chart type, drilldown tabs, splitter
   * resize-end) so an immediate browser refresh never loses changes waiting in a debounce queue.
   */
  private saveDefaultViewSetting(immediate = false, overrideViewTypeId?: string | null): void {
    const key = this.defaultViewSettingKey();
    if (!key) {
      return;
    }
    const payload = {
      viewTypeId: overrideViewTypeId ?? this.ActiveViewTypeOption?.viewTypeId ?? null,
      viewTypeConfigs: this.serializeViewTypeConfigs(),
    };
    const serialized = JSON.stringify(payload);
    if (immediate && typeof UserInfoEngine.Instance.SetSetting === 'function') {
      void UserInfoEngine.Instance.SetSetting(key, serialized);
    } else {
      UserInfoEngine.Instance.SetSettingDebounced(key, serialized);
    }
  }

  /** Convert the in-memory per-view-type config map to the persisted array shape. */
  private serializeViewTypeConfigs(): Array<{ viewTypeId: string; config: Record<string, unknown> }> {
    return Array.from(this.viewTypeConfigById.Values()).map(entry => ({
      viewTypeId: entry.viewTypeId,
      config: entry.config,
    }));
  }

  /**
   * Resolve which view type the viewer should open in, in priority order:
   * explicit `ViewTypeID` input → the loaded `UserView` record's `ViewTypeID` → the per-user
   * default-view setting (User Settings). Returns null to let the caller fall back to the legacy
   * mode / first available type. This is how the viewer is self-contained for both the saved-view
   * and default-view cases without the consumer wiring anything.
   */
  private resolveInitialViewTypeId(): string | null {
    if (this._initialViewTypeId) {
      return this._initialViewTypeId;
    }
    if (this._viewEntity?.ViewTypeID) {
      return this._viewEntity.ViewTypeID;
    }
    const legacyMode = this.readViewDisplayStateObject(this._viewEntity)?.defaultMode?.trim().toLowerCase();
    if (legacyMode && this.AvailableViewTypes.length > 0) {
      const matched = this.AvailableViewTypes.find(
        o =>
          o.label.trim().toLowerCase() === legacyMode ||
          o.key.trim().toLowerCase().startsWith(legacyMode)
      );
      if (matched) {
        return matched.viewTypeId;
      }
    }
    return this.readDefaultViewSetting()?.viewTypeId ?? null;
  }

  /**
   * Load a saved view by ID via the active provider and apply it through the {@link viewEntity}
   * setter. Backs the {@link ViewID} convenience input. Logs (does not throw) on failure.
   */
  private async loadViewById(viewId: string, seq: number): Promise<void> {
    const provider = this.ProviderToUse;
    if (!provider) {
      return;
    }
    try {
      const view = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', provider.CurrentUser);
      const loaded = await view.Load(viewId);
      if (seq !== this._viewLoadSequence || this.isDestroyed) {
        return;
      }
      if (loaded) {
        this.ViewEntity = view;
      } else {
        LogError(`EntityViewer: failed to load view ${viewId}: ${view.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }
    } catch (err) {
      LogError(`EntityViewer: exception loading view ${viewId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Read the per-user default-view setting for the current entity (or null). */
  private readDefaultViewSetting(): { viewTypeId: string | null; viewTypeConfigs?: unknown } | null {
    const key = this.defaultViewSettingKey();
    if (!key) {
      return null;
    }
    const raw = UserInfoEngine.Instance.GetSetting(key);
    if (!raw) {
      return null;
    }
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  /**
   * Seed the in-memory per-view-type config map from the available sources when the consumer
   * hasn't supplied them via the {@link ViewTypeConfigs} input: the loaded `UserView` record's
   * `DisplayState.viewTypeConfigs` (saved-view case) or the per-user default-view setting.
   * Only seeds when the map is empty, so an explicit input always wins.
   */
  private seedViewTypeConfigsIfEmpty(): void {
    if (this.viewTypeConfigById.Size > 0) {
      return;
    }
    const rawSource = this._viewEntity
      ? this.readViewDisplayStateObject(this._viewEntity)?.viewTypeConfigs
      : this.readDefaultViewSetting()?.viewTypeConfigs;
    for (const entry of NormalizeViewTypeConfigs(rawSource)) {
      this.viewTypeConfigById.Set(entry.viewTypeId, { viewTypeId: entry.viewTypeId, config: entry.config });
    }
  }

  /**
   * Resolves the stored per-view-type config for `option`, matching canonical `viewTypeId` UUID
   * first and falling back to legacy keyed-object keys (descriptor Name, DisplayName, or label).
   */
  private resolveStoredConfigForOption(option: ViewModeOption): Record<string, unknown> {
    const direct = this.viewTypeConfigById.Get(option.viewTypeId);
    if (direct) {
      return direct.config;
    }
    const aliasKeys = [
      option.key,
      option.descriptor?.Name,
      option.descriptor?.DisplayName,
      option.label,
      option.key?.replace(/ViewType$/i, ''),
    ];
    for (const alias of aliasKeys) {
      if (!alias) continue;
      const found = this.viewTypeConfigById.Get(alias);
      if (found) {
        return found.config;
      }
    }
    return {};
  }

  // ========================================
  // DYNAMIC (PLUG-IN) VIEW RENDERER MOUNTING
  // ========================================

  /**
   * Makes `option`'s plug-in the ACTIVE view: reuses its cached instance when present (preserving
   * state), otherwise creates it. All other cached instances are hidden (kept mounted). The container
   * has zero knowledge of which plug-in this is — it only knows the {@link IViewRenderer} contract.
   */
  private selectDynamicRenderer(option: ViewModeOption): void {
    const host = this.dynamicViewHost;
    if (!host || !option.descriptor.RendererComponent) {
      return;
    }

    // Hide every cached instance; the active one is shown below. Hidden instances stay mounted so
    // their state survives a round-trip (e.g. switch Grid → Cluster → Grid without re-clustering).
    for (const entry of this.dynamicRendererCache.Values()) {
      this.setRendererVisible(entry.ref, false);
    }

    let entry = this.dynamicRendererCache.Get(option.viewTypeId);
    if (!entry) {
      entry = this.createDynamicRenderer(option);
    }
    this.dynamicRendererRef = entry.ref;
    this.dynamicInputNames = entry.inputs;
    this.setRendererVisible(entry.ref, true);
    this.pushDynamicRendererInputs();
    entry.ref.changeDetectorRef.detectChanges();
  }

  /**
   * Creates a plug-in renderer instance, wires its generic outputs, captures its declared inputs,
   * and caches it by `MJ: View Types` row ID. (Does not show/activate it — {@link selectDynamicRenderer}
   * does that.)
   */
  private createDynamicRenderer(option: ViewModeOption): { ref: ComponentRef<IViewRenderer>; inputs: Set<string> } {
    const host = this.dynamicViewHost!;
    const componentType = option.descriptor.RendererComponent;
    const ref = host.createComponent<IViewRenderer>(componentType as never);

    // Capture the set of input names this plug-in actually declares, so we only push the generic
    // inputs it accepts. A lean plug-in (e.g. Timeline/Cards) won't declare grid-only inputs like
    // `totalRecordCount`/`page` — calling `setInput` for those logs NG0303 in dev (the log fires
    // before the throw, so a try/catch can't suppress it). Pre-checking with the reflected metadata
    // keeps the console clean and the container plug-in-agnostic.
    const inputs = new Set<string>(reflectComponentType(componentType)?.inputs.map(i => i.templateName) ?? []);

    // Wire the generic IViewRenderer outputs. All are optional on lean plug-ins, so guard each
    // with `?.`. Only navigation (record open / related-record / create) bubbles to the outer app;
    // config and dataRequest are generic plug-in↔container coordination.
    const inst = ref.instance;
    // Hidden renderers stay mounted. Once a renderer is destroyed, neither
    // its records nor its outputs should live on until the viewer closes.
    const outputs = new Subscription();
    const viewTypeId = option.viewTypeId;
    ref.onDestroy(() => {
      outputs.unsubscribe();
      // Angular can remove the host independently of a context switch.
      if (this.dynamicRendererCache.Get(viewTypeId)?.ref === ref) {
        this.dynamicRendererCache.Delete(viewTypeId);
      }
      if (this.dynamicRendererRef === ref) {
        this.dynamicRendererRef = null;
        this.dynamicInputNames = new Set<string>();
      }
    });
    outputs.add(inst.recordSelected?.subscribe(r => this.onDynamicRecordSelected(r)));
    outputs.add(inst.recordOpened?.subscribe(r => this.onDynamicRecordOpened(r)));
    outputs.add(inst.configChanged?.subscribe(cfg =>
      this.onDynamicConfigChanged(option.viewTypeId, (cfg ?? {}) as Record<string, unknown>)));
    // PascalCase is canonical; the camelCase name is the deprecated contract member still honored for
    // external plug-ins. A renderer aliasing one emitter under both names is subscribed exactly once.
    const relatedRecordEmitter = inst.OpenRelatedRecordRequested;
    const legacyRelatedRecordEmitter = inst.openRelatedRecordRequested;
    outputs.add(relatedRecordEmitter?.subscribe(nav => this.OpenRelatedRecordRequested.emit(nav)));
    if (legacyRelatedRecordEmitter && legacyRelatedRecordEmitter !== relatedRecordEmitter) {
      outputs.add(legacyRelatedRecordEmitter.subscribe(nav => this.OpenRelatedRecordRequested.emit(nav)));
    }
    outputs.add(inst.DrilldownToGridRequested?.subscribe(req => this.DrilldownToGridRequested.emit(req)));
    outputs.add(inst.createRecordRequested?.subscribe(() => this.CreateRecordRequested.emit()));
    outputs.add(inst.dataRequest?.subscribe(req => this.onDynamicDataRequest(req)));
    outputs.add(inst.configureRequested?.subscribe(() => this.ConfigureRequested.emit()));

    const created = { ref, inputs };
    this.dynamicRendererCache.Set(option.viewTypeId, created);
    return created;
  }

  /**
   * Toggle a cached renderer's host element visibility without destroying it (preserves state).
   * When visible, force `display: block` + `height: 100%` rather than clearing the style: the wrapper
   * components use `ViewEncapsulation.None`, under which their `:host { display:block; height:100% }`
   * rule is a no-op, so a custom element defaults to `display: inline` — which gives AG Grid a
   * zero-width viewport (no rows/columns render), especially after a hide → show cycle. Forcing block
   * here guarantees every view-type plug-in gets a full-size block container.
   */
  private setRendererVisible(ref: ComponentRef<IViewRenderer>, visible: boolean): void {
    const el = ref.location.nativeElement as HTMLElement | undefined;
    if (el) {
      el.style.display = visible ? 'block' : 'none';
      if (visible) {
        el.style.height = '100%';
      }
    }
  }

  /**
   * Destroys ALL cached plug-in instances and clears the host. Called when the data context changes
   * (entity change / view (record / ViewID) change) so the next selection rebuilds fresh. NOT called
   * on a plain view-type switch within the same context — that path reuses cached instances.
   */
  private clearDynamicRendererCache(): void {
    for (const entry of this.dynamicRendererCache.Values()) {
      entry.ref.destroy();
    }
    this.dynamicRendererCache.Clear();
    this.dynamicRendererRef = null;
    this.dynamicInputNames = new Set<string>();
    this.dynamicViewHost?.clear();
  }

  /**
   * Pushes the current generic data-context into the mounted plug-in renderer via `setInput`.
   * Every input is part of the generic {@link IViewRenderer} contract; lean plug-ins may not declare
   * all of them, so each `setInput` is wrapped in try/catch (Angular throws on undeclared inputs).
   */
  private pushDynamicRendererInputs(): void {
    const option = this.ActiveDynamicOption;
    if (this.UseDataViewerHost && option) {
      this.syncDataViewerState(option);
      return;
    }
    const ref = this.dynamicRendererRef;
    if (!ref || !option) {
      return;
    }
    // Push SavedViewID BEFORE entity/config so plug-in renderers (e.g. Chart/Pivot) know whether
    // they belong to a saved view before entity-change hooks check default-view UserInfoEngine settings.
    this.setDynamicInput(ref, 'SavedViewID', this.EffectiveSavedViewID);
    this.setDynamicInput(ref, 'entity', this.EffectiveEntity);
    this.setDynamicInput(ref, 'provider', this.ProviderToUse);
    this.setDynamicInput(ref, 'Provider', this.Provider);
    this.setDynamicInput(ref, 'records', this.FilteredRecords);
    this.setDynamicInput(ref, 'exportDataProvider', this.FetchAllRowsForExport);
    this.setDynamicInput(ref, 'ListDataProvider', this.fetchAllRowsForList);
    this.setDynamicInput(ref, 'selectedRecordId', this.SelectedRecordID);
    this.setDynamicInput(ref, 'filterText', this.DebouncedFilterText);
    this.setDynamicInput(ref, 'config', this.effectiveRendererConfig(option));
    this.setDynamicInput(ref, 'totalRecordCount', this.TotalRecordCount);
    this.setDynamicInput(ref, 'page', this.Pagination.currentPage + 1);
    this.setDynamicInput(ref, 'pageSize', this.Pagination.pageSize);
    this.setDynamicInput(ref, 'isLoading', this.IsLoading);
    this.setDynamicInput(ref, 'alternateBaseView', this.EffectiveAlternateBaseView);
  }

  // ========================================
  // CANONICAL GRID-STATE BRIDGE
  // (keeps view types that render the view's columns reading/writing the one source of truth —
  //  UserView.GridState — instead of a divergent per-view-type copy in DisplayState.viewTypeConfigs)
  // ========================================

  /**
   * The config object pushed to {@link option}'s renderer. For a view type that
   * {@link IViewTypeDescriptor.UsesCanonicalGridState}, its `gridState` is backed by the canonical
   * store ({@link GridState}) so the grid renders the same columns the config panel, the server
   * query, and export use — rather than the opaque per-view-type blob. All other view types get
   * their per-view-type config verbatim.
   */
  private effectiveRendererConfig(option: ViewModeOption): Record<string, unknown> {
    const base = this.resolveStoredConfigForOption(option);
    const seeded = this.seedEmbeddedGridChrome(base);
    if (!option.descriptor.UsesCanonicalGridState) {
      return seeded;
    }
    const gridState = this.resolveCanonicalGridState(seeded);
    const targetParams = this.EffectiveEntity ? this.BuildViewTargetParams(this.EffectiveEntity) : undefined;
    const headerShowsRecycleBin =
      this.ShowRecycleBin &&
      (this.EffectiveConfig.showFilter || this.EffectiveConfig.showViewModeToggle || this.EffectiveConfig.showRecordCount);
    const effectiveGridShowRecycleBin =
      this.EffectiveConfig.gridShowRecycleBin != null
        ? this.EffectiveConfig.gridShowRecycleBin
        : headerShowsRecycleBin
          ? false
          : undefined;
    const gridInteractionOverrides: Record<string, unknown> = {
      rowHeight:
        this.EffectiveConfig.gridDensity != null
          ? this.EffectiveConfig.gridRowHeight
          : (seeded['rowHeight'] as number | undefined) ?? this.EffectiveConfig.gridRowHeight,
      ...(this.EffectiveConfig.gridDensity != null ? { density: this.EffectiveConfig.gridDensity } : {}),
      ...(this.EffectiveConfig.gridShowDensitySelector != null
        ? { showDensitySelector: this.EffectiveConfig.gridShowDensitySelector }
        : {}),
      allowCellFocus: this.EffectiveConfig.gridAllowCellFocus,
      enableInlineEdit: this.EffectiveConfig.gridEnableInlineEdit,
      showBulkActionBar: this.EffectiveConfig.gridShowBulkActionBar,
      ...(this.EffectiveConfig.gridShowToolbar != null ? { showToolbar: this.EffectiveConfig.gridShowToolbar } : {}),
      ...(this.EffectiveConfig.gridShowNewButton != null ? { showNewButton: this.EffectiveConfig.gridShowNewButton } : {}),
      ...(this.EffectiveConfig.gridShowRefreshButton != null ? { showRefreshButton: this.EffectiveConfig.gridShowRefreshButton } : {}),
      ...(this.EffectiveConfig.gridShowAddToListButton != null ? { showAddToListButton: this.EffectiveConfig.gridShowAddToListButton } : {}),
      ...(this.EffectiveConfig.gridSelectionMode != null ? { selectionMode: this.EffectiveConfig.gridSelectionMode } : {}),
      ...(effectiveGridShowRecycleBin !== undefined ? { showRecycleBin: effectiveGridShowRecycleBin } : {}),
      ...(targetParams ? { params: targetParams } : {}),
    };
    return gridState
      ? { ...seeded, ...gridInteractionOverrides, gridState }
      : { ...seeded, ...gridInteractionOverrides };
  }

  /**
   * Embedded chrome is a container concern: peek cards should not grow a grid toolbar or pager.
   * Only fill keys the plug-in blob has not already set, so an explicit ViewTypeConfigs still wins.
   */
  private seedEmbeddedGridChrome(base: Record<string, unknown>): Record<string, unknown> {
    if (this.EffectiveConfig.chrome !== 'embedded') {
      return base;
    }
    return {
      ...base,
      showToolbar: base['showToolbar'] ?? false,
      showPager: base['showPager'] ?? false,
    };
  }

  /**
   * Resolve the grid state a canonical view type should render, preferring the canonical store: the
   * explicit {@link GridState} input (hosts that own persistence, e.g. the view workspace, feed it),
   * else the loaded `UserView` record's GridState column (hosts that pass only `[viewEntity]`, e.g.
   * Explorer's view-resource). Falls back to any columns the per-view-type blob carried — a one-time
   * migration for views whose in-grid column edits landed in `DisplayState.viewTypeConfigs` before
   * this bridge existed; once such a view is re-saved, its columns persist to the canonical store.
   */
  private resolveCanonicalGridState(base: Record<string, unknown>): ViewGridState | null {
    const canonical = this._gridState ?? this.viewRecordGridState();
    if (canonical?.columnSettings?.length) {
      return canonical;
    }
    const fromBlob = base['gridState'] as ViewGridState | undefined;
    if (fromBlob?.columnSettings?.length) {
      return fromBlob;
    }
    // Neither has columns — return canonical (may still carry sort/aggregates) or nothing.
    return canonical ?? null;
  }

  /**
   * The canonical grid state off the loaded `UserView` record's GridState column, surfaced as a
   * {@link ViewGridState}. `GridStateObject` (`MJUserViewEntity_IGridState`) and `ViewGridState`
   * share the same persisted shape — the grid and config panel treat them interchangeably.
   */
  private viewRecordGridState(): ViewGridState | null {
    const obj = this._viewEntity?.GridStateObject;
    return obj ? (obj as ViewGridState) : null;
  }

  /**
   * Re-push the active renderer's config when the canonical {@link GridState} changes after mount
   * (e.g. the config panel saved new columns). No-op unless a renderer is mounted and the active
   * view type uses the canonical grid state — so non-grid view types and the pre-mount phase are
   * unaffected. Pushing a fresh `config` object reference triggers the renderer's input-change path.
   */
  private refreshCanonicalGridStateRenderer(): void {
    const option = this.ActiveDynamicOption;
    if (!option?.descriptor.UsesCanonicalGridState) {
      return;
    }
    if (this.UseDataViewerHost) {
      this.syncDataViewerState(option);
      return;
    }
    const ref = this.dynamicRendererRef;
    if (!ref) {
      return;
    }
    this.setDynamicInput(ref, 'config', this.effectiveRendererConfig(option));
    ref.changeDetectorRef.detectChanges();
  }

  /**
   * Persist a canonical grid-state change to the loaded `UserView` record's GridState column — the
   * same canonical store the config panel writes to. Only the record target reaches here (the
   * per-user default-view case is handled by the existing user-settings persistence). Logs (does
   * not throw) on failure, mirroring {@link saveViewEntity}.
   */
  private async persistCanonicalGridState(gridState: ViewGridState | undefined): Promise<void> {
    const ve = this._viewEntity;
    if (!gridState || !ve?.ID) {
      return;
    }
    ve.GridStateObject = gridState;
    await this.saveViewEntity(ve);
  }

  /**
   * Guarded `setInput`: lean plug-ins implement only the core contract, so we only set an input the
   * mounted plug-in actually declares (per {@link dynamicInputNames}, captured at mount via
   * `reflectComponentType`). This avoids NG0303 dev errors for optional inputs the plug-in omits and
   * keeps the container plug-in-agnostic.
   */
  private setDynamicInput(ref: ComponentRef<IViewRenderer>, name: string, value: unknown): void {
    if (this.dynamicInputNames.has(name)) {
      ref.setInput(name, value);
    }
  }

  private onDynamicRecordSelected(record: unknown): void {
    const entity = this.EffectiveEntity;
    if (entity && record) {
      const row = record as Record<string, unknown>;
      this.RecordSelected.emit({ record: row, entity, compositeKey: BuildCompositeKey(row, entity) });
    }
  }

  private onDynamicRecordOpened(record: unknown): void {
    const entity = this.EffectiveEntity;
    if (entity && record) {
      const row = record as Record<string, unknown>;
      this.RecordOpened.emit({ record: row, entity, compositeKey: BuildCompositeKey(row, entity) });
    }
  }

  private onDynamicConfigChanged(viewTypeId: string, config: Record<string, unknown>): void {
    const before: ViewTypeConfigChangeEventArgs = { ViewTypeID: viewTypeId, Config: config, Cancel: false };
    this.BeforeViewTypeConfigChange.emit(before);
    if (before.Cancel) {
      return;
    }
    const canonicalId = this.resolveCanonicalViewTypeId(viewTypeId);
    this.viewTypeConfigById.Set(canonicalId, { viewTypeId: canonicalId, config });
    this.deleteAliasEntriesFromConfigMap(canonicalId);

    // For a canonical-grid-state view type (e.g. the grid), the columns/sort the renderer just
    // changed belong in the canonical `UserView.GridState` store — the same place the config panel,
    // the server-side field list, and export read. Mirror it into the input so re-pushes/reads stay
    // fresh, and (for a saved view record) persist to the GridState column instead of the opaque
    // per-view-type blob. The per-user default-view case has no record, so it keeps the existing
    // user-settings persistence (which already captures the full config including gridState).
    const usesCanonicalGridState = this.AvailableViewTypes.find(o => UUIDsEqual(o.viewTypeId, canonicalId))
      ?.descriptor.UsesCanonicalGridState === true;
    if (usesCanonicalGridState) {
      const newGridState = config['gridState'] as ViewGridState | undefined;
      if (newGridState) {
        this._gridState = newGridState;
        // Captured from the renderer, so it belongs to the CURRENT entity and must not outlive it.
        this._gridStateFromRenderer = true;
      }
      this.refreshIfRequiredFieldsChanged();
      if (this.AutoSaveView && this.persistenceTarget() === 'record') {
        void this.persistCanonicalGridState(newGridState);
        this.AfterViewTypeConfigChange.emit({ ViewTypeID: viewTypeId, Config: config, Cancel: false });
        return;
      }
    } else {
      this.refreshIfRequiredFieldsChanged();
    }

    if (this.AutoSaveView) {
      void this.persistViewTypeConfig(viewTypeId);
    }
    this.AfterViewTypeConfigChange.emit({ ViewTypeID: viewTypeId, Config: config, Cancel: false });
  }

  /**
   * Honors a generic {@link ViewDataRequest} from the mounted plug-in. Fully view-type-agnostic —
   * the container applies whatever is present (sort / page / pageSize / loadAll) against its
   * existing generic data-loading path. No per-view-type branching.
   */
  private onDynamicDataRequest(req: ViewDataRequest): void {
    if (!req || this._records) {
      // Nothing to do when records are externally supplied (no internal RunView to retrigger).
      return;
    }

    // loadAll → switch the data loader into full-set mode (replaces the old map-specific branch).
    if (req.loadAll === true && !this._loadAllRecords) {
      this._loadAllRecords = true;
      this.resetPaginationState(false);
      if (!this._reloadDeferred) {
        this.LoadData();
      }
      return;
    }
    if (req.loadAll === false && this._loadAllRecords) {
      this._loadAllRecords = false;
      this.resetPaginationState(false);
      if (!this._reloadDeferred) {
        this.LoadData();
      }
      return;
    }

    // sort → set the host's internal sort state and reload via the server-side-sort path.
    if (req.sort) {
      const first = req.sort.length > 0 ? req.sort[0] : null;
      const newSort: SortState | null = first ? { field: first.field, direction: first.direction } : null;
      const oldSort = this.InternalSortState;
      this.InternalSortState = newSort;
      const sortChanged =
        (oldSort?.field ?? null) !== (newSort?.field ?? null) ||
        (oldSort?.direction ?? null) !== (newSort?.direction ?? null);
      if (this.EffectiveConfig.serverSideSorting && sortChanged) {
        this.resetPaginationState(false);
        this.LoadData();
      }
      return;
    }

    // page / pageSize → load that page via the existing pager path.
    if (req.pageSize != null && req.pageSize !== this.Pagination.pageSize) {
      this.Pagination.pageSize = req.pageSize;
    }
    if (req.page != null) {
      this.OnPageChange({ PageNumber: req.page, PageSize: req.pageSize ?? this.Pagination.pageSize } as PageChangeEvent);
    }
  }

  // ========================================
  // FILTERING
  // ========================================

  /**
   * Handle filter input change
   */
  OnFilterChange(value: string): void {
    this.InternalFilterText = value;
    this.filterInput$.next(value);
  }

  /**
   * Clear the filter
   */
  ClearFilter(): void {
    this.InternalFilterText = '';
    this.filterInput$.next('');
    this.cdr.detectChanges();
  }

  // ========================================
  // L2A `<mj-data-viewer>` Bridge
  // ========================================

  /** Rebuilds `EntitySchema`, canonical `IDisplayConfiguration`, and `UseDataViewerHost` for `<mj-data-viewer>`. */
  private syncDataViewerState(option: ViewModeOption | null): void {
    const entity = this.EffectiveEntity;
    if (!entity) {
      this.EntitySchema = null;
      this.cachedEntitySchemaKey = '';
      this.CanonicalDisplayConfig = null;
      this.lastCanonicalDisplayConfigSignature = '';
      this.PreferredDetailRowHeightPx = null;
      this.loadedDetailHeightEntityKey = '';
      this.UseDataViewerHost = false;
      return;
    }
    this.loadPreferredDetailRowHeight();

    const provider = this.ProviderToUse;
    const storedConfig = option ? this.resolveStoredConfigForOption(option) : {};
    const existingDisplayState = this._viewEntity?.DisplayStateObject as unknown as IDisplayConfiguration | null | undefined;
    const sanitizedExisting = StripUniversalSearchText(existingDisplayState);
    const serializedConfigs = this.serializeViewTypeConfigs();
    const canonicalGridState = this.resolveCanonicalGridState(storedConfig);
    const projectedGridCols = ProjectGridStateToFieldOverrides(
      canonicalGridState,
      sanitizedExisting?.universalSettings?.fieldOverrides,
    );
    if (option) {
      // Strip transient runtime RunViewParams (e.g., live ViewEntity instances carrying RxJS subscriptions)
      // before placing config into canonical DisplayState so serialization never hits circular references.
      const { params: _transientRunViewParams, ...serializableConfig } = this.effectiveRendererConfig(option);
      void _transientRunViewParams;
      const enrichedConfig: Record<string, unknown> = {
        ...serializableConfig,
        ...(option.descriptor.UsesCanonicalGridState && projectedGridCols.PinnedLeftFields.length > 0
          ? { pinnedLeftFields: projectedGridCols.PinnedLeftFields }
          : {}),
        ...(option.descriptor.UsesCanonicalGridState && projectedGridCols.PinnedRightFields.length > 0
          ? { pinnedRightFields: projectedGridCols.PinnedRightFields }
          : {}),
      };
      const idx = serializedConfigs.findIndex((entry) => UUIDsEqual(entry.viewTypeId, option.viewTypeId));
      if (idx >= 0) {
        serializedConfigs[idx] = { viewTypeId: option.viewTypeId, config: enrichedConfig };
      } else {
        serializedConfigs.push({ viewTypeId: option.viewTypeId, config: enrichedConfig });
      }
    }
    const existingUniversal = sanitizedExisting?.universalSettings ?? null;
    const mergedUniversal =
      projectedGridCols.FieldOverrides.length > 0
        ? { ...(existingUniversal ?? {}), fieldOverrides: projectedGridCols.FieldOverrides }
        : existingUniversal;
    // Do NOT copy FilterText into universalSettings.searchText: <mj-entity-viewer> already filters
    // the rows before passing them to <mj-data-viewer>, so forwarding searchText double-filters them.
    const nextCanonical = BuildCanonicalDisplayConfiguration({
      ViewTypeConfigs: serializedConfigs,
      EnabledViewTypeIds: sanitizedExisting?.enabledViewTypeIds,
      SortState: this.InternalSortState,
      ExistingUniversal: mergedUniversal,
    });
    const nextConfigSig = ComputeSafeDisplayConfigSignature(nextCanonical);
    if (nextConfigSig !== this.lastCanonicalDisplayConfigSignature) {
      this.CanonicalDisplayConfig = nextCanonical;
      this.lastCanonicalDisplayConfigSignature = nextConfigSig;
    }
    const nextSchemaKey = `${entity.ID}::${provider?.CurrentUser?.ID ?? ''}`;
    if (!this.EntitySchema || nextSchemaKey !== this.cachedEntitySchemaKey) {
      this.EntitySchema = BuildEntityDatasetSchemaSafe(entity, provider?.CurrentUser ?? null);
      this.cachedEntitySchemaKey = nextSchemaKey;
    }

    this.UseDataViewerHost = ShouldMountInDataViewer(option, storedConfig, this.DataViewerMode);
    if (this.UseDataViewerHost) {
      this.DataViewerActiveViewType = ResolveDataViewerActiveViewType(
        option,
        this.CanonicalDisplayConfig,
        this.ViewTypeRowsForDataViewer,
      );
      if (this.DataViewerActiveViewType !== 'Grid' && this.IsMultiSelectMode) {
        this.IsMultiSelectMode = false;
        this.DataViewerSelectedKeys = [];
      }
      if (option?.descriptor.RequiresAllRecords === true || this.DataViewerActiveViewType === 'Gantt') {
        this._loadAllRecords = true;
      }
    }
  }

  /** Cycle-safe JSON signature delegating to ancestor-stack serializer {@link ComputeSafeDisplayConfigSignature}. */
  private computeSafeDisplayConfigSignature(config: IDisplayConfiguration): string {
    return ComputeSafeDisplayConfigSignature(config);
  }

  /** Persists canonical `IDisplayConfiguration` onto `MJ: User Views.DisplayState` or per-user settings, stripping transient `searchText`. */
  private async persistCanonicalDisplayConfig(config: IDisplayConfiguration): Promise<boolean> {
    const sanitized = StripUniversalSearchText(config) ?? { viewTypeConfigs: [] };
    this.CanonicalDisplayConfig = sanitized;
    this.lastCanonicalDisplayConfigSignature = ComputeSafeDisplayConfigSignature(sanitized);
    for (const entry of sanitized.viewTypeConfigs ?? []) {
      const canonicalId = this.resolveCanonicalViewTypeId(entry.viewTypeId);
      this.viewTypeConfigById.Set(canonicalId, {
        viewTypeId: canonicalId,
        config: entry.config,
      });
      this.deleteAliasEntriesFromConfigMap(canonicalId);
    }
    const target = this.persistenceTarget();
    if (target === 'record' && this._viewEntity) {
      const existing = (this._viewEntity.DisplayStateObject ?? { defaultMode: 'grid' }) as unknown as Record<string, unknown>;
      const merged: Record<string, unknown> = {
        ...existing,
        ...(sanitized.enabledViewTypeIds ? { enabledViewTypeIds: sanitized.enabledViewTypeIds } : {}),
        ...(sanitized.viewTypeConfigs ? { viewTypeConfigs: sanitized.viewTypeConfigs } : {}),
      };
      if (sanitized.universalSettings) {
        merged['universalSettings'] = sanitized.universalSettings;
      } else {
        delete merged['universalSettings'];
      }
      this._viewEntity.DisplayStateObject = merged as unknown as MJUserViewEntityExtended['DisplayStateObject'];
      await this.saveViewEntity(this._viewEntity);
      return true;
    }
    if (target === 'user-settings') {
      this.saveDefaultViewSetting(true);
      return true;
    }
    return false;
  }

  /** Handles canonical `IDisplayConfiguration` updates emitted by `<mj-data-viewer>`. */
  public OnDataViewerDisplayConfigChange(config: IDisplayConfiguration): void {
    const sanitized = StripUniversalSearchText(config) ?? config;
    const nextSig = ComputeSafeDisplayConfigSignature(sanitized);
    if (nextSig === this.lastCanonicalDisplayConfigSignature) {
      return;
    }
    const activeViewTypeId = this.ActiveViewTypeOption?.viewTypeId ?? this.DataViewerActiveViewType;
    const mergedGridState =
      this.DataViewerActiveViewType === 'Grid' && sanitized.universalSettings?.fieldOverrides?.length
        ? MergeFieldOverridesIntoGridState(
            this.resolveCanonicalGridState({}),
            sanitized.universalSettings.fieldOverrides,
            this.EffectiveEntity,
          )
        : null;
    const emittedPayload: Record<string, unknown> = {
      ...(sanitized as unknown as Record<string, unknown>),
      ...(mergedGridState ? { gridState: mergedGridState } : {}),
    };
    const before: ViewTypeConfigChangeEventArgs = {
      ViewTypeID: activeViewTypeId,
      Config: emittedPayload,
      Cancel: false,
    };
    this.BeforeViewTypeConfigChange.emit(before);
    if (before.Cancel) {
      return;
    }
    if (mergedGridState) {
      this._gridState = mergedGridState;
      this._gridStateFromRenderer = true;
    }
    this.CanonicalDisplayConfig = sanitized;
    this.lastCanonicalDisplayConfigSignature = nextSig;
    for (const entry of sanitized.viewTypeConfigs ?? []) {
      const canonicalId = this.resolveCanonicalViewTypeId(entry.viewTypeId);
      this.viewTypeConfigById.Set(canonicalId, {
        viewTypeId: canonicalId,
        config: entry.config,
      });
      this.deleteAliasEntriesFromConfigMap(canonicalId);
    }
    // If live Chart/Pivot studio or Display & Drill-Downs edits changed the required field set
    // (e.g. picking a new categoryField/valueField or adding a Dashboard detail panel), refresh in
    // place so the dataset immediately projects the newly required columns.
    this.refreshIfRequiredFieldsChanged(sanitized);
    if (this.AutoSaveView) {
      void this.persistCanonicalDisplayConfig(sanitized);
    }
    this.AfterViewTypeConfigChange.emit({
      ViewTypeID: activeViewTypeId,
      Config: emittedPayload,
      Cancel: false,
    });
  }

  /** Handles `<mj-data-viewer>` `AfterRowSelect` by forwarding `RecordSelected`. */
  public OnDataViewerRowSelect(args: DataViewerRowEventArgs): void {
    if (this.IsMultiSelectMode) {
      return;
    }
    this.onDynamicRecordSelected(args.Row);
  }

  /** Handles `<mj-data-viewer>` `AfterRowOpen` by forwarding `RecordOpened`. */
  public OnDataViewerRowOpen(args: DataViewerRowEventArgs): void {
    this.onDynamicRecordOpened(args.Row);
  }

  /** Handles `<mj-data-viewer>` `BeforeRelatedRecordOpen` by forwarding `OpenRelatedRecordRequested`. */
  public OnDataViewerRelatedRecordOpen(args: DataViewerRelatedRecordEventArgs): void {
    this.OpenRelatedRecordRequested.emit(ToViewRelatedRecordNavigation(args));
  }

  /** Handles `<mj-data-viewer>` `DrilldownRequested` by forwarding `DrilldownToGridRequested`. */
  public OnDataViewerDrilldownRequested(req: DataViewerDrilldownRequest): void {
    this.DrilldownToGridRequested.emit(ToViewDrilldownFilterRequest(req));
  }

  /** Handles `<mj-data-viewer>` `DataRequest` by forwarding into the viewer's data-loading path. */
  public OnDataViewerDataRequest(req: DataViewerDataRequest): void {
    this.onDynamicDataRequest(ToViewDataRequest(req));
  }

  /** Handles `<mj-data-viewer>` `SelectionChange`. */
  public OnDataViewerSelectionChange(keys: string[]): void {
    this.DataViewerSelectedKeys = [...keys];
  }

  /** Builds the normalized `UserInfoEngine` setting key for per-entity Master-Detail row height. */
  public BuildDetailRowHeightSettingKey(entityName: string): string {
    const replaced = entityName.trim().replace(/[^a-zA-Z0-9._-]+/g, '_');
    let start = 0;
    let end = replaced.length;
    while (start < end && replaced.charCodeAt(start) === 95) start++;
    while (end > start && replaced.charCodeAt(end - 1) === 95) end--;
    const normalized = replaced.slice(start, end);
    return `${EntityViewerComponent.DETAIL_ROW_HEIGHT_SETTING_PREFIX}${normalized || 'Default'}`;
  }

  /** Loads the current entity's persisted detail row height from `UserInfoEngine.Instance` (never `localStorage`). */
  private loadPreferredDetailRowHeight(): void {
    const entityName = this.EffectiveEntity?.Name?.trim() ?? '';
    if (!entityName) {
      this.PreferredDetailRowHeightPx = null;
      this.loadedDetailHeightEntityKey = '';
      return;
    }
    const settingKey = this.BuildDetailRowHeightSettingKey(entityName);
    if (settingKey === this.loadedDetailHeightEntityKey) {
      return;
    }
    this.loadedDetailHeightEntityKey = settingKey;
    try {
      const raw = UserInfoEngine.Instance?.GetSetting(settingKey);
      const parsed = raw ? Number(raw.trim()) : NaN;
      this.PreferredDetailRowHeightPx = Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
    } catch {
      this.PreferredDetailRowHeightPx = null;
    }
  }

  /** Persists or clears the user's chosen Master-Detail row height per entity via `UserInfoEngine.Instance`. */
  public OnDataViewerDetailRowHeightChanged(heightPx: number | null): void {
    const normalized = typeof heightPx === 'number' && Number.isFinite(heightPx) && heightPx > 0 ? Math.round(heightPx) : null;
    this.PreferredDetailRowHeightPx = normalized;
    const entityName = this.EffectiveEntity?.Name?.trim() ?? '';
    if (!entityName) {
      return;
    }
    const settingKey = this.BuildDetailRowHeightSettingKey(entityName);
    this.loadedDetailHeightEntityKey = settingKey;
    const engine = UserInfoEngine.Instance;
    if (!engine) {
      return;
    }
    if (normalized !== null) {
      if (typeof engine.SetSetting === 'function') {
        void engine.SetSetting(settingKey, String(normalized)).catch(() => undefined);
      }
    } else if (typeof engine.DeleteSetting === 'function') {
      void engine.DeleteSetting(settingKey).catch(() => undefined);
    } else if (typeof engine.SetSetting === 'function') {
      void engine.SetSetting(settingKey, '').catch(() => undefined);
    }
  }

  // ── L3A Feature Parity: Pagination, Aggregates, Density, Bulk Actions & Mutation Persistence ──

  /** True when the Grid view is active inside `<mj-data-viewer>` and server-side pagination should render. */
  public get ShowDataViewerPager(): boolean {
    if (!this.UseDataViewerHost || this.DataViewerActiveViewType !== 'Grid') return false;
    if (this._records) return false;
    const gridCfg = this.getActiveDataViewerViewConfig();
    if (gridCfg['showPager'] === false) return false;
    return this.TotalRecordCount > this.CurrentPageSize || this.CurrentPageNumber > 1;
  }

  private refreshAggregateCachesIfNeeded(): void {
    const isGrid = this.UseDataViewerHost && this.DataViewerActiveViewType === 'Grid';
    if (!isGrid) {
      if (this.cachedAggSig !== 'inactive') {
        this.cachedAggSig = 'inactive';
        this.cachedCardAggregates = [];
        this.cachedColumnAggregates = [];
      }
      return;
    }
    const gridState = this.resolveCanonicalGridState({});
    const exprs = (gridState?.aggregates?.expressions ?? []).filter(
      (a) => a.enabled !== false && Boolean(a.expression?.trim()),
    );
    const sig = exprs
      .map(
        (a) =>
          `${a.id ?? ''}:${a.expression}:${a.displayType ?? 'card'}:${a.label ?? ''}:${JSON.stringify(a.format ?? null)}:${JSON.stringify(a.conditionalStyles ?? null)}`,
      )
      .join('|');
    if (sig !== this.cachedAggSig) {
      this.cachedAggSig = sig;
      this.cachedCardAggregates = exprs.filter((a) => a.displayType !== 'column');
      this.cachedColumnAggregates = exprs.filter((a) => a.displayType === 'column');
    }
  }

  /** Enabled card-style aggregates from canonical `GridState.aggregates` rendered in `<mj-aggregate-panel>` (Grid view only). */
  public get ActiveCardAggregates(): ViewGridAggregate[] {
    this.refreshAggregateCachesIfNeeded();
    return this.cachedCardAggregates;
  }

  /** Enabled column-style (footer) aggregates rendered in the Grid footer summary strip (Grid view only). */
  public get ActiveColumnAggregates(): ViewGridAggregate[] {
    this.refreshAggregateCachesIfNeeded();
    return this.cachedColumnAggregates;
  }

  /** Formats a column-type footer aggregate value safely (never throws on invalid currencyCode; handles booleans & ISO dates). */
  public FormatColumnAggregateValue(agg: ViewGridAggregate): string {
    const key = agg.id || agg.expression;
    const val = this.AggregateValues.get(key);
    if (val === null || val === undefined) return '—';
    if (typeof val === 'boolean') return val ? 'Yes' : 'No';
    const fmt = agg.format;
    const prefix = fmt?.prefix ?? '';
    const suffix = fmt?.suffix ?? '';
    if (val instanceof Date) {
      if (Number.isNaN(val.getTime())) return String(val);
      const isUtcMidnight =
        val.getUTCHours() === 0 &&
        val.getUTCMinutes() === 0 &&
        val.getUTCSeconds() === 0 &&
        val.getUTCMilliseconds() === 0;
      return isUtcMidnight
        ? val.toLocaleDateString(undefined, { timeZone: 'UTC' })
        : val.toLocaleDateString();
    }
    if (typeof val === 'string') {
      const bareDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val.trim());
      if (bareDateMatch) {
        const y = Number(bareDateMatch[1]);
        const m = Number(bareDateMatch[2]);
        const d = Number(bareDateMatch[3]);
        const localCal = new Date(y, m - 1, d);
        if (localCal.getFullYear() === y && localCal.getMonth() === m - 1 && localCal.getDate() === d) {
          return localCal.toLocaleDateString();
        }
        return `${prefix}${val}${suffix}`;
      }
      if (/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0+)?(?:Z|\+00:00)$/i.test(val.trim())) {
        const utcDate = new Date(val.trim());
        if (!Number.isNaN(utcDate.getTime())) {
          return utcDate.toLocaleDateString(undefined, { timeZone: 'UTC' });
        }
      }
      if (/^\d{4}-\d{2}-\d{2}T/.test(val.trim())) {
        const parsed = new Date(val.trim());
        if (!Number.isNaN(parsed.getTime())) {
          return parsed.toLocaleDateString();
        }
      }
    }
    if (typeof val === 'number') {
      const options: Intl.NumberFormatOptions = {
        minimumFractionDigits: fmt?.decimals ?? 0,
        maximumFractionDigits: fmt?.decimals ?? 2,
        useGrouping: fmt?.thousandsSeparator !== false,
      };
      if (fmt?.currencyCode) {
        options.style = 'currency';
        options.currency = fmt.currencyCode;
      }
      try {
        return `${prefix}${new Intl.NumberFormat(undefined, options).format(val)}${suffix}`;
      } catch {
        return `${prefix}${val.toLocaleString()}${suffix}`;
      }
    }
    return `${prefix}${String(val)}${suffix}`;
  }

  /** Position of the aggregate panel (`'right'` or `'bottom'`). */
  public get AggregatePanelPosition(): 'right' | 'bottom' {
    const gridState = this.resolveCanonicalGridState({});
    return gridState?.aggregates?.display?.cardPosition === 'right' ? 'right' : 'bottom';
  }

  /** Collects exact canonical key forms for a row once (never widens composite-PK rows to a partial first-PK match). */
  private collectRowMatchKeysLower(row: DisplayRecord, entity: EntityInfo): string[] {
    const keys: string[] = [];
    if (this.EntitySchema) {
      const dvKey = BuildRowKey(row, this.EntitySchema);
      if (dvKey) keys.push(dvKey.toLowerCase());
    }
    const pk = BuildPkString(row as ViewingRecord, entity);
    if (pk) keys.push(pk.toLowerCase());
    if (entity.PrimaryKeys.length === 1) {
      const pkName = entity.FirstPrimaryKey?.Name; // first-pk-ok: guarded by entity.PrimaryKeys.length === 1 above
      if (pkName) {
        const raw = row[pkName];
        if (raw !== undefined && raw !== null && String(raw).length > 0) {
          keys.push(String(raw).toLowerCase());
        }
      }
    }
    return keys;
  }

  /** Matches a row against a data-viewer key (single-PK or composite-PK). */
  private doesRowMatchKey(row: DisplayRecord, targetLower: string, entity: EntityInfo): boolean {
    return this.collectRowMatchKeysLower(row, entity).includes(targetLower);
  }

  /** Referentially stable selected record objects matching `DataViewerSelectedKeys` (O(rows), invalidated on row-array change). */
  public get SelectedDisplayRecords(): DisplayRecord[] {
    const entity = this.EffectiveEntity;
    const rows = this.DisplayRows;
    if (!entity || this.DataViewerSelectedKeys.length === 0 || rows.length === 0) {
      if (this.cachedSelectedRows.length > 0 || this.cachedSelectedRowsSource !== null) {
        this.cachedSelectedRows = [];
        this.cachedSelectedRowsKey = '';
        this.cachedSelectedRowsSource = null;
      }
      return this.cachedSelectedRows;
    }
    const cacheKey = `${entity.ID}::${this.DataViewerSelectedKeys.join(' ')}`;
    if (rows === this.cachedSelectedRowsSource && cacheKey === this.cachedSelectedRowsKey) {
      return this.cachedSelectedRows;
    }
    const selectedSet = new Set(this.DataViewerSelectedKeys.map((k) => k.toLowerCase()));
    const matched: DisplayRecord[] = [];
    for (const row of rows) {
      const rowKeys = this.collectRowMatchKeysLower(row, entity);
      if (rowKeys.some((k) => selectedSet.has(k))) {
        matched.push(row);
      }
    }
    this.cachedSelectedRowsKey = cacheKey;
    this.cachedSelectedRowsSource = rows;
    this.cachedSelectedRows = matched;
    return this.cachedSelectedRows;
  }

  public get CanUpdateEntity(): boolean {
    const entity = this.EffectiveEntity;
    const user = this.ProviderToUse?.CurrentUser;
    return Boolean(entity && user && entity.GetUserPermisions(user).CanUpdate);
  }

  public get CanBulkEditEntity(): boolean {
    const entity = this.EffectiveEntity;
    const user = this.ProviderToUse?.CurrentUser;
    if (!entity || !user) return false;
    const auths = this.ProviderToUse?.Authorizations;
    if (
      Array.isArray(auths) &&
      auths.some(
        (a) =>
          a.Name.toLowerCase() === BULK_EDIT_AUTH_NAMES.Quick.toLowerCase() ||
          a.Name.toLowerCase() === BULK_EDIT_AUTH_NAMES.Root.toLowerCase(),
      )
    ) {
      return BulkEditAuthPolicy.ResolveCapabilities(entity, user, this.ProviderToUse).CanQuickEdit;
    }
    return this.CanUpdateEntity;
  }

  public get CanDeleteEntity(): boolean {
    const entity = this.EffectiveEntity;
    const user = this.ProviderToUse?.CurrentUser;
    return Boolean(entity && user && entity.GetUserPermisions(user).CanDelete);
  }

  private doesSelectedRecordIdMatchKey(selectedRecordId: string, existingKey: string): boolean {
    const a = selectedRecordId.trim().toLowerCase();
    const b = existingKey.trim().toLowerCase();
    if (!a || !b) return false;
    if (a === b) return true;
    // Compare single-PK concatenated format ("ID|<val>") against raw key ("<val>").
    const pipeA = a.indexOf('|');
    if (pipeA > 0 && a.indexOf('||') === -1 && a.slice(pipeA + 1) === b) {
      return true;
    }
    const pipeB = b.indexOf('|');
    if (pipeB > 0 && b.indexOf('||') === -1 && b.slice(pipeB + 1) === a) {
      return true;
    }
    return false;
  }

  public get AllowGridMultiSelect(): boolean {
    if (!this.UseDataViewerHost || this.DataViewerActiveViewType !== 'Grid') return false;
    if (this.EffectiveConfig.gridShowBulkActionBar === false) return false;
    const cfg = this.getActiveDataViewerViewConfig();
    if (cfg['allowMultiSelect'] === false) return false;
    const selMode = cfg['selectionMode'];
    if (selMode === 'none' || selMode === 'single') return false;
    return true;
  }

  public get ShowL3GridTopBar(): boolean {
    return this.AllowGridMultiSelect || this.ShowL3GridDensitySelector;
  }

  public ToggleGridMultiSelectMode(): void {
    if (!this.AllowGridMultiSelect) return;
    this.SetGridMultiSelectMode(!this.IsMultiSelectMode);
  }

  public SetGridMultiSelectMode(active: boolean): void {
    const next = this.AllowGridMultiSelect ? Boolean(active) : false;
    if (next === this.IsMultiSelectMode) return;
    this.IsMultiSelectMode = next;
    if (!next) {
      this.DataViewerSelectedKeys = [];
    }
    this.cdr.markForCheck();
  }

  public OnDataViewerMultiSelectActiveChanged(active: boolean): void {
    this.SetGridMultiSelectMode(active);
  }

  public get ShowL3GridBulkActionBar(): boolean {
    if (!this.UseDataViewerHost || this.DataViewerActiveViewType !== 'Grid') return false;
    if (this.EffectiveConfig.gridShowBulkActionBar === false) return false;
    return this.DataViewerSelectedKeys.length > 0 && (this.IsMultiSelectMode || this.DataViewerSelectedKeys.length > 1);
  }

  public get ShowL3GridDensitySelector(): boolean {
    if (!this.UseDataViewerHost || this.DataViewerActiveViewType !== 'Grid') return false;
    return Boolean(this.EffectiveConfig.gridShowDensitySelector);
  }

  public get ActiveGridDensity(): GridDensityMode {
    const cfg = this.getActiveDataViewerViewConfig();
    const raw = cfg['density'] as GridDensityMode | undefined;
    return raw ?? this.EffectiveConfig.gridDensity ?? 'comfortable';
  }

  public get MutationProvider(): (GridMutationProvider & IMetadataProvider) | null {
    return (this.ProviderToUse as (GridMutationProvider & IMetadataProvider) | null) ?? null;
  }

  public SetGridDensity(density: GridDensityMode): void {
    const activeViewTypeId = this.ActiveViewTypeOption?.viewTypeId ?? this.DataViewerActiveViewType;
    this.AfterViewTypeConfigChange.emit({
      ViewTypeID: activeViewTypeId,
      Config: { density },
      Cancel: false,
    });
  }

  public OnBulkEditRequested(): void {
    if (!this.CanBulkEditEntity || this.SelectedDisplayRecords.length === 0) return;
    this.ShowBulkEditDialog = true;
    this.cdr.markForCheck();
  }

  public OnBulkEditCompleted(result: BulkExecuteFieldRulesOutput | BulkFieldEditResult): void {
    this.ShowBulkEditDialog = false;
    const updatedCount = 'UpdatedCount' in result ? result.UpdatedCount : result.updatedCount;
    if (updatedCount > 0) {
      MJNotificationService.Instance.CreateSimpleNotification(
        `Updated ${updatedCount} record${updatedCount === 1 ? '' : 's'}.`,
        'success',
        3000,
      );
      this.DataViewerSelectedKeys = [];
      this.IsMultiSelectMode = false;
      this.RefreshInPlace();
    }
    this.cdr.markForCheck();
  }

  public OnBulkAddToListRequested(): void {
    const entity = this.EffectiveEntity;
    if (!entity) return;
    const selected = this.SelectedDisplayRecords;
    const keys: string[] = [];
    const displayNames: string[] = [];
    const nameField = entity.NameField?.Name;
    for (const r of selected) {
      // ListDetail.RecordID must cast to the single PK type. Only composite keys need the field names.
      const key = BuildCompositeKey(r, entity).ToCompactURLSegment();
      if (!key) continue;
      keys.push(key);
      const rawName = nameField ? r[nameField] : undefined;
      displayNames.push(rawName != null && String(rawName).trim().length > 0 ? String(rawName) : key);
    }
    if (keys.length === 0) return;
    this.AddToListDialogConfig = {
      mode: 'add',
      entityId: entity.ID,
      entityName: entity.Name,
      recordIds: keys,
      recordDisplayNames: displayNames,
    };
    this.ShowAddToListDialog = true;
    this.cdr.markForCheck();
  }

  public OnAddToListClosed(): void {
    this.ShowAddToListDialog = false;
    this.cdr.markForCheck();
  }

  public OnBulkDeleteRequested(): void {
    const count = this.SelectedDisplayRecords.length;
    if (!this.CanDeleteEntity || count === 0) return;
    this.DeleteConfirmMessage = `Delete ${count} selected ${this.EffectiveEntity?.Name ?? 'record'}${count === 1 ? '' : 's'}? This action cannot be undone.`;
    this.ShowDeleteConfirmDialog = true;
    this.cdr.markForCheck();
  }

  public async OnBulkDeleteConfirmed(): Promise<void> {
    this.ShowDeleteConfirmDialog = false;
    const entity = this.EffectiveEntity;
    const provider = this.ProviderToUse;
    if (!entity || !provider) return;
    const targets = this.SelectedDisplayRecords;
    const outcome = await DeleteEntityViewerRecords({
      Entity: entity,
      Records: targets,
      Provider: provider,
      ContextUser: provider.CurrentUser,
    });
    if (outcome.DeletedCount > 0) {
      MJNotificationService.Instance.CreateSimpleNotification(
        `Deleted ${outcome.DeletedCount} record${outcome.DeletedCount === 1 ? '' : 's'}.`,
        'success',
        3000,
      );
      this.DataViewerSelectedKeys = [];
      this.IsMultiSelectMode = false;
      this.RefreshInPlace();
    }
    if (outcome.FailedCount > 0) {
      MJNotificationService.Instance.CreateSimpleNotification(
        outcome.ErrorMessage ?? `Failed to delete ${outcome.FailedCount} record(s).`,
        'error',
        5000,
      );
    }
    this.cdr.markForCheck();
  }

  public OnClearDataViewerSelection(): void {
    this.DataViewerSelectedKeys = [];
    this.cdr.markForCheck();
  }

  // ── L3A Mutation Persistence Handlers (Grid, Kanban, Calendar, Gantt, Hierarchy) ──

  public async OnDataViewerCellEdit(args: DataViewerCellEditEventArgs): Promise<void> {
    await this.applyAndPersistMutation(args.RowKey, BuildCellEditPatch(args), args.Row);
  }

  public async OnDataViewerCardMove(args: DataViewerKanbanMoveEventArgs): Promise<void> {
    const patch = BuildKanbanMovePatch(args, this.getActiveDataViewerViewConfig());
    await this.applyAndPersistMutation(args.CardID, patch);
  }

  public async OnDataViewerEventMove(args: DataViewerEventMoveEventArgs): Promise<void> {
    await this.applyAndPersistMutation(args.EventKey, BuildCalendarPatch(args));
  }

  public async OnDataViewerEventResize(args: DataViewerEventResizeEventArgs): Promise<void> {
    await this.applyAndPersistMutation(args.EventKey, BuildCalendarPatch(args));
  }

  public async OnDataViewerTaskReschedule(args: DataViewerTaskRescheduleEventArgs): Promise<void> {
    const patch = BuildGanttDatePatch(args, this.getActiveDataViewerViewConfig(), this.EntitySchema);
    await this.applyAndPersistMutation(args.TaskID, patch);
  }

  public async OnDataViewerTaskResize(args: DataViewerTaskResizeEventArgs): Promise<void> {
    const patch = BuildGanttDatePatch(args, this.getActiveDataViewerViewConfig(), this.EntitySchema);
    await this.applyAndPersistMutation(args.TaskID, patch);
  }

  public async OnDataViewerProgressChange(args: DataViewerProgressChangeEventArgs): Promise<void> {
    const patch = BuildGanttProgressPatch(args, this.getActiveDataViewerViewConfig(), this.EntitySchema);
    await this.applyAndPersistMutation(args.TaskID, patch);
  }

  public async OnDataViewerLinkCreate(args: DataViewerLinkEventArgs): Promise<void> {
    const targetRec = this.findDisplayRowByKey(args.TargetTaskID);
    if (!targetRec) return;
    const patch = BuildGanttLinkPatch(args, targetRec, this.getActiveDataViewerViewConfig(), this.EntitySchema);
    await this.applyAndPersistMutation(args.TargetTaskID, patch, targetRec);
  }

  public async OnDataViewerNodeReparent(args: DataViewerNodeReparentEventArgs): Promise<void> {
    await this.applyAndPersistMutation(args.NodeID, BuildNodeReparentPatch(args));
  }

  public async OnDataViewerQuickCreate(args: DataViewerQuickCreateEventArgs): Promise<void> {
    const entity = this.EffectiveEntity;
    const provider = this.ProviderToUse;
    if (!entity || !provider) return;
    const epoch = this.entityEpoch;
    const values = BuildQuickCreateFieldValues(args, entity, this.getActiveDataViewerViewConfig(), this.EntitySchema);
    const outcome = await PersistEntityViewerQuickCreate({
      Entity: entity,
      Values: values,
      Provider: provider,
      ContextUser: provider.CurrentUser,
    });
    if (this.isDestroyed) return;
    if (!outcome.Success) {
      MJNotificationService.Instance.CreateSimpleNotification(
        outcome.ErrorMessage ?? `Failed to create ${entity.Name} record.`,
        'error',
        5000,
      );
      return;
    }
    if (epoch !== this.entityEpoch) return;
    this.Refresh();
  }

  private getActiveDataViewerViewConfig(): Record<string, unknown> {
    const activeId = this.ActiveViewTypeOption?.viewTypeId ?? this.DataViewerActiveViewType;
    const entry = this.CanonicalDisplayConfig?.viewTypeConfigs?.find(
      (e) => UUIDsEqual(e.viewTypeId, activeId) || e.viewTypeId.toLowerCase() === this.DataViewerActiveViewType.toLowerCase(),
    );
    return (entry?.config ?? {}) as Record<string, unknown>;
  }

  private findDisplayRowByKey(rowKey: string): DisplayRecord | null {
    const entity = this.EffectiveEntity;
    if (!entity || !rowKey) return null;
    const target = rowKey.toLowerCase();
    for (const row of this.DisplayRows) {
      if (this.doesRowMatchKey(row, target, entity)) {
        return row;
      }
    }
    return null;
  }

  private async applyAndPersistMutation(
    rowKey: string,
    patch: Readonly<Record<string, unknown>>,
    explicitRecord?: DisplayRecord | null,
  ): Promise<void> {
    const entity = this.EffectiveEntity;
    const provider = this.ProviderToUse;
    if (!entity || !provider || Object.keys(patch).length === 0) return;
    const originalRecord = explicitRecord ?? this.findDisplayRowByKey(rowKey);
    if (!originalRecord) {
      MJNotificationService.Instance.CreateSimpleNotification(
        `Could not locate ${entity.Name} record to save changes.`,
        'error',
        5000,
      );
      return;
    }

    const epoch = this.entityEpoch;
    const rowSeqKey = rowKey.toLowerCase();
    const mutationSeq = (this.rowMutationSeq.get(rowSeqKey) ?? 0) + 1;
    this.rowMutationSeq.set(rowSeqKey, mutationSeq);
    const snapshot = { ...originalRecord };
    const outcome = await PersistEntityViewerPatch({
      Entity: entity,
      Record: snapshot,
      Patch: patch,
      Provider: provider,
      ContextUser: provider.CurrentUser,
    });
    if (this.isDestroyed) return;
    const isCurrentEntity = epoch === this.entityEpoch;
    const isLatestForRow = isCurrentEntity && this.rowMutationSeq.get(rowSeqKey) === mutationSeq;

    if (!outcome.Success) {
      if (isLatestForRow) {
        // Restore prior record snapshot cleanly without clobbering any newer mutation on the same row
        this.replaceRecordInInternalList(entity, rowKey, snapshot);
      }
      MJNotificationService.Instance.CreateSimpleNotification(
        outcome.ErrorMessage ?? `Failed to save ${entity.Name} change.`,
        'error',
        5000,
      );
      if (isCurrentEntity) {
        this.cdr.markForCheck();
      }
      return;
    }

    if (!isCurrentEntity) return;
    if (outcome.UpdatedRecord && isLatestForRow) {
      this.replaceRecordInInternalList(entity, rowKey, outcome.UpdatedRecord);
      this.cdr.markForCheck();
    }
  }

  private replaceRecordInInternalList(entity: EntityInfo, rowKey: string, replacement: DisplayRecord): void {
    const target = rowKey.toLowerCase();
    const list = this._records ?? this.InternalRecords;
    let changed = false;
    const next = list.map((rec) => {
      const recObj = rec as unknown as DisplayRecord;
      if (this.doesRowMatchKey(recObj, target, entity)) {
        changed = true;
        return { ...recObj, ...replacement } as unknown as (typeof list)[number];
      }
      return rec;
    });
    if (changed) {
      if (this._records) {
        this._records = next;
      } else {
        this.InternalRecords = next;
      }
      this.cachedSelectedRowsKey = '';
    }
  }
}
