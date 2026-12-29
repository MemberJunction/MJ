/**
 * Shared L3 data source contracts (`IViewingDataSource<TRow>`) unifying User Views,
 * Saved Queries, and Runtime datasets over a single `IMJDatasetSchema` + `IDisplayConfiguration`.
 */

import type {
  CompositeFilterDescriptor,
  IDisplayConfiguration,
  SortState,
} from '@memberjunction/display-core';
import type { IMJDatasetSchema, MJDatasetSourceKind } from '../schema/mj-dataset-schema.js';
import type { ViewingRecord } from '../types/view-metadata.types.js';

/** Request parameters accepted by {@link IViewingDataSource.Load}. */
export interface ViewingDataLoadRequest {
  /** Zero-based row offset for paging. */
  StartRow?: number;
  /** Maximum rows to return. */
  MaxRows?: number;
  /** Free-text search string. */
  SearchText?: string;
  /** Ordered multi-column sort descriptors. */
  Sort?: readonly SortState[];
  /** Post-fetch client-side refinement filter (`DisplayState.universalSettings.clientFilter`). */
  ClientFilter?: CompositeFilterDescriptor | null;
  /** Entity-specific SQL WHERE filter clause (`EntityViewDataSource`). */
  ExtraFilter?: string;
  /** Alternate base view name (`EntityViewDataSource`). */
  AlternateBaseView?: string;
  /** Query template parameter values (`SavedQueryDataSource`). */
  Parameters?: Record<string, unknown>;
  /** Explicit column projection list (`EntityViewDataSource`). */
  Fields?: readonly string[];
  /** Bypass caches and force fresh server execution. */
  ForceRefresh?: boolean;
}

/** Result returned by {@link IViewingDataSource.Load}. */
export interface ViewingDataLoadResult<TRow = ViewingRecord> {
  /** True when execution succeeded. */
  Success: boolean;
  /** Returned rows for the active window. */
  Rows: TRow[];
  /** Number of rows included in {@link Rows}. */
  RowCount: number;
  /** Total matching row count before pagination. */
  TotalRowCount: number;
  /**
   * True when client-side refinement ran against a capped/partial server result
   * (so not all matching server rows could be inspected).
   */
  IsTruncated?: boolean;
  /**
   * True when {@link TotalRowCount} is a guaranteed lower bound rather than an exact total.
   */
  TotalRowCountIsLowerBound?: boolean;
  /** Optional informational warning (e.g. when a server cap truncated client refinement). */
  WarningMessage?: string;
  /** Active enriched schema (may be updated with server-inferred `RunQueryResult.Fields`). */
  Schema: IMJDatasetSchema;
  /** Error message when {@link Success} is `false`. */
  ErrorMessage?: string;
  /** Optional server execution duration in milliseconds. */
  ExecutionTimeMs?: number;
  /** True when served from cache. */
  CacheHit?: boolean;
}

/** Capability matrix advertising what operations an {@link IViewingDataSource} supports. */
export interface ViewingDataSourceCapabilities {
  CanRead: boolean;
  CanCreate: boolean;
  CanUpdate: boolean;
  CanDelete: boolean;
  SupportsPagination: boolean;
  SupportsServerSort: boolean;
  SupportsServerFilter: boolean;
  SupportsSearch: boolean;
  SupportsParameters: boolean;
}

/**
 * Canonical L3 data source abstraction shared by `EntityViewDataSource`,
 * `SavedQueryDataSource`, and `RuntimeDataSource`.
 */
export interface IViewingDataSource<TRow = ViewingRecord> {
  /** Identifies whether this source is backed by an Entity, Saved Query, or Runtime dataset. */
  readonly SourceKind: MJDatasetSourceKind;
  /** Current enriched {@link IMJDatasetSchema}. */
  readonly Schema: IMJDatasetSchema;
  /** Supported CRUD, pagination, sorting, filtering, and parameter capabilities. */
  readonly Capabilities: ViewingDataSourceCapabilities;
  /** Loads rows matching `request`. Never throws for logical/permission errors — returns `Success: false`. */
  Load(request?: ViewingDataLoadRequest): Promise<ViewingDataLoadResult<TRow>>;
  /** Returns the active canonical `IDisplayConfiguration`, or `null` when unconfigured. */
  GetDisplayConfiguration(): IDisplayConfiguration | null;
  /** Optional persistence hook storing updated `IDisplayConfiguration`. */
  SaveDisplayConfiguration?(config: IDisplayConfiguration): Promise<boolean>;
  /** Optional field-level mutation gate checking FLS and source editability. */
  CanMutateField?(fieldName: string): boolean;
  /** Optional convenience method re-running the most recent load request with `ForceRefresh: true`. */
  Refresh?(): Promise<ViewingDataLoadResult<TRow>>;
}
