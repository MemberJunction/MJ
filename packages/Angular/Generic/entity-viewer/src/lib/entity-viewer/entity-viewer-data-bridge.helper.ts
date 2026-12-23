import {
  EntityInfo,
  RunView,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import {
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type DisplayRecord,
  type IDisplayConfiguration,
  type IUniversalDisplaySettings,
  type SortState as DisplaySortState,
} from '@memberjunction/display-core';
import { EntitySchemaAdapter, type IMJDatasetSchema } from '@memberjunction/viewing-core';
import { EntityViewDataSource } from '@memberjunction/viewing-core/datasources';
import {
  ResolveEffectiveViewType,
  ShouldDelegateTimelineToGantt,
  type DataViewerDataRequest,
  type DataViewerDrilldownRequest,
  type DataViewerRelatedRecordEventArgs,
  type ViewTypeRowLike,
} from '@memberjunction/ng-data-viewer';
import type { SortState } from '../types';
import type {
  ViewDataRequest,
  ViewDrilldownFilterRequest,
  ViewRelatedRecordNavigation,
} from '../view-types/view-type.contracts';

/** Modes controlling when `<mj-entity-viewer>` delegates rendering to L2A `<mj-data-viewer>`. */
export type EntityViewerDataViewerMode = 'auto' | 'always' | 'off';

/** Minimal view-type option projection accepted by bridge helpers. */
export interface ViewTypeOptionLike {
  readonly key?: string;
  readonly label?: string;
  readonly viewTypeId?: string;
  readonly descriptor?: { readonly Name?: string };
}

/** Parameters constructing an {@link EntityViewDataSource} for `<mj-entity-viewer>`. */
export interface CreateEntityViewDataSourceOptions {
  Entity: EntityInfo;
  Provider?: IMetadataProvider | null;
  User?: UserInfo | null;
  AlternateBaseView?: string | null;
  DefaultExtraFilter?: string | null;
  DefaultOrderBy?: string | null;
  DisplayConfiguration?: IDisplayConfiguration | null;
  OnSaveDisplayConfiguration?: (config: IDisplayConfiguration) => Promise<boolean>;
}

/** Newly promoted L2A modalities always hosted by `<mj-data-viewer>` in `'auto'` mode. */
const DATA_VIEWER_FIRST_MODALITIES: ReadonlySet<BuiltInViewTypeName> = new Set<BuiltInViewTypeName>([
  'Gantt',
  'Graph',
  'Hierarchy',
]);

/**
 * Constructs a multi-provider-safe L3 `EntityViewDataSource` using `RunView.FromMetadataProvider`
 * (never bare `new RunView()`).
 */
export function CreateEntityViewDataSource(
  options: CreateEntityViewDataSourceOptions,
): EntityViewDataSource<DisplayRecord> {
  const provider = options.Provider ?? options.Entity.OwningProvider ?? null;
  return new EntityViewDataSource<DisplayRecord>({
    Entity: options.Entity,
    Provider: provider,
    User: options.User ?? provider?.CurrentUser ?? null,
    DisplayConfiguration: options.DisplayConfiguration ?? null,
    OnSaveDisplayConfiguration: options.OnSaveDisplayConfiguration,
    ...(options.AlternateBaseView ? { AlternateBaseView: options.AlternateBaseView } : {}),
    ...(options.DefaultExtraFilter ? { DefaultExtraFilter: options.DefaultExtraFilter } : {}),
    ...(options.DefaultOrderBy ? { DefaultOrderBy: options.DefaultOrderBy } : {}),
    ...(provider
      ? {
          RunViewRunner: (params, contextUser) =>
            RunView.FromMetadataProvider(provider).RunView<DisplayRecord>(params, contextUser),
        }
      : {}),
  });
}

/** Safely derives an enriched `IMJDatasetSchema` for `entity` (tolerating minimal test mocks). */
export function BuildEntityDatasetSchemaSafe(
  entity: EntityInfo | null | undefined,
  user?: UserInfo | null,
): IMJDatasetSchema | null {
  if (!entity) {
    return null;
  }
  try {
    return EntitySchemaAdapter.FromEntity(entity, { User: user ?? undefined });
  } catch {
    return null;
  }
}

/**
 * Builds a canonical `IDisplayConfiguration` from `<mj-entity-viewer>`'s in-memory state,
 * preserving strict camelCase persisted JSON keys compatible with `MJ: User Views.DisplayState`.
 */
export function BuildCanonicalDisplayConfiguration(options: {
  ViewTypeConfigs: ReadonlyArray<{ viewTypeId: string; config: Record<string, unknown> }>;
  EnabledViewTypeIds?: readonly string[] | null;
  FilterText?: string | null;
  SortState?: SortState | null;
  ExistingUniversal?: IUniversalDisplaySettings | null;
}): IDisplayConfiguration {
  const sort: DisplaySortState[] | undefined =
    options.SortState?.field && options.SortState.direction
      ? [{ field: options.SortState.field, direction: options.SortState.direction }]
      : options.ExistingUniversal?.sort;

  const universal: IUniversalDisplaySettings = {
    ...(options.ExistingUniversal ?? {}),
    ...(options.FilterText !== undefined && options.FilterText !== null
      ? { searchText: options.FilterText }
      : {}),
    ...(sort && sort.length > 0 ? { sort } : {}),
  };

  const hasUniversal =
    Boolean(universal.searchText?.trim()) ||
    Boolean(universal.clientFilter) ||
    Boolean(universal.sort?.length) ||
    Boolean(universal.fieldOverrides?.length) ||
    Boolean(universal.conditionalFormatRules?.length);

  return {
    ...(options.EnabledViewTypeIds && options.EnabledViewTypeIds.length > 0
      ? { enabledViewTypeIds: [...options.EnabledViewTypeIds] }
      : {}),
    ...(hasUniversal ? { universalSettings: universal } : {}),
    viewTypeConfigs: options.ViewTypeConfigs.map((entry) => ({
      viewTypeId: entry.viewTypeId,
      config: { ...entry.config },
    })),
  };
}

/**
 * Returns a copy of `config` with transient `searchText` removed from `universalSettings`
 * so `<mj-entity-viewer>` never double-filters `<mj-data-viewer>` or persists search text.
 */
export function StripUniversalSearchText(
  config: IDisplayConfiguration | null | undefined,
): IDisplayConfiguration | null {
  if (!config) {
    return null;
  }
  const result: IDisplayConfiguration = {
    ...(config.enabledViewTypeIds ? { enabledViewTypeIds: [...config.enabledViewTypeIds] } : {}),
    ...(config.viewTypeConfigs
      ? { viewTypeConfigs: config.viewTypeConfigs.map((entry) => ({ ...entry })) }
      : {}),
  };
  if (config.universalSettings) {
    const rest: IUniversalDisplaySettings = { ...config.universalSettings };
    delete rest.searchText;
    const hasRemaining =
      Boolean(rest.clientFilter) ||
      Boolean(rest.sort?.length) ||
      Boolean(rest.fieldOverrides?.length) ||
      Boolean(rest.conditionalFormatRules?.length);
    if (hasRemaining) {
      result.universalSettings = rest;
    }
  }
  return result;
}

/**
 * Determines whether `<mj-entity-viewer>` should mount `option` inside L2A `<mj-data-viewer>`.
 * - `'off'`: always uses legacy dynamic `IViewRenderer` host.
 * - `'always'`: uses `<mj-data-viewer>` for any built-in modality.
 * - `'auto'` (default): uses `<mj-data-viewer>` for `Gantt`, `Graph`, `Hierarchy`, and delegated
 *   legacy `Timeline` views with `layoutMode: 'gantt'`.
 */
export function ShouldMountInDataViewer(
  option: ViewTypeOptionLike | null | undefined,
  config: Record<string, unknown> | null | undefined,
  mode: EntityViewerDataViewerMode,
): boolean {
  if (!option || mode === 'off') {
    return false;
  }
  const key = option.descriptor?.Name ?? option.key ?? option.label ?? '';
  const normalized = NormalizeBuiltInViewTypeName(key);
  if (mode === 'always') {
    return normalized !== null;
  }
  if (normalized && DATA_VIEWER_FIRST_MODALITIES.has(normalized)) {
    return true;
  }
  return ShouldDelegateTimelineToGantt(key, config);
}

/** Resolves the effective `<mj-data-viewer>` ViewType name for `option` (delegating Timeline Gantt mode). */
export function ResolveDataViewerActiveViewType(
  option: ViewTypeOptionLike | null | undefined,
  displayConfig: IDisplayConfiguration | null | undefined,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): string {
  const raw = option?.descriptor?.Name ?? option?.key ?? option?.label ?? option?.viewTypeId ?? 'Grid';
  return ResolveEffectiveViewType(raw, displayConfig, viewTypes).EffectiveViewTypeName;
}

/** Converts `<mj-data-viewer>`'s `BeforeRelatedRecordOpen` event to `ViewRelatedRecordNavigation`. */
export function ToViewRelatedRecordNavigation(
  args: DataViewerRelatedRecordEventArgs,
): ViewRelatedRecordNavigation {
  return {
    entityName: args.TargetEntityName,
    recordKey: args.RecordKey,
  };
}

/** Converts `<mj-data-viewer>`'s `DrilldownRequested` payload to `ViewDrilldownFilterRequest`. */
export function ToViewDrilldownFilterRequest(
  req: DataViewerDrilldownRequest,
): ViewDrilldownFilterRequest {
  return {
    Label: req.Label,
    Filters: req.Filters.map((f) => ({ ...f })),
  };
}

/** Converts `<mj-data-viewer>`'s `DataRequest` payload to `ViewDataRequest`. */
export function ToViewDataRequest(req: DataViewerDataRequest): ViewDataRequest {
  const validSort = req.Sort
    ?.filter((s): s is { field: string; direction: 'asc' | 'desc' } => s.direction === 'asc' || s.direction === 'desc')
    .map((s) => ({ field: s.field, direction: s.direction }));
  return {
    ...(validSort && validSort.length > 0 ? { sort: validSort } : {}),
    ...(req.Page !== undefined ? { page: req.Page } : {}),
    ...(req.PageSize !== undefined ? { pageSize: req.PageSize } : {}),
    ...(req.LoadAll !== undefined ? { loadAll: req.LoadAll } : {}),
  };
}
