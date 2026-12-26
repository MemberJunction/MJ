import {
  AggregateExpression,
  CanonicalCompositeFilterKey,
  CompositeFilter,
  CompositeKey,
  EntityInfo,
  IsKeysetPaginationOrderableType,
  PlatformSQL,
  RunViewParams,
  UserInfo,
  ViewPropertyValues,
  ViewPropertyValuesKey,
  type CompositeFilterDescriptor,
} from '@memberjunction/core';
import type { MJUserViewEntityExtended, ViewGridState } from '@memberjunction/core-entities';
import {
  CollectDisplayConfigRequiredFields,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';
import {
  HasExtendedFilterNodes,
  type ExtendedCompositeFilterDescriptor,
} from '../filters/filter-pill.adapter.js';
import type { SortState } from '../types/view-metadata.types.js';
import { ComputeFieldsList } from '../utils/record.util.js';

/** Wire serialization hint returned alongside planned `RunViewParams`. */
export type ViewerWireFormat = 'columnar' | 'row';

/** Pagination strategy chosen by {@link ViewerQueryPlanner}. */
export type ViewerPaginationMode = 'keyset' | 'offset';

/**
 * Input configuration for {@link ViewerQueryPlanner.Plan}.
 */
export interface ViewerQueryPlannerInput {
  /** Target entity metadata. */
  EntityInfo: EntityInfo;
  /** Acting user used for FLS field-list omission. */
  User?: UserInfo | null;
  /** Optional saved view entity backing the current session. */
  ViewEntity?: MJUserViewEntityExtended | null;
  /** Host-supplied values for views with declared `Properties`. */
  Properties?: ViewPropertyValues | null;
  /** Optional alternate base view semantic name (overrides `ViewEntity.AlternateBaseView`). */
  AlternateBaseView?: string | null;
  /** Active canonical grid state used for `Fields` narrowing and fallback sorting. */
  GridState?: ViewGridState | null;
  /** Explicit host columns requested for rendering. */
  HostColumnFields?: readonly string[] | null;
  /** Optional active view-type config (e.g. Grid `masterDetail` / `rowDetail` / `drilldownTarget`) whose parent-row field bindings must be auto-projected. */
  ViewTypeConfig?: Record<string, unknown> | null;
  /** Optional canonical `IDisplayConfiguration` whose view-type detail/drilldown bindings must be auto-projected. */
  DisplayConfig?: IDisplayConfiguration | null;
  /** Unpersisted structured filter AST (never stringified; passed as object on `RunViewParams.Filter`). */
  DraftFilter?: CompositeFilterDescriptor | CompositeFilter | ExtendedCompositeFilterDescriptor | null;
  /** Explicit host `ExtraFilter` predicate (ANDed onto `ViewEntity.WhereClause` unless `ReplaceViewWhereClause` is `true`). */
  ExtraFilter?: string | PlatformSQL | null;
  /**
   * When `true`, explicitly replaces/clears the saved `ViewEntity.WhereClause` (dropping `ViewID`/`ViewEntity`
   * even on Smart Filter or Custom SQL views) rather than ANDing `ExtraFilter` / `DraftFilter` onto it.
   */
  ReplaceViewWhereClause?: boolean;
  /** Explicit runtime sort state. */
  SortState?: SortState | null;
  /** Explicit `OrderBy` override string or `PlatformSQL`. */
  OrderBy?: string | PlatformSQL | null;
  /** True when the workspace has unpersisted draft changes vs `ViewEntity`. */
  HasDraftChanges?: boolean;
  /** Optional search box query (`UserSearchString`). */
  UserSearchString?: string | null;
  /** Page size (`MaxRows`). */
  MaxRows?: number;
  /** Zero-based offset (`StartRow`) used when keyset pagination is unavailable or skipped. */
  StartRow?: number;
  /** Keyset seek cursor (`AfterKey`) for PK-ordered sequential paging. */
  AfterKey?: CompositeKey | null;
  /** Fingerprint from the prior load used to memoize total row counts across page/sort switches. */
  PreviousCountFingerprint?: string | null;
  /** Cached total row count corresponding to `PreviousCountFingerprint`. */
  PreviousTotalRowCount?: number | null;
  /** Forces emitting `CountParams` even when `PreviousCountFingerprint` matches. */
  ForceCount?: boolean;
  /** Whether server-side sorting is enabled (defaults to `true`). */
  ServerSideSorting?: boolean;
  /** Whether server-side filtering is enabled (defaults to `true`). */
  ServerSideFiltering?: boolean;
  /** Whether binary columns are included in `Fields` (defaults to `false`). */
  IncludeBinaryFields?: boolean;
  /** Explicit denied-read field names merged with `EntityInfo.GetEffectiveDeniedReadFields(User)`. */
  DeniedReadFields?: ReadonlySet<string>;
}

/**
 * Input configuration for {@link ViewerQueryPlanner.BuildAggregateParams}.
 */
export interface ViewerAggregateParamsInput {
  /** Target entity metadata. */
  EntityInfo: EntityInfo;
  /** Optional saved view entity. */
  ViewEntity?: MJUserViewEntityExtended | null;
  /** Host-supplied view property values (for views with declared `Properties`). */
  Properties?: ViewPropertyValues | null;
  /** Optional alternate base view semantic name. */
  AlternateBaseView?: string | null;
  /** Structured filter object (`CompositeFilterDescriptor` or `CompositeFilter`). */
  Filter?: CompositeFilterDescriptor | CompositeFilter | ExtendedCompositeFilterDescriptor | null;
  /** Optional SQL `ExtraFilter` (ANDed onto `ViewEntity.WhereClause` unless `ReplaceViewWhereClause` is `true`). */
  ExtraFilter?: string | PlatformSQL | null;
  /** When `true`, replaces/clears the saved `ViewEntity.WhereClause` instead of ANDing onto it. */
  ReplaceViewWhereClause?: boolean;
  /** Optional user search string. */
  UserSearchString?: string | null;
  /** True when draft changes exist relative to `ViewEntity`. */
  HasDraftChanges?: boolean;
  /** Aggregate expressions to evaluate across the matching result set. */
  Aggregates: readonly AggregateExpression[];
}

/**
 * Output plan produced by {@link ViewerQueryPlanner.Plan}.
 */
export interface ViewerQueryPlan {
  /** `RunViewParams` for fetching the current data page (`ResultType: 'simple'`). */
  DataParams: RunViewParams;
  /** Parallel `count_only` `RunViewParams`, or `null` when total count is memoized. */
  CountParams: RunViewParams | null;
  /** Deterministic fingerprint covering entity, target, filter, search, properties, and base view. */
  CountFingerprint: string;
  /** True when `CountParams` was omitted because `PreviousCountFingerprint` matched. */
  ReusedCachedCount: boolean;
  /** Preferred transport wire format (`'columnar'` for simple row projections). */
  WireFormat: ViewerWireFormat;
  /** Pagination mode selected (`'keyset'` when PK-only `AfterKey` is valid, else `'offset'`). */
  PaginationMode: ViewerPaginationMode;
  /** Field names omitted from `DataParams.Fields` due to FLS read denial or binary exclusion. */
  OmittedFields: string[];
}

/**
 * Framework-agnostic L0 query planner for entity viewers and saved views.
 *
 * Responsibilities:
 * - Two-path target routing (`ViewHasProperties` / `CustomWhereClause` / `SmartFilterEnabled` vs dynamic drafts)
 * - Passing `Filter` strictly as a `CompositeFilterDescriptor` object (never `JSON.stringify`, never `GenerateWhereClauseFromFilterState`)
 * - FLS-aware `Fields` narrowing (`GetEffectiveDeniedReadFields` omission, hidden declared columns included)
 * - PK-only `AfterKey` keyset seek vs `StartRow` offset fallback
 * - `CountFingerprint` memoization with `SkipTotalRowCount: true`
 * - Parallel `BuildAggregateParams` propagation
 */
export class ViewerQueryPlanner {
  /**
   * Builds a complete {@link ViewerQueryPlan} containing `DataParams`, optional `CountParams`,
   * pagination strategy, wire format hint, and FLS-omitted field diagnostics.
   */
  public static Plan(input: ViewerQueryPlannerInput): ViewerQueryPlan {
    const entity = input.EntityInfo;
    const targetParams = this.buildTargetParams(input);
    const { Fields, OmittedFields } = this.resolveProjectedFields(input);
    const orderBy = this.resolveOrderBy(input);
    const userSearchString = this.resolveUserSearchString(input);

    const canUseKeyset =
      Boolean(input.AfterKey?.HasValue) &&
      (input.StartRow == null || input.StartRow === 0) &&
      this.IsAfterKeyPaginationEligible(entity, orderBy);

    const countFingerprint = this.ComputeCountFingerprint({
      EntityName: entity.Name,
      TargetParams: targetParams,
      UserSearchString: userSearchString,
    });

    const canReuseCount =
      !input.ForceCount &&
      input.PreviousCountFingerprint != null &&
      input.PreviousCountFingerprint === countFingerprint &&
      input.PreviousTotalRowCount != null;

    const dataParams: RunViewParams = {
      ...targetParams,
      ResultType: 'simple',
      Fields,
      SkipTotalRowCount: true,
      ...(input.MaxRows !== undefined ? { MaxRows: input.MaxRows } : {}),
      ...(canUseKeyset && input.AfterKey
        ? { AfterKey: input.AfterKey }
        : { StartRow: input.StartRow ?? 0 }),
      ...(orderBy ? { OrderBy: orderBy } : {}),
      ...(userSearchString ? { UserSearchString: userSearchString } : {}),
      ...(input.IncludeBinaryFields ? { IncludeBinaryFields: true } : {}),
    };

    const countParams: RunViewParams | null = canReuseCount
      ? null
      : {
          ...targetParams,
          ResultType: 'count_only',
          IgnoreMaxRows: true,
          ...(userSearchString ? { UserSearchString: userSearchString } : {}),
        };

    return {
      DataParams: dataParams,
      CountParams: countParams,
      CountFingerprint: countFingerprint,
      ReusedCachedCount: canReuseCount,
      WireFormat: 'columnar',
      PaginationMode: canUseKeyset ? 'keyset' : 'offset',
      OmittedFields,
    };
  }

  /**
   * Builds `RunViewParams` for evaluating aggregate expressions across the exact same
   * target view, properties, filter AST, extra filter, search string, and alternate base view.
   */
  public static BuildAggregateParams(input: ViewerAggregateParamsInput): RunViewParams {
    const targetParams = this.buildTargetParams({
      EntityInfo: input.EntityInfo,
      ViewEntity: input.ViewEntity,
      Properties: input.Properties,
      AlternateBaseView: input.AlternateBaseView,
      DraftFilter: input.Filter,
      ExtraFilter: input.ExtraFilter,
      ReplaceViewWhereClause: input.ReplaceViewWhereClause,
      HasDraftChanges: input.HasDraftChanges,
    });

    const userSearch = input.ViewEntity?.SmartFilterEnabled && !input.ReplaceViewWhereClause
      ? undefined
      : input.UserSearchString?.trim() || undefined;

    return {
      ...targetParams,
      MaxRows: 0,
      SkipTotalRowCount: true,
      Aggregates: [...input.Aggregates],
      ...(userSearch ? { UserSearchString: userSearch } : {}),
    };
  }

  /**
   * Returns `true` when keyset pagination (`AfterKey`) is valid for `entity` under `orderBy`.
   * Rejects composite primary keys, non-orderable PK SQL types, and `OrderBy` clauses sorting
   * on any column other than the single primary key.
   */
  public static IsAfterKeyPaginationEligible(
    entity: EntityInfo,
    orderBy?: string | PlatformSQL | null
  ): boolean {
    if (!entity || entity.PrimaryKeys.length !== 1) {
      return false;
    }

    const pk = entity.FirstPrimaryKey; // first-pk-ok: AfterKey keyset pagination applies only when PrimaryKeys.length === 1
    if (!pk || !IsKeysetPaginationOrderableType(pk.Type)) {
      return false;
    }

    const orderText = typeof orderBy === 'string' ? orderBy.trim() : '';
    if (!orderText) {
      return true;
    }

    if (typeof orderBy === 'object' && orderBy !== null) {
      return false;
    }

    const clauses = orderText
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (clauses.length !== 1) {
      return false;
    }

    const tokens = clauses[0].split(/\s+/);
    if (tokens.length > 2) {
      return false;
    }
    const colToken = tokens[0].replace(/^\[|\]$/g, '');
    if (colToken.toLowerCase() !== pk.Name.toLowerCase()) {
      return false;
    }
    if (tokens.length === 2) {
      const dir = tokens[1].toUpperCase();
      return dir === 'ASC' || dir === 'DESC';
    }
    return true;
  }

  /**
   * Computes a deterministic cache key for total-row-count memoization.
   * Excludes pagination cursors (`StartRow`, `AfterKey`, `MaxRows`), `OrderBy`, and `Fields`.
   */
  public static ComputeCountFingerprint(args: {
    EntityName: string;
    TargetParams: RunViewParams;
    UserSearchString?: string;
  }): string {
    const p = args.TargetParams;
    const filterKey = CanonicalCompositeFilterKey(p.Filter) ?? '';
    const extraKey =
      typeof p.ExtraFilter === 'string'
        ? p.ExtraFilter.trim()
        : p.ExtraFilter
          ? JSON.stringify(p.ExtraFilter)
          : '';
    const propsKey = ViewPropertyValuesKey(p.Properties, p.ServerProperties);
    return [
      args.EntityName,
      p.ViewID ?? '',
      p.AlternateBaseView ?? '',
      extraKey,
      filterKey,
      args.UserSearchString ?? '',
      propsKey,
    ].join('|');
  }

  /**
   * Two-path target routing implementing catches #2 and #4:
   * - Path A (Dynamic draft path): drop `ViewID` / `ViewEntity` and run `{ EntityName, Filter }`
   *   ONLY when `!CustomWhereClause && !SmartFilterEnabled && !ViewHasProperties && HasDraftChanges`.
   * - Path B (Server-authored / ViewID path): when `ViewHasProperties`, `CustomWhereClause`, or
   *   `SmartFilterEnabled` is true, preserve `ViewID` + `ViewEntity` (+ `Properties`) and pass
   *   drafts as additive `Filter` / `ExtraFilter`.
   */
  private static buildTargetParams(input: {
    EntityInfo: EntityInfo;
    ViewEntity?: MJUserViewEntityExtended | null;
    Properties?: ViewPropertyValues | null;
    AlternateBaseView?: string | null;
    DraftFilter?: CompositeFilterDescriptor | CompositeFilter | ExtendedCompositeFilterDescriptor | null;
    ExtraFilter?: string | PlatformSQL | null;
    ReplaceViewWhereClause?: boolean;
    HasDraftChanges?: boolean;
  }): RunViewParams {
    const entity = input.EntityInfo;
    const view = input.ViewEntity ?? null;
    const altBaseView =
      input.AlternateBaseView?.trim() || view?.AlternateBaseView?.trim() || undefined;
    const abvSpread = altBaseView ? { AlternateBaseView: altBaseView } : {};
    const draftFilter = this.normalizeFilterObject(input.DraftFilter);
    const explicitExtra = this.normalizeExtraFilter(input.ExtraFilter);

    if (!view) {
      return {
        EntityName: entity.Name,
        ...(draftFilter ? { Filter: draftFilter } : {}),
        ...(explicitExtra ? { ExtraFilter: explicitExtra } : {}),
        ...abvSpread,
      };
    }

    // Explicit replacement/clear of the saved view's WhereClause (e.g., clearing a Smart Filter / Custom SQL
    // view, applying a Just Ask preview, or switching a Smart/Custom view to Rule-Builder pills).
    // Drops ViewID/ViewEntity so the provider does not re-apply the superseded saved WhereClause.
    if (input.ReplaceViewWhereClause) {
      return {
        EntityName: entity.Name,
        ...(draftFilter ? { Filter: draftFilter } : {}),
        ...(explicitExtra ? { ExtraFilter: explicitExtra } : {}),
        ...abvSpread,
      };
    }

    const viewHasProperties = (view.PropertiesObject?.length ?? 0) > 0;
    const customWhereClause = Boolean(view.CustomWhereClause);
    const smartFilterEnabled = Boolean(view.SmartFilterEnabled);
    const hasDraftChanges = input.HasDraftChanges ?? Boolean(draftFilter);

    // Path B: View declares server-evaluated properties, custom SQL WHERE, or Smart Filter -> keep ViewID/ViewEntity
    if (viewHasProperties || customWhereClause || smartFilterEnabled) {
      return {
        EntityName: entity.Name,
        ViewID: view.ID,
        ViewEntity: view,
        ...(viewHasProperties ? { Properties: { ...(input.Properties ?? {}) } } : {}),
        ...(draftFilter ? { Filter: draftFilter } : {}),
        ...(explicitExtra ? { ExtraFilter: explicitExtra } : {}),
        ...abvSpread,
      };
    }

    // Path A: Unconstrained saved view with draft changes -> drop ViewID/ViewEntity and run dynamically with Filter object
    if (hasDraftChanges) {
      const effectiveFilter = draftFilter ?? this.parseViewFilterObject(view);
      if (!effectiveFilter && !draftFilter) {
        // Legacy or SQL-only view without FilterState JSON: preserve view.WhereClause additively with ExtraFilter.
        return this.buildCombinedWhereParams(entity, view, explicitExtra, abvSpread);
      }
      return {
        EntityName: entity.Name,
        ...(effectiveFilter ? { Filter: effectiveFilter } : {}),
        ...(explicitExtra ? { ExtraFilter: explicitExtra } : {}),
        ...abvSpread,
      };
    }

    // Clean saved view with no draft changes:
    // If the view's FilterState carries PR #7481 runtime-compiled nodes, run by ViewID/ViewEntity
    // rather than static WhereClause so the server runtime-compiles related/list/relative nodes.
    const savedFilter = this.parseViewFilterObject(view);
    if (HasExtendedFilterNodes(savedFilter)) {
      return {
        EntityName: entity.Name,
        ViewID: view.ID,
        ViewEntity: view,
        ...(explicitExtra ? { ExtraFilter: explicitExtra } : {}),
        ...abvSpread,
      };
    }

    return this.buildCombinedWhereParams(entity, view, explicitExtra, abvSpread);
  }

  private static buildCombinedWhereParams(
    entity: EntityInfo,
    view: MJUserViewEntityExtended,
    explicitExtra: string | PlatformSQL | undefined,
    abvSpread: { AlternateBaseView?: string }
  ): RunViewParams {
    const viewWhere = view.WhereClause?.trim() || undefined;
    if (viewWhere && explicitExtra && typeof explicitExtra !== 'string') {
      // PlatformSQL ExtraFilter alongside a saved view WhereClause: run by ViewID so the provider
      // resolves the PlatformSQL predicate and ANDs it with the saved view's WhereClause.
      return {
        EntityName: entity.Name,
        ViewID: view.ID,
        ViewEntity: view,
        ExtraFilter: explicitExtra,
        ...abvSpread,
      };
    }
    const baseExtra = this.combineExtraFilters(viewWhere, explicitExtra);
    return {
      EntityName: entity.Name,
      ...(baseExtra ? { ExtraFilter: baseExtra } : {}),
      ...abvSpread,
    };
  }

  private static combineExtraFilters(
    viewWhere: string | undefined,
    explicitExtra: string | PlatformSQL | undefined
  ): string | PlatformSQL | undefined {
    if (!viewWhere) {
      return explicitExtra;
    }
    if (!explicitExtra) {
      return viewWhere;
    }
    if (typeof explicitExtra === 'string') {
      return `(${viewWhere}) AND (${explicitExtra})`;
    }
    return explicitExtra;
  }

  private static normalizeFilterObject(
    filter: CompositeFilterDescriptor | CompositeFilter | ExtendedCompositeFilterDescriptor | null | undefined
  ): CompositeFilterDescriptor | undefined {
    if (!filter || typeof filter !== 'object') {
      return undefined;
    }
    const descriptor =
      filter instanceof CompositeFilter
        ? filter.ToDescriptor()
        : (filter as CompositeFilterDescriptor);
    if (!Array.isArray(descriptor.filters) || descriptor.filters.length === 0) {
      return undefined;
    }
    // Pass structured filter AST object directly — never JSON.stringify.
    return descriptor;
  }

  private static parseViewFilterObject(
    view: MJUserViewEntityExtended
  ): CompositeFilterDescriptor | undefined {
    try {
      const obj = view.FilterStateObject as CompositeFilterDescriptor | null | undefined;
      if (obj && Array.isArray(obj.filters) && obj.filters.length > 0) {
        return obj;
      }
      const raw = typeof view.FilterState === 'string' ? view.FilterState.trim() : '';
      if (raw) {
        const parsed = JSON.parse(raw) as CompositeFilterDescriptor | null | undefined;
        if (parsed && Array.isArray(parsed.filters) && parsed.filters.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Ignore malformed FilterState JSON
    }
    return undefined;
  }

  private static normalizeExtraFilter(
    extra: string | PlatformSQL | null | undefined
  ): string | PlatformSQL | undefined {
    if (!extra) return undefined;
    if (typeof extra === 'string') {
      const trimmed = extra.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return extra;
  }

  private static resolveProjectedFields(input: ViewerQueryPlannerInput): {
    Fields: string[];
    OmittedFields: string[];
  } {
    const entity = input.EntityInfo;
    const viewHasProperties = (input.ViewEntity?.PropertiesObject?.length ?? 0) > 0;
    const baseCandidateFields =
      viewHasProperties && !input.GridState && !input.HostColumnFields?.length
        ? entity.Fields.filter((f) => input.IncludeBinaryFields || !f.IsBinaryFieldType).map((f) => f.Name)
        : ComputeFieldsList(entity, input.GridState, input.HostColumnFields);

    // Auto-project hidden parent-row fields referenced by Master-Detail / drilldown bindings
    // (e.g. dashboard sourceForeignKeyField 'PersonID', query parameterBindings, related-view parentKeyField)
    // while ignoring invalid/non-existent field names and leaving visible columns untouched.
    const candidateFields = [...baseCandidateFields];
    const candidateLower = new Set(candidateFields.map((f) => f.trim().toLowerCase()));
    const detailRefFields = CollectDisplayConfigRequiredFields([
      input.ViewTypeConfig,
      input.DisplayConfig,
      input.GridState,
      input.ViewEntity?.DisplayState,
    ]);
    if (detailRefFields.length > 0) {
      const entityFieldByLower = new Map(entity.Fields.map((f) => [f.Name.trim().toLowerCase(), f.Name]));
      for (const refName of detailRefFields) {
        const lower = refName.trim().toLowerCase();
        const canonicalName = entityFieldByLower.get(lower);
        if (canonicalName && !candidateLower.has(lower)) {
          candidateLower.add(lower);
          candidateFields.push(canonicalName);
        }
      }
    }

    const denied = new Set<string>();
    if (input.User) {
      for (const f of entity.GetEffectiveDeniedReadFields(input.User)) {
        denied.add(f.trim().toLowerCase());
      }
    }
    if (input.DeniedReadFields) {
      for (const f of input.DeniedReadFields) {
        denied.add(f.trim().toLowerCase());
      }
    }

    const fields: string[] = [];
    const omitted: string[] = [];
    const binaryNames = new Set(
      entity.Fields.filter((f) => f.IsBinaryFieldType).map((f) => f.Name.toLowerCase())
    );

    for (const fieldName of candidateFields) {
      const key = fieldName.trim().toLowerCase();
      if (denied.has(key)) {
        omitted.push(fieldName);
        continue;
      }
      if (!input.IncludeBinaryFields && binaryNames.has(key)) {
        omitted.push(fieldName);
        continue;
      }
      fields.push(fieldName);
    }

    return { Fields: fields, OmittedFields: omitted };
  }

  private static resolveOrderBy(input: ViewerQueryPlannerInput): string | PlatformSQL | undefined {
    if (input.OrderBy) {
      return typeof input.OrderBy === 'string'
        ? input.OrderBy.trim() || undefined
        : input.OrderBy;
    }
    if (input.ServerSideSorting !== false && input.SortState?.field && input.SortState.direction) {
      return `${input.SortState.field} ${input.SortState.direction.toUpperCase()}`;
    }
    if (input.ViewEntity?.OrderByClause) {
      return input.ViewEntity.OrderByClause;
    }
    if (input.GridState?.sortSettings?.length) {
      return input.GridState.sortSettings
        .map((s) => `${s.field} ${(s.dir || 'asc').toUpperCase()}`)
        .join(', ');
    }
    return undefined;
  }

  private static resolveUserSearchString(input: ViewerQueryPlannerInput): string | undefined {
    if (input.ServerSideFiltering === false || (input.ViewEntity?.SmartFilterEnabled && !input.ReplaceViewWhereClause)) {
      return undefined;
    }
    const trimmed = input.UserSearchString?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }
}

