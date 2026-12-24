import {
  EntityPermissionType,
  QueryInfo, QueryFieldInfo,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { MJQueryEntityExtended } from '@memberjunction/core-entities';
import {
  NormalizeBuiltInViewTypeName,
  type DisplayRecord,
  type IDisplayConfiguration,
  type SortState,
} from '@memberjunction/display-core';
import { QuerySchemaAdapter, type IMJDatasetSchema } from '@memberjunction/viewing-core';
import type {
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
  ViewTypeRowLike,
} from '@memberjunction/ng-data-viewer';
import {
  ResolveViewTypeId,
  ResolveViewTypeNameFromKey,
  UpsertViewTypeConfigEntry,
} from '@memberjunction/ng-data-viewer';
import type {
  QueryEntityLinkClickEvent,
  QueryGridState,
  QueryRowClickEvent,
} from '../query-data-grid/models/query-grid-types';

/** User Settings key storing a non-editor's personal canonical `IDisplayConfiguration` for a saved query. */
export function GetQueryDisplayStateKey(queryId: string): string {
  return `QueryViewer_${queryId}_DisplayState`;
}

/** User Settings key storing a non-editor's personal active `ViewTypeID` for a saved query. */
export function GetQueryViewTypeIdKey(queryId: string): string {
  return `QueryViewer_${queryId}_ViewTypeID`;
}

/**
 * Safely parses canonical `IDisplayConfiguration` JSON from `MJ: Queries.DisplayState`
 * or per-user settings. Never reads or mutates `MJ: Queries.Configuration`.
 */
export function ParseQueryDisplayState(
  raw: string | null | undefined,
): IDisplayConfiguration | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as Partial<IDisplayConfiguration>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const result: IDisplayConfiguration = {};
    if (Array.isArray(parsed.enabledViewTypeIds)) {
      result.enabledViewTypeIds = parsed.enabledViewTypeIds.filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
      );
    }
    if (parsed.universalSettings && typeof parsed.universalSettings === 'object') {
      result.universalSettings = parsed.universalSettings;
    }
    if (Array.isArray(parsed.viewTypeConfigs)) {
      result.viewTypeConfigs = parsed.viewTypeConfigs.filter(
        (entry) =>
          Boolean(entry) &&
          typeof entry.viewTypeId === 'string' &&
          entry.config !== undefined &&
          entry.config !== null &&
          typeof entry.config === 'object',
      );
    }
    return result;
  } catch {
    return null;
  }
}

/**
 * Returns a copy of `config` with transient interactive filter state (`searchText`, `clientFilter`)
 * stripped from `universalSettings` so shared `MJ: Queries.DisplayState` records never open
 * pre-filtered for other users.
 */
export function StripTransientUniversalSettings(
  config: IDisplayConfiguration | null | undefined,
): IDisplayConfiguration | null {
  if (!config) {
    return null;
  }
  const result: IDisplayConfiguration = {
    ...(config.enabledViewTypeIds ? { enabledViewTypeIds: [...config.enabledViewTypeIds] } : {}),
    ...(config.viewTypeConfigs ? { viewTypeConfigs: config.viewTypeConfigs.map((entry) => ({ ...entry })) } : {}),
  };
  if (config.universalSettings) {
    const rest = { ...config.universalSettings };
    delete rest.searchText;
    delete rest.clientFilter;
    if (Object.keys(rest).length > 0) {
      result.universalSettings = rest;
    }
  }
  return result;
}

/** Serializes canonical `IDisplayConfiguration` JSON for `MJ: Queries.DisplayState`. */
export function SerializeQueryDisplayState(
  config: IDisplayConfiguration | null | undefined,
): string | null {
  if (!config) {
    return null;
  }
  return JSON.stringify(config);
}

/**
 * Converts a legacy per-user `QueryGridState` into a canonical `IDisplayConfiguration`
 * when a query has no `DisplayState` yet.
 */
export function BuildQueryDisplayConfigFromLegacyGridState(
  gridState: QueryGridState | null | undefined,
): IDisplayConfiguration | null {
  if (!gridState) {
    return null;
  }
  const sort: SortState[] = (gridState.sort ?? [])
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((s) => ({ field: s.field, direction: s.direction }));

  const base: IDisplayConfiguration = sort.length > 0 ? { universalSettings: { sort } } : {};
  const gridPayload: Record<string, unknown> = {
    columns: gridState.columns ?? [],
    sort: gridState.sort ?? [],
  };
  return UpsertViewTypeConfigEntry(base, 'Grid', gridPayload);
}

/**
 * Resolves the initial active ViewType name/key for a query viewer in priority order:
 * explicit `ViewTypeID` input → per-user saved `ViewTypeID` → `MJ: Queries.ViewTypeID` → `'Grid'`.
 */
export function ResolveQueryInitialViewType(
  queryInfo: MJQueryEntityExtended | null | undefined,
  explicitViewTypeId: string | null | undefined,
  savedViewTypeId: string | null | undefined,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): string {
  const candidates = [explicitViewTypeId, savedViewTypeId, queryInfo?.ViewTypeID];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (!trimmed) {
      continue;
    }
    const resolved = ResolveViewTypeNameFromKey(trimmed, viewTypes);
    if (resolved) {
      return resolved;
    }
  }
  return 'Grid';
}

/**
 * Resolves the canonical `MJ: View Types.ID` (UUID when metadata is available, otherwise trimmed key)
 * for persisting to `MJ: Queries.ViewTypeID`.
 */
export function ResolveQueryViewTypeIdForPersistence(
  viewTypeKey: string,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): string {
  return ResolveViewTypeId(viewTypeKey, viewTypes);
}

/**
 * Returns true when `queryInfo` is a persisted `MJ: Queries` row and the current user
 * has Update permission on it (allowing shared `ViewTypeID` / `DisplayState` persistence).
 */
/**
 * Canonical Update + RLS + record-level permission check for an `MJ: Queries` record.
 *
 * Shared across `<mj-query-viewer>`, `QueryBrowserResourceComponent`, and `MJQueryFormComponentExtended`
 * so entity permissions (`CanUpdate`), row-level security (`UserExemptFromRowLevelSecurity` or
 * `OwnerUserID === user.ID`), and `BaseEntity.CheckPermissions(Update)` stay 100% consistent.
 */
export function CanUserEditQuery(
  queryInfo: MJQueryEntityExtended | null | undefined,
  user: UserInfo | null | undefined,
  provider?: IMetadataProvider | null,
): boolean {
  if (!queryInfo?.ID) {
    return false;
  }
  let passedRecordCheck = false;
  if (typeof queryInfo.CheckPermissions === 'function') {
    try {
      if (!queryInfo.CheckPermissions(EntityPermissionType.Update, false)) {
        return false;
      }
      passedRecordCheck = true;
    } catch {
      return false;
    }
  }
  const md = provider ?? null;
  const entityInfo = typeof md?.EntityByName === 'function' ? md.EntityByName('MJ: Queries') : undefined;
  if (entityInfo && user) {
    const perms = entityInfo.GetUserPermisions(user);
    if (!perms?.CanUpdate) {
      return false;
    }
    if (typeof entityInfo.UserExemptFromRowLevelSecurity === 'function') {
      const exempt = entityInfo.UserExemptFromRowLevelSecurity(user, EntityPermissionType.Update);
      if (!exempt && !UUIDsEqual(queryInfo.OwnerUserID, user.ID)) {
        return false;
      }
    }
    return true;
  }
  return passedRecordCheck;
}

export function CanPersistQueryDisplayToRecord(
  queryInfo: MJQueryEntityExtended | null | undefined,
  user: UserInfo | null | undefined,
  provider?: IMetadataProvider | null,
): boolean {
  return CanUserEditQuery(queryInfo, user, provider);
}

/**
 * Resolves a metadata `QueryInfo` matching `queryEntity` via `provider.Queries` (preferred,
 * multi-provider safe) or constructs a lightweight `QueryInfo` snapshot from `GetAll()`.
 */
export function ResolveQueryInfo(
  queryEntity: MJQueryEntityExtended | null | undefined,
  provider: IMetadataProvider | null | undefined,
): QueryInfo | null {
  if (!queryEntity) {
    return null;
  }
  try {
    const raw = typeof queryEntity.GetAll === 'function' ? queryEntity.GetAll() : null;
    if (raw) {
      const info = new QueryInfo(raw, provider ?? undefined);
      // Hydrate Fields directly from MJQueryEntityExtended (QueryEngine) without triggering deprecated Metadata.QueryFields
      const extFields = queryEntity.QueryFields;
      if (Array.isArray(extFields) && extFields.length > 0) {
        const hydratedFields = extFields.map((f) => new QueryFieldInfo(typeof f.GetAll === 'function' ? f.GetAll() : f));
        Object.defineProperty(info, 'Fields', {
          value: hydratedFields,
          enumerable: true,
          configurable: true,
        });
      }
      return info;
    }
  } catch {
    // Minimal test doubles may omit full QueryInfo constructor data; fall through to provider.Queries.
  }
  const fromProvider = provider?.Queries?.find((q) => UUIDsEqual(q.ID, queryEntity.ID));
  return fromProvider ?? null;
}

/**
 * Builds an enriched `IMJDatasetSchema` for `queryInfo`, tolerating minimal test doubles
 * that omit full `QueryInfo` metadata getters.
 */
export function BuildQueryDatasetSchemaSafe(
  queryInfo: MJQueryEntityExtended | null | undefined,
  provider: IMetadataProvider | null | undefined,
  user: UserInfo | null | undefined,
  sampleRows?: readonly Record<string, unknown>[],
): IMJDatasetSchema | null {
  const resolved = ResolveQueryInfo(queryInfo, provider);
  if (!resolved) {
    return null;
  }
  try {
    return QuerySchemaAdapter.FromQuery(resolved, {
      Provider: provider ?? undefined,
      User: user ?? undefined,
      SampleRows: sampleRows as readonly DisplayRecord[] | undefined,
    });
  } catch {
    return null;
  }
}

/** Returns true for non-Grid modalities that should load the full query result set (within safety cap). */
export function IsAnalyticalQueryViewType(viewTypeNameOrDriver: string | null | undefined): boolean {
  const normalized = viewTypeNameOrDriver ? NormalizeBuiltInViewTypeName(viewTypeNameOrDriver) : null;
  if (!normalized) {
    return false;
  }
  return normalized !== 'Grid';
}

/** Converts `<mj-data-viewer>`'s `BeforeRelatedRecordOpen` event to `QueryEntityLinkClickEvent`. */
export function ToQueryEntityLinkEvent(
  args: DataViewerRelatedRecordEventArgs,
  rows: readonly Record<string, unknown>[],
): QueryEntityLinkClickEvent {
  const matchingRow = rows.find((r) => String(r[args.FieldName] ?? '') === args.RecordKey) ?? {};
  return {
    entityName: args.TargetEntityName,
    recordId: args.RecordKey,
    column: null,
    rowData: matchingRow,
  };
}

/** Converts `<mj-data-viewer>`'s `AfterRowOpen` event to `QueryRowClickEvent`. */
export function ToQueryRowClickEvent(args: DataViewerRowEventArgs): QueryRowClickEvent {
  return {
    rowData: args.Row as Record<string, unknown>,
    rowIndex: args.RowIndex,
    mouseEvent: new MouseEvent('dblclick'),
  };
}
