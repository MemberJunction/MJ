import { EntityInfo, type CompositeFilterDescriptor } from '@memberjunction/core';
import type {
  MJUserViewEntityExtended,
  MJUserViewEntity_IGridAggregatesConfig,
  MJUserViewEntity_IGridColumnSetting,
  MJUserViewEntity_IGridSortSetting,
  ViewGridState,
} from '@memberjunction/core-entities';
import type { ExtendedCompositeFilterDescriptor } from '../filters/filter-pill.adapter.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/**
 * Immutable snapshot of baseline (saved) vs draft (unpersisted) state for a viewing workspace session.
 */
export interface WorkspaceDraftSnapshot {
  /** Target entity ID. */
  EntityID: string;
  /** Backing saved view ID, or `null` when browsing the unsaved default view. */
  ViewID: string | null;
  /** Saved filter baseline. */
  BaselineFilter: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null;
  /** Current working draft filter. */
  DraftFilter: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null;
  /** Saved grid column layout baseline. */
  BaselineColumns: readonly MJUserViewEntity_IGridColumnSetting[];
  /** Current working draft column layout. */
  DraftColumns: readonly MJUserViewEntity_IGridColumnSetting[];
  /** Saved sort settings baseline. */
  BaselineSort: readonly MJUserViewEntity_IGridSortSetting[];
  /** Current working draft sort settings. */
  DraftSort: readonly MJUserViewEntity_IGridSortSetting[];
  /** Saved aggregate configuration baseline. */
  BaselineAggregates: MJUserViewEntity_IGridAggregatesConfig | null;
  /** Current working draft aggregate configuration. */
  DraftAggregates: MJUserViewEntity_IGridAggregatesConfig | null;
  /** Saved alternate base view semantic name. */
  BaselineAlternateBaseView: string | null;
  /** Current working draft alternate base view semantic name. */
  DraftAlternateBaseView: string | null;
  /** Saved `MJ: View Types` row ID. */
  BaselineViewTypeID: string | null;
  /** Current working draft `MJ: View Types` row ID. */
  DraftViewTypeID: string | null;
}

/**
 * Framework-agnostic L0 state model tracking unpersisted draft edits (filter, columns, sort,
 * aggregates, alternate base view, and view type) against a saved view or default layout baseline.
 */
export class WorkspaceDraftState {
  private readonly snapshot: WorkspaceDraftSnapshot;

  private constructor(snapshot: WorkspaceDraftSnapshot) {
    this.snapshot = snapshot;
  }

  /**
   * Initializes a clean {@link WorkspaceDraftState} from an entity and optional saved `UserView`
   * (or default grid state when `view` is `null`).
   */
  public static FromView(
    entityInfo: EntityInfo,
    view: MJUserViewEntityExtended | null,
    defaultGridState?: ViewGridState | null
  ): WorkspaceDraftState {
    const parsedGrid = view ? parseSafeGridState(view) : (defaultGridState ?? null);
    const parsedFilter = view ? parseSafeFilterState(view) : null;
    const columns = cloneArray(parsedGrid?.columnSettings ?? []);
    const sort = resolveBaselineSort(view, parsedGrid);
    const aggregates = parsedGrid?.aggregates ? deepClone(parsedGrid.aggregates) : null;
    const altBaseView = view?.AlternateBaseView?.trim() || null;
    const viewTypeId = view?.ViewTypeID?.trim() || null;

    return new WorkspaceDraftState({
      EntityID: entityInfo.ID,
      ViewID: view?.ID ?? null,
      BaselineFilter: parsedFilter ? deepClone(parsedFilter) : null,
      DraftFilter: parsedFilter ? deepClone(parsedFilter) : null,
      BaselineColumns: columns,
      DraftColumns: cloneArray(columns),
      BaselineSort: sort,
      DraftSort: cloneArray(sort),
      BaselineAggregates: aggregates,
      DraftAggregates: aggregates ? deepClone(aggregates) : null,
      BaselineAlternateBaseView: altBaseView,
      DraftAlternateBaseView: altBaseView,
      BaselineViewTypeID: viewTypeId,
      DraftViewTypeID: viewTypeId,
    });
  }

  public get EntityID(): string {
    return this.snapshot.EntityID;
  }

  public get ViewID(): string | null {
    return this.snapshot.ViewID;
  }

  public get DraftFilter(): CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null {
    return this.snapshot.DraftFilter;
  }

  public get DraftColumns(): readonly MJUserViewEntity_IGridColumnSetting[] {
    return this.snapshot.DraftColumns;
  }

  public get DraftSort(): readonly MJUserViewEntity_IGridSortSetting[] {
    return this.snapshot.DraftSort;
  }

  public get DraftAggregates(): MJUserViewEntity_IGridAggregatesConfig | null {
    return this.snapshot.DraftAggregates;
  }

  public get DraftAlternateBaseView(): string | null {
    return this.snapshot.DraftAlternateBaseView;
  }

  public get DraftViewTypeID(): string | null {
    return this.snapshot.DraftViewTypeID;
  }

  public get HasFilterChanges(): boolean {
    return canonicalJson(this.snapshot.DraftFilter) !== canonicalJson(this.snapshot.BaselineFilter);
  }

  public get HasColumnChanges(): boolean {
    return canonicalJson(this.snapshot.DraftColumns) !== canonicalJson(this.snapshot.BaselineColumns);
  }

  public get HasSortChanges(): boolean {
    return canonicalJson(this.snapshot.DraftSort) !== canonicalJson(this.snapshot.BaselineSort);
  }

  public get HasAggregateChanges(): boolean {
    return canonicalJson(this.snapshot.DraftAggregates) !== canonicalJson(this.snapshot.BaselineAggregates);
  }

  public get HasAlternateBaseViewChanges(): boolean {
    return (this.snapshot.DraftAlternateBaseView ?? null) !== (this.snapshot.BaselineAlternateBaseView ?? null);
  }

  public get HasViewTypeChanges(): boolean {
    return (this.snapshot.DraftViewTypeID ?? null) !== (this.snapshot.BaselineViewTypeID ?? null);
  }

  /** True when any draft field differs structurally from the saved baseline. */
  public get HasDraftChanges(): boolean {
    return (
      this.HasFilterChanges ||
      this.HasColumnChanges ||
      this.HasSortChanges ||
      this.HasAggregateChanges ||
      this.HasAlternateBaseViewChanges ||
      this.HasViewTypeChanges
    );
  }

  /** Alias for {@link HasDraftChanges}. */
  public get IsDirty(): boolean {
    return this.HasDraftChanges;
  }

  /** Returns a new state with an updated draft filter. */
  public WithFilter(
    filter: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null
  ): WorkspaceDraftState {
    const normalized = filter && filter.filters?.length > 0 ? deepClone(filter) : null;
    return new WorkspaceDraftState({
      ...this.snapshot,
      DraftFilter: normalized,
    });
  }

  /** Returns a new state with updated draft column settings. */
  public WithColumns(columns: readonly MJUserViewEntity_IGridColumnSetting[]): WorkspaceDraftState {
    return new WorkspaceDraftState({
      ...this.snapshot,
      DraftColumns: cloneArray(columns),
    });
  }

  /** Returns a new state with updated draft sort settings. */
  public WithSort(sort: readonly MJUserViewEntity_IGridSortSetting[]): WorkspaceDraftState {
    return new WorkspaceDraftState({
      ...this.snapshot,
      DraftSort: cloneArray(sort),
    });
  }

  /** Returns a new state with updated draft aggregate configuration. */
  public WithAggregates(aggregates: MJUserViewEntity_IGridAggregatesConfig | null): WorkspaceDraftState {
    return new WorkspaceDraftState({
      ...this.snapshot,
      DraftAggregates: aggregates ? deepClone(aggregates) : null,
    });
  }

  /** Returns a new state with an updated draft alternate base view semantic name. */
  public WithAlternateBaseView(alternateBaseView: string | null): WorkspaceDraftState {
    return new WorkspaceDraftState({
      ...this.snapshot,
      DraftAlternateBaseView: alternateBaseView?.trim() || null,
    });
  }

  /** Returns a new state with an updated draft view type ID. */
  public WithViewTypeID(viewTypeId: string | null): WorkspaceDraftState {
    return new WorkspaceDraftState({
      ...this.snapshot,
      DraftViewTypeID: viewTypeId?.trim() || null,
    });
  }

  /** Reverts all draft changes back to the saved baseline. */
  public Revert(): WorkspaceDraftState {
    return new WorkspaceDraftState({
      ...this.snapshot,
      DraftFilter: this.snapshot.BaselineFilter ? deepClone(this.snapshot.BaselineFilter) : null,
      DraftColumns: cloneArray(this.snapshot.BaselineColumns),
      DraftSort: cloneArray(this.snapshot.BaselineSort),
      DraftAggregates: this.snapshot.BaselineAggregates
        ? deepClone(this.snapshot.BaselineAggregates)
        : null,
      DraftAlternateBaseView: this.snapshot.BaselineAlternateBaseView,
      DraftViewTypeID: this.snapshot.BaselineViewTypeID,
    });
  }

  /** Promotes current draft values into the saved baseline (optionally binding a newly created `ViewID`). */
  public MarkSaved(newViewId?: string | null): WorkspaceDraftState {
    return new WorkspaceDraftState({
      EntityID: this.snapshot.EntityID,
      ViewID: newViewId !== undefined ? newViewId : this.snapshot.ViewID,
      BaselineFilter: this.snapshot.DraftFilter ? deepClone(this.snapshot.DraftFilter) : null,
      DraftFilter: this.snapshot.DraftFilter ? deepClone(this.snapshot.DraftFilter) : null,
      BaselineColumns: cloneArray(this.snapshot.DraftColumns),
      DraftColumns: cloneArray(this.snapshot.DraftColumns),
      BaselineSort: cloneArray(this.snapshot.DraftSort),
      DraftSort: cloneArray(this.snapshot.DraftSort),
      BaselineAggregates: this.snapshot.DraftAggregates
        ? deepClone(this.snapshot.DraftAggregates)
        : null,
      DraftAggregates: this.snapshot.DraftAggregates
        ? deepClone(this.snapshot.DraftAggregates)
        : null,
      BaselineAlternateBaseView: this.snapshot.DraftAlternateBaseView,
      DraftAlternateBaseView: this.snapshot.DraftAlternateBaseView,
      BaselineViewTypeID: this.snapshot.DraftViewTypeID,
      DraftViewTypeID: this.snapshot.DraftViewTypeID,
    });
  }

  /** Materializes the current draft layout into a {@link ViewGridState} object. */
  public ToGridState(): ViewGridState {
    return {
      columnSettings: cloneArray(this.snapshot.DraftColumns),
      sortSettings: cloneArray(this.snapshot.DraftSort),
      ...(this.snapshot.DraftAggregates ? { aggregates: deepClone(this.snapshot.DraftAggregates) } : {}),
    };
  }

  /** Returns the count of top-level active filter entries in the draft filter. */
  public GetFilterCount(): number {
    return this.snapshot.DraftFilter?.filters?.length ?? 0;
  }

  /** Returns the count of non-hidden columns in the draft column list. */
  public GetVisibleColumnCount(): number {
    return this.snapshot.DraftColumns.filter((c) => !c.hidden).length;
  }

  /** Returns a shallow defensive copy of the internal snapshot. */
  public ToSnapshot(): WorkspaceDraftSnapshot {
    return { ...this.snapshot };
  }
}

function parseSafeGridState(view: MJUserViewEntityExtended): ViewGridState | null {
  try {
    if (view.GridStateObject) {
      return deepClone(view.GridStateObject as ViewGridState);
    }
    if (view.GridState) {
      return JSON.parse(view.GridState) as ViewGridState;
    }
  } catch {
    // Ignore malformed GridState JSON
  }
  return null;
}

function parseSafeFilterState(
  view: MJUserViewEntityExtended
): CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null {
  try {
    const obj = view.FilterStateObject as CompositeFilterDescriptor | undefined;
    if (obj && Array.isArray(obj.filters) && obj.filters.length > 0) {
      return obj;
    }
    if (view.FilterState) {
      const parsed = JSON.parse(view.FilterState) as CompositeFilterDescriptor;
      if (parsed && Array.isArray(parsed.filters) && parsed.filters.length > 0) {
        return parsed;
      }
    }
  } catch {
    // Ignore malformed FilterState JSON
  }
  return null;
}

function resolveBaselineSort(
  view: MJUserViewEntityExtended | null,
  gridState: ViewGridState | null
): MJUserViewEntity_IGridSortSetting[] {
  if (view?.SortStateObject?.length) {
    return view.SortStateObject.map((item) => ({
      field: item.field,
      dir: item.direction?.toLowerCase() === 'desc' ? 'desc' : 'asc',
    }));
  }
  if (gridState?.sortSettings?.length) {
    return cloneArray(gridState.sortSettings);
  }
  return [];
}

function cloneArray<T>(items: readonly T[]): T[] {
  return items.map((item) => deepClone(item));
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function canonicalJson(value: ViewingFieldValue): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return 'null';
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as ViewingRecord)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
