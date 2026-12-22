/**
 * L3 source-bound `IViewingDataSource` implementation for arbitrary in-memory or
 * callback-loaded runtime datasets (`Record<string, unknown>[]`).
 * Shares the exact same `IMJDatasetSchema` + `IDisplayConfiguration` contract as Entity & Query sources.
 */

import type { IDatasetSchema, IDisplayConfiguration } from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '../schema/mj-dataset-schema.js';
import {
  RuntimeSchemaAdapter,
  type RuntimeSchemaAdapterOptions,
} from '../schema/runtime-schema.adapter.js';
import { ApplyClientPagination, ApplyClientRefinements } from './client-filter.util.js';
import type {
  IViewingDataSource,
  ViewingDataLoadRequest,
  ViewingDataLoadResult,
  ViewingDataSourceCapabilities,
} from './viewing-data-source.types.js';

/** Options constructing a {@link RuntimeDataSource}. */
export interface RuntimeDataSourceOptions<TRow extends Record<string, unknown> = Record<string, unknown>> {
  /** Logical name for the runtime dataset. */
  Name?: string;
  /** Human-readable display title. */
  DisplayName?: string;
  /** Static in-memory rows (ignored when `Loader` is provided unless used as initial seed). */
  Rows?: readonly TRow[];
  /** Optional async loader fetching rows on demand. */
  Loader?: (request?: ViewingDataLoadRequest) => Promise<readonly TRow[]>;
  /** Optional prebuilt pure or enriched schema overriding automatic inference. */
  Schema?: IDatasetSchema;
  /** Optional hints and field overrides passed to {@link RuntimeSchemaAdapter}. */
  SchemaOptions?: RuntimeSchemaAdapterOptions;
  /** Initial canonical `IDisplayConfiguration`. */
  DisplayConfiguration?: IDisplayConfiguration | null;
  /** Optional persistence callback invoked by {@link RuntimeDataSource.SaveDisplayConfiguration}. */
  OnSaveDisplayConfiguration?: (config: IDisplayConfiguration) => Promise<boolean>;
}

/**
 * L3 viewing data source over arbitrary runtime arrays or async loader callbacks.
 */
export class RuntimeDataSource<TRow extends Record<string, unknown> = Record<string, unknown>>
  implements IViewingDataSource<TRow>
{
  public readonly SourceKind = 'runtime' as const;
  public readonly Capabilities: ViewingDataSourceCapabilities = {
    CanRead: true,
    CanCreate: false,
    CanUpdate: false,
    CanDelete: false,
    SupportsPagination: true,
    SupportsServerSort: false,
    SupportsServerFilter: false,
    SupportsSearch: true,
    SupportsParameters: false,
  };

  private schema: IMJDatasetSchema;
  private rows: readonly TRow[];
  private readonly loader?: (request?: ViewingDataLoadRequest) => Promise<readonly TRow[]>;
  private readonly hasExplicitSchema: boolean;
  private readonly schemaOptions?: RuntimeSchemaAdapterOptions;
  private readonly onSaveConfig?: (config: IDisplayConfiguration) => Promise<boolean>;
  private displayConfig: IDisplayConfiguration | null;
  private lastRequest: ViewingDataLoadRequest | undefined;

  constructor(options: RuntimeDataSourceOptions<TRow>) {
    this.rows = options.Rows ?? [];
    this.loader = options.Loader;
    this.hasExplicitSchema = Boolean(options.Schema);
    this.schemaOptions = {
      Name: options.Name ?? options.SchemaOptions?.Name,
      DisplayName: options.DisplayName ?? options.SchemaOptions?.DisplayName,
      ...options.SchemaOptions,
    };
    this.onSaveConfig = options.OnSaveDisplayConfiguration;
    this.displayConfig = options.DisplayConfiguration ?? null;

    this.schema = options.Schema
      ? RuntimeSchemaAdapter.FromSchema(options.Schema, {
          DeniedFieldNames: this.schemaOptions.DeniedFieldNames,
          Hints: this.schemaOptions.Hints,
        })
      : RuntimeSchemaAdapter.FromRecords(this.rows, this.schemaOptions);
  }

  /** Active runtime {@link IMJDatasetSchema}. */
  public get Schema(): IMJDatasetSchema {
    return this.schema;
  }

  /**
   * Loads rows (from `Loader` if supplied, else in-memory `Rows`), applies client-side
   * search/filter/sort refinements, and paginates the window.
   */
  public async Load(request?: ViewingDataLoadRequest): Promise<ViewingDataLoadResult<TRow>> {
    this.lastRequest = request;
    try {
      const sourceRows = this.loader ? await this.loader(request) : this.rows;
      if (this.loader) {
        this.rows = sourceRows;
        if (!this.hasExplicitSchema && sourceRows.length > 0) {
          this.schema = RuntimeSchemaAdapter.FromRecords(sourceRows, this.schemaOptions);
        }
      }

      const refined = ApplyClientRefinements(sourceRows, {
        SearchText: request?.SearchText,
        ClientFilter: request?.ClientFilter,
        Sort: request?.Sort,
        DeniedFields: new Set((this.schema.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase())),
      });
      const paged = ApplyClientPagination(refined, request?.StartRow, request?.MaxRows);

      return {
        Success: true,
        Rows: paged,
        RowCount: paged.length,
        TotalRowCount: refined.length,
        Schema: this.schema,
      };
    } catch (err) {
      return {
        Success: false,
        Rows: [],
        RowCount: 0,
        TotalRowCount: 0,
        Schema: this.schema,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Re-runs the most recent load request with `ForceRefresh: true`. */
  public async Refresh(): Promise<ViewingDataLoadResult<TRow>> {
    return this.Load({ ...(this.lastRequest ?? {}), ForceRefresh: true });
  }

  /** Replaces the backing in-memory rows and re-infers schema when no explicit schema was pinned. */
  public SetRows(rows: readonly TRow[]): void {
    this.rows = rows;
    if (!this.hasExplicitSchema) {
      this.schema = RuntimeSchemaAdapter.FromRecords(this.rows, this.schemaOptions);
    }
  }

  /** Returns the active canonical `IDisplayConfiguration`. */
  public GetDisplayConfiguration(): IDisplayConfiguration | null {
    return this.displayConfig;
  }

  /** Updates and optionally persists the canonical `IDisplayConfiguration`. */
  public async SaveDisplayConfiguration(config: IDisplayConfiguration): Promise<boolean> {
    this.displayConfig = config;
    if (this.onSaveConfig) {
      return this.onSaveConfig(config);
    }
    return true;
  }

  /** Runtime data sources are read-only by default. */
  public CanMutateField(_fieldName: string): boolean {
    return false;
  }
}
