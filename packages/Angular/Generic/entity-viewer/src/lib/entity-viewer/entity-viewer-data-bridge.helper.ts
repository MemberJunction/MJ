import {
  EntityInfo,
  RunView,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import {
  NormalizeBuiltInViewTypeName,
  type DisplayRecord,
  type IDisplayConfiguration,
  type IFieldDisplayOverride,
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
import type { SortState, ViewGridColumnSetting, ViewGridState } from '../types';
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
 * - `'always'` (default) & `'auto'`: routes ALL 13 built-in modalities (`Grid`, `Cards`,
 *   `Kanban`, `Pivot`, `Chart`, `Timeline`, `Gantt`, `Calendar`, `Map`, `Cluster`,
 *   `Tag Cloud`, `Graph`, `Hierarchy`) through `<mj-data-viewer>`; only custom third-party
 *   non-built-in `IViewRenderer` plugins fall back to `#dynamicViewHost`.
 * - `'off'`: forces `#dynamicViewHost` for custom-renderer test harnesses.
 */
export function ShouldMountInDataViewer(
  option: ViewTypeOptionLike | null | undefined,
  config: Record<string, unknown> | null | undefined,
  mode: EntityViewerDataViewerMode = 'always',
): boolean {
  if (!option || mode === 'off') {
    return false;
  }
  const key = option.descriptor?.Name ?? option.key ?? option.label ?? '';
  const normalized = NormalizeBuiltInViewTypeName(key);
  // Preserve the dedicated vector-embedding + AI-label ClusterViewRendererComponent (@memberjunction/ng-clustering)
  // inside <mj-entity-viewer> instead of hijacking ClusterViewType with numeric-column scatter fallback.
  if (normalized === 'Cluster') {
    return false;
  }
  return normalized !== null || ShouldDelegateTimelineToGantt(key, config);
}

/**
 * Ancestor-stack cycle-safe JSON serializer for canonical DisplayState signatures.
 * Unlike a global WeakSet, shared non-circular sub-objects serialize normally while true cycles
 * never throw.
 */
export function ComputeSafeDisplayConfigSignature(config: IDisplayConfiguration | null | undefined): string {
  if (!config) return '';
  const ancestors: object[] = [];
  return JSON.stringify(config, function (_key: string, value: unknown): unknown {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
      ancestors.pop();
    }
    if (ancestors.includes(value)) {
      return '[Circular]';
    }
    ancestors.push(value);
    return value;
  });
}

/**
 * Projects canonical `ViewGridState.columnSettings` (visible/hidden, orderIndex, width, userDisplayName,
 * pinned) onto `universalSettings.fieldOverrides` + Grid pinned lists so `<mj-grid-data-renderer>`
 * honors saved User View column layouts and Columns-tab edits.
 */
export function ProjectGridStateToFieldOverrides(
  gridState: ViewGridState | null | undefined,
  existingOverrides?: readonly IFieldDisplayOverride[] | null,
): {
  FieldOverrides: IFieldDisplayOverride[];
  PinnedLeftFields: string[];
  PinnedRightFields: string[];
} {
  const settings = gridState?.columnSettings ?? [];
  if (settings.length === 0) {
    return {
      FieldOverrides: existingOverrides ? [...existingOverrides] : [],
      PinnedLeftFields: [],
      PinnedRightFields: [],
    };
  }
  const existingByName = new Map<string, IFieldDisplayOverride>();
  for (const ov of existingOverrides ?? []) {
    if (ov.fieldName) existingByName.set(ov.fieldName.toLowerCase(), ov);
  }
  const seen = new Set<string>();
  const overrides: IFieldDisplayOverride[] = [];
  const pinnedLeft: string[] = [];
  const pinnedRight: string[] = [];
  settings.forEach((col, idx) => {
    if (!col.Name) return;
    const key = col.Name.toLowerCase();
    seen.add(key);
    const prev = existingByName.get(key);
    overrides.push({
      ...(prev ?? {}),
      fieldName: col.Name,
      hidden: Boolean(col.hidden),
      sequence: col.orderIndex ?? idx,
      ...(col.width != null ? { width: col.width } : {}),
      ...(col.userDisplayName ? { displayName: col.userDisplayName } : {}),
    });
    if (col.pinned === 'left') pinnedLeft.push(col.Name);
    else if (col.pinned === 'right') pinnedRight.push(col.Name);
  });
  for (const [key, prev] of existingByName.entries()) {
    if (!seen.has(key)) {
      overrides.push(prev);
    }
  }
  return {
    FieldOverrides: overrides,
    PinnedLeftFields: pinnedLeft,
    PinnedRightFields: pinnedRight,
  };
}

/**
 * Merges `universalSettings.fieldOverrides` (e.g., after a column resize or column reorder in
 * `<mj-data-grid>`) back into canonical `ViewGridState.columnSettings`.
 */
export function MergeFieldOverridesIntoGridState(
  existingGridState: ViewGridState | null | undefined,
  overrides: readonly IFieldDisplayOverride[] | null | undefined,
  entity: EntityInfo | null | undefined,
): ViewGridState {
  const base: ViewGridState = existingGridState
    ? { ...existingGridState, columnSettings: [...(existingGridState.columnSettings ?? [])] }
    : { columnSettings: [] };
  if (!overrides || overrides.length === 0) {
    return base;
  }
  const existingByLower = new Map<string, ViewGridColumnSetting>();
  for (const col of base.columnSettings ?? []) {
    if (col.Name) {
      existingByLower.set(col.Name.toLowerCase(), { ...col });
    }
  }
  overrides.forEach((ov, idx) => {
    if (!ov.fieldName) return;
    const key = ov.fieldName.toLowerCase();
    const prev = existingByLower.get(key);
    const meta = entity?.Fields.find((f) => f.Name.toLowerCase() === key);
    const merged: ViewGridColumnSetting = {
      ...(prev ?? {
        Name: meta?.Name ?? ov.fieldName,
        ...(meta?.ID ? { ID: meta.ID } : {}),
        ...(meta?.DisplayName ? { DisplayName: meta.DisplayName } : {}),
      }),
      hidden: ov.hidden ?? prev?.hidden ?? false,
      orderIndex: ov.sequence ?? prev?.orderIndex ?? idx,
      ...(ov.width != null ? { width: ov.width } : prev?.width != null ? { width: prev.width } : {}),
      ...(ov.displayName ? { userDisplayName: ov.displayName } : {}),
    };
    existingByLower.set(key, merged);
  });
  base.columnSettings = Array.from(existingByLower.values()).sort(
    (a, b) => (a.orderIndex ?? Number.MAX_SAFE_INTEGER) - (b.orderIndex ?? Number.MAX_SAFE_INTEGER),
  );
  return base;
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
    ...(req.DateRanges && req.DateRanges.length > 0
      ? { DateRanges: req.DateRanges.map((r) => ({ ...r })) }
      : {}),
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
