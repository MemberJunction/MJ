/**
 * L3 source-bound `IViewingDataSource` implementation backed by an MJ `QueryInfo` + `RunQuery`.
 * Automatically enriches `Schema` using `MJ: Query Fields` lineage and optional server-inferred
 * `RunQueryResult.Fields` metadata fallback.
 */

import {
  IMetadataProvider,
  IRunQueryProvider,
  QueryInfo,
  RunQuery,
  RunQueryParams,
  RunQueryResult,
  UserInfo,
} from '@memberjunction/core';
import type { IDisplayConfiguration } from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '../schema/mj-dataset-schema.js';
import { QuerySchemaAdapter } from '../schema/query-schema.adapter.js';
import type { ViewingRecord } from '../types/view-metadata.types.js';
import { ApplyClientRefinements } from './client-filter.util.js';
import type {
  IViewingDataSource,
  ViewingDataLoadRequest,
  ViewingDataLoadResult,
  ViewingDataSourceCapabilities,
} from './viewing-data-source.types.js';

/** Function signature for executing a saved `RunQuery` call (injectable for unit tests). */
export type SavedQueryRunner = (
  params: RunQueryParams,
  contextUser?: UserInfo,
) => Promise<RunQueryResult>;

/** Options constructing a {@link SavedQueryDataSource}. */
export interface SavedQueryDataSourceOptions {
  /** Saved query metadata object. */
  Query: QueryInfo;
  /** Owning metadata/run-query provider (multi-provider safe). */
  Provider?: (IMetadataProvider & Partial<IRunQueryProvider>) | null;
  /** Active user evaluated for `QueryInfo.UserHasRunPermissions` and source-entity FLS. */
  User?: UserInfo | null;
  /** Initial canonical `IDisplayConfiguration` shared with User Views and Runtime datasets. */
  DisplayConfiguration?: IDisplayConfiguration | null;
  /** Optional persistence callback invoked by {@link SavedQueryDataSource.SaveDisplayConfiguration}. */
  OnSaveDisplayConfiguration?: (config: IDisplayConfiguration) => Promise<boolean>;
  /** Default template parameters merged beneath per-request `Parameters`. */
  DefaultParameters?: Record<string, unknown>;
  /** Optional injected runner overriding `new RunQuery(provider)`. */
  RunQueryRunner?: SavedQueryRunner;
}

/**
 * L3 source-bound viewing data source backed by MemberJunction `RunQuery`.
 */
export class SavedQueryDataSource<TRow extends ViewingRecord = ViewingRecord>
  implements IViewingDataSource<TRow>
{
  public readonly SourceKind = 'query' as const;
  public readonly Capabilities: ViewingDataSourceCapabilities;

  private schema: IMJDatasetSchema;
  private readonly query: QueryInfo;
  private readonly provider?: IMetadataProvider & Partial<IRunQueryProvider>;
  private readonly user?: UserInfo;
  private readonly defaultParameters?: Record<string, unknown>;
  private readonly runQueryRunner?: SavedQueryRunner;
  private readonly onSaveConfig?: (config: IDisplayConfiguration) => Promise<boolean>;
  private displayConfig: IDisplayConfiguration | null;
  private lastRequest: ViewingDataLoadRequest | undefined;

  constructor(options: SavedQueryDataSourceOptions) {
    this.query = options.Query;
    this.provider = options.Provider ?? (options.Query.OwningProvider as (IMetadataProvider & Partial<IRunQueryProvider>) | undefined);
    this.user = options.User ?? undefined;
    this.defaultParameters = options.DefaultParameters;
    this.runQueryRunner = options.RunQueryRunner;
    this.onSaveConfig = options.OnSaveDisplayConfiguration;
    this.displayConfig = options.DisplayConfiguration ?? null;

    this.schema = QuerySchemaAdapter.FromQuery(this.query, {
      Provider: this.provider,
      User: this.user,
    });
    this.Capabilities = {
      CanRead: this.schema.CanRead ?? true,
      CanCreate: false,
      CanUpdate: false,
      CanDelete: false,
      SupportsPagination: true,
      SupportsServerSort: false,
      SupportsServerFilter: false,
      SupportsSearch: true,
      SupportsParameters: true,
    };
  }

  /** Active enriched schema (automatically augmented when `RunQueryResult.Fields` arrives). */
  public get Schema(): IMJDatasetSchema {
    return this.schema;
  }

  /**
   * Executes `RunQuery`, refreshes schema from optional server-inferred `RunQueryResult.Fields`,
   * and applies any post-fetch client search/filter/sort refinements.
   */
  public async Load(request?: ViewingDataLoadRequest): Promise<ViewingDataLoadResult<TRow>> {
    this.lastRequest = request;
    if (!this.Capabilities.CanRead) {
      return {
        Success: false,
        Rows: [],
        RowCount: 0,
        TotalRowCount: 0,
        Schema: this.schema,
        ErrorMessage: `User does not have permission to run query '${this.query.Name}'.`,
      };
    }

    const params = this.buildRunQueryParams(request);
    const runner = this.resolveRunner();
    const result = await runner(params, this.user);
    if (!result.Success) {
      return {
        Success: false,
        Rows: [],
        RowCount: 0,
        TotalRowCount: 0,
        Schema: this.schema,
        ErrorMessage: result.ErrorMessage || `Failed to execute query '${this.query.Name}'.`,
        ExecutionTimeMs: result.ExecutionTime,
        CacheHit: result.CacheHit,
      };
    }

    const rawRows = (result.Results ?? []) as TRow[];
    if (
      (result.Fields && result.Fields.length > 0) ||
      (this.schema.Fields.length === 0 && rawRows.length > 0)
    ) {
      this.schema = QuerySchemaAdapter.FromQuery(this.query, {
        Provider: this.provider,
        User: this.user,
        ResultFields: result.Fields,
        SampleRows: rawRows,
      });
    }

    const hasClientRefinement = Boolean(
      request?.SearchText?.trim() ||
      (request?.ClientFilter && request.ClientFilter.filters.length > 0) ||
      (request?.Sort && request.Sort.length > 0),
    );

    const rows = hasClientRefinement
      ? ApplyClientRefinements(rawRows, {
          SearchText: request?.SearchText,
          ClientFilter: request?.ClientFilter,
          Sort: request?.Sort,
          DeniedFields: new Set((this.schema.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase())),
        })
      : rawRows;

    return {
      Success: true,
      Rows: rows,
      RowCount: rows.length,
      TotalRowCount: hasClientRefinement ? rows.length : (result.TotalRowCount ?? rows.length),
      Schema: this.schema,
      ExecutionTimeMs: result.ExecutionTime,
      CacheHit: result.CacheHit,
    };
  }

  /** Re-runs the most recent load request with `ForceRefresh: true`. */
  public async Refresh(): Promise<ViewingDataLoadResult<TRow>> {
    return this.Load({ ...(this.lastRequest ?? {}), ForceRefresh: true });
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

  /** Saved queries are strictly read-only. */
  public CanMutateField(_fieldName: string): boolean {
    return false;
  }

  private resolveRunner(): SavedQueryRunner {
    if (this.runQueryRunner) {
      return this.runQueryRunner;
    }
    if (!this.provider || typeof this.provider.RunQuery !== 'function') {
      throw new Error(
        `SavedQueryDataSource for '${this.query.Name}' requires a RunQuery-capable Provider or RunQueryRunner.`,
      );
    }
    const rq = new RunQuery(this.provider as IRunQueryProvider);
    return (params, contextUser) => rq.RunQuery(params, contextUser);
  }

  private buildRunQueryParams(request?: ViewingDataLoadRequest): RunQueryParams {
    const mergedParameters: Record<string, unknown> = {
      ...(this.defaultParameters ?? {}),
      ...(request?.Parameters ?? {}),
    };
    return {
      QueryID: this.query.ID,
      ...(Object.keys(mergedParameters).length > 0 ? { Parameters: mergedParameters } : {}),
      ...(typeof request?.StartRow === 'number' ? { StartRow: request.StartRow } : {}),
      ...(typeof request?.MaxRows === 'number' ? { MaxRows: request.MaxRows } : {}),
      ...(request?.ForceRefresh ? { BypassCache: true } : {}),
    };
  }
}
