/**
 * L3 source-bound `IViewingDataSource` implementation backed by an MJ `EntityInfo` + `RunView`.
 * Uses explicit `Provider` via `RunView.FromMetadataProvider(provider)` — never zero-arg globals.
 */

import {
  EntityInfo,
  IMetadataProvider,
  RunView,
  RunViewParams,
  RunViewResult,
  UserInfo,
} from '@memberjunction/core';
import type { IDisplayConfiguration, SortState } from '@memberjunction/display-core';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import type { IMJDatasetSchema } from '../schema/mj-dataset-schema.js';
import type { ViewingRecord } from '../types/view-metadata.types.js';
import {
  ApplyClientPagination,
  ApplyClientRefinements,
  HasActiveClientFilter,
} from './client-filter.util.js';
import type {
  IViewingDataSource,
  ViewingDataLoadRequest,
  ViewingDataLoadResult,
  ViewingDataSourceCapabilities,
} from './viewing-data-source.types.js';

/** Function signature for executing an entity `RunView` call (injectable for unit tests). */
export type EntityRunViewRunner<TRow extends ViewingRecord = ViewingRecord> = (
  params: RunViewParams,
  contextUser?: UserInfo,
) => Promise<RunViewResult<TRow>>;

/** Options constructing an {@link EntityViewDataSource}. */
export interface EntityViewDataSourceOptions<TRow extends ViewingRecord = ViewingRecord> {
  /** Target MJ entity metadata. */
  Entity: EntityInfo;
  /** Owning metadata/run-view provider (multi-provider safe). */
  Provider?: IMetadataProvider | null;
  /** Active user evaluated for entity permissions and FLS. */
  User?: UserInfo | null;
  /** Initial canonical `IDisplayConfiguration` (e.g. parsed from `MJUserViewEntity.DisplayState`). */
  DisplayConfiguration?: IDisplayConfiguration | null;
  /** Optional persistence callback invoked by {@link EntityViewDataSource.SaveDisplayConfiguration}. */
  OnSaveDisplayConfiguration?: (config: IDisplayConfiguration) => Promise<boolean>;
  /** Optional governed `AlternateBaseView` name. */
  AlternateBaseView?: string;
  /** Optional default SQL WHERE filter clause. */
  DefaultExtraFilter?: string;
  /** Optional default SQL ORDER BY clause. */
  DefaultOrderBy?: string;
  /** Optional explicit default column list. */
  DefaultFields?: readonly string[];
  /** Optional injected runner overriding `RunView.FromMetadataProvider(provider)`. */
  RunViewRunner?: EntityRunViewRunner<TRow>;
}

/**
 * L3 source-bound viewing data source backed by MemberJunction `RunView`.
 */
export class EntityViewDataSource<TRow extends ViewingRecord = ViewingRecord>
  implements IViewingDataSource<TRow>
{
  public readonly SourceKind = 'entity' as const;
  public readonly Schema: IMJDatasetSchema;
  public readonly Capabilities: ViewingDataSourceCapabilities;

  private readonly entity: EntityInfo;
  private readonly provider?: IMetadataProvider;
  private readonly user?: UserInfo;
  private readonly alternateBaseView?: string;
  private readonly defaultExtraFilter?: string;
  private readonly defaultOrderBy?: string;
  private readonly defaultFields?: readonly string[];
  private readonly runViewRunner?: EntityRunViewRunner<TRow>;
  private readonly onSaveConfig?: (config: IDisplayConfiguration) => Promise<boolean>;
  private displayConfig: IDisplayConfiguration | null;
  private lastRequest: ViewingDataLoadRequest | undefined;

  constructor(options: EntityViewDataSourceOptions<TRow>) {
    this.entity = options.Entity;
    this.provider = options.Provider ?? options.Entity.OwningProvider ?? undefined;
    this.user = options.User ?? undefined;
    this.alternateBaseView = options.AlternateBaseView;
    this.defaultExtraFilter = options.DefaultExtraFilter;
    this.defaultOrderBy = options.DefaultOrderBy;
    this.defaultFields = options.DefaultFields;
    this.runViewRunner = options.RunViewRunner;
    this.onSaveConfig = options.OnSaveDisplayConfiguration;
    this.displayConfig = options.DisplayConfiguration ?? null;

    this.Schema = EntitySchemaAdapter.FromEntity(this.entity, { User: this.user });
    this.Capabilities = {
      CanRead: this.Schema.CanRead ?? true,
      CanCreate: this.Schema.CanCreate ?? true,
      CanUpdate: this.Schema.CanUpdate ?? true,
      CanDelete: this.Schema.CanDelete ?? true,
      SupportsPagination: true,
      SupportsServerSort: true,
      SupportsServerFilter: true,
      SupportsSearch: true,
      SupportsParameters: false,
    };
  }

  /**
   * Executes a `RunView` load against the bound entity, enforcing Read and FLS checks.
   */
  public async Load(request?: ViewingDataLoadRequest): Promise<ViewingDataLoadResult<TRow>> {
    this.lastRequest = request;
    if (!this.Capabilities.CanRead) {
      return {
        Success: false,
        Rows: [],
        RowCount: 0,
        TotalRowCount: 0,
        Schema: this.Schema,
        ErrorMessage: `User does not have Read permission on entity '${this.entity.Name}'.`,
      };
    }

    const hasClientFilter = HasActiveClientFilter(request?.ClientFilter);
    const params = this.buildRunViewParams(request, hasClientFilter);
    const runner = this.resolveRunner();
    const result = await runner(params, this.user);
    if (!result.Success) {
      return {
        Success: false,
        Rows: [],
        RowCount: 0,
        TotalRowCount: 0,
        Schema: this.Schema,
        ErrorMessage: result.ErrorMessage || `Failed to load entity '${this.entity.Name}'.`,
      };
    }

    const rawRows = result.Results ?? [];
    if (!hasClientFilter) {
      return {
        Success: true,
        Rows: rawRows,
        RowCount: rawRows.length,
        TotalRowCount: result.TotalRowCount ?? rawRows.length,
        ...(result.TotalRowCountIsLowerBound === true ? { TotalRowCountIsLowerBound: true } : {}),
        Schema: this.Schema,
      };
    }

    return this.buildRefinedLoadResult(rawRows, result, request);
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

  /** Checks whether `fieldName` may be updated by the active user under FLS and entity rules. */
  public CanMutateField(fieldName: string): boolean {
    if (!this.Capabilities.CanUpdate) {
      return false;
    }
    const lower = fieldName.trim().toLowerCase();
    const field = this.Schema.Fields.find((f) => f.Name.toLowerCase() === lower);
    if (!field) {
      return false;
    }
    return Boolean(field.IsEditable && !field.MJ?.IsDeniedByFLS);
  }

  private resolveRunner(): EntityRunViewRunner<TRow> {
    if (this.runViewRunner) {
      return this.runViewRunner;
    }
    if (!this.provider) {
      throw new Error(
        `EntityViewDataSource for '${this.entity.Name}' requires a Provider or RunViewRunner.`,
      );
    }
    const rv = RunView.FromMetadataProvider(this.provider);
    return (params, contextUser) => rv.RunView<TRow>(params, contextUser);
  }

  private buildRefinedLoadResult(
    rawRows: readonly TRow[],
    result: RunViewResult<TRow>,
    request?: ViewingDataLoadRequest,
  ): ViewingDataLoadResult<TRow> {
    const refined = ApplyClientRefinements(rawRows, {
      ClientFilter: request?.ClientFilter,
      DeniedFields: this.buildDeniedSet(),
    });
    const paged = ApplyClientPagination(refined, request?.StartRow, request?.MaxRows);
    const serverTotal = typeof result.TotalRowCount === 'number' ? result.TotalRowCount : undefined;
    const isServerCapped =
      result.TotalRowCountIsLowerBound === true ||
      (serverTotal !== undefined && serverTotal > rawRows.length);

    const warningMessage = isServerCapped
      ? serverTotal !== undefined && serverTotal > rawRows.length
        ? `Server returned ${rawRows.length} of ${serverTotal} rows for entity '${this.entity.Name}'; client-side filter and TotalRowCount reflect only the returned subset.`
        : `Server returned a partial/bounded row set (${rawRows.length} rows) for entity '${this.entity.Name}'; client-side filter and TotalRowCount reflect only the returned subset.`
      : undefined;

    return {
      Success: true,
      Rows: paged,
      RowCount: paged.length,
      TotalRowCount: refined.length,
      ...(isServerCapped ? { IsTruncated: true, TotalRowCountIsLowerBound: true } : {}),
      ...(warningMessage ? { WarningMessage: warningMessage } : {}),
      Schema: this.Schema,
    };
  }

  private buildRunViewParams(
    request?: ViewingDataLoadRequest,
    omitPagination = false,
  ): RunViewParams {
    const denied = this.buildDeniedSet();
    const extraFilter = request?.ExtraFilter ?? this.defaultExtraFilter;
    const orderBy = this.buildOrderBy(request?.Sort, denied) ?? this.defaultOrderBy;
    const fields = (request?.Fields ?? this.defaultFields)?.filter(
      (name) => !denied.has(name.trim().toLowerCase()),
    );
    const alternateBaseView = request?.AlternateBaseView ?? this.alternateBaseView;

    return {
      EntityName: this.entity.Name,
      ResultType: 'simple',
      ...(alternateBaseView ? { AlternateBaseView: alternateBaseView } : {}),
      ...(extraFilter ? { ExtraFilter: extraFilter } : {}),
      ...(orderBy ? { OrderBy: orderBy } : {}),
      ...(request?.SearchText ? { UserSearchString: request.SearchText } : {}),
      ...(fields && fields.length > 0 ? { Fields: fields } : {}),
      ...(!omitPagination && typeof request?.StartRow === 'number' ? { StartRow: request.StartRow } : {}),
      ...(!omitPagination && typeof request?.MaxRows === 'number' ? { MaxRows: request.MaxRows } : {}),
      ...(request?.ForceRefresh ? { BypassCache: true } : {}),
    };
  }

  private buildOrderBy(
    sort: readonly SortState[] | undefined,
    denied: ReadonlySet<string>,
  ): string | undefined {
    if (!sort || sort.length === 0) {
      return undefined;
    }
    const parts = sort
      .filter((s) => s.field && s.direction && !denied.has(s.field.trim().toLowerCase()))
      .map((s) => `${s.field} ${s.direction === 'desc' ? 'DESC' : 'ASC'}`);
    return parts.length > 0 ? parts.join(', ') : undefined;
  }

  private buildDeniedSet(): Set<string> {
    return new Set((this.Schema.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase()));
  }
}
