/**
 * Live MJAPI GraphQL data client for the L5R React Display Showcase.
 * Connects directly via `@memberjunction/graphql-dataprovider` and builds real
 * `IMJDatasetSchema` descriptors via `@memberjunction/viewing-core`.
 *
 * ZERO hardcoded mock fallbacks — every error, auth failure, and empty result surfaces clearly.
 */

import {
  EntityInfo,
  QueryInfo,
  RunView,
  SetProvider,
  type PlatformSQL,
} from '@memberjunction/core';
import {
  QueryEngine,
  type MJQueryEntityExtended,
} from '@memberjunction/core-entities';
import type { DisplayFieldValue, DisplayRecord } from '@memberjunction/display-core';
import {
  GraphQLDataProvider,
  GraphQLProviderConfigData,
} from '@memberjunction/graphql-dataprovider';
import { UUIDsEqual } from '@memberjunction/global';
import {
  EntitySchemaAdapter,
  QuerySchemaAdapter,
  type IMJDatasetSchema,
} from '@memberjunction/viewing-core';
import {
  ClassifyMJAPIError,
  FormatErrorMessage,
  NormalizeMJAPIEndpoints,
  type MJAPIConnectionSettings,
  type MJAPIErrorKind,
} from './mjapi-config.js';

export type DataSourceKind = 'entity' | 'query';

export interface EntityCatalogItem {
  ID: string;
  Name: string;
  DisplayName: string;
  SchemaName: string;
  Description: string;
  FieldCount: number;
  RowCountEstimate: number | null;
}

export interface QueryCatalogParam {
  Name: string;
  Type: 'string' | 'number' | 'date' | 'boolean' | 'array';
  IsRequired: boolean;
  DefaultValue: string;
  Description: string;
  SampleValue: string;
}

export interface QueryCatalogItem {
  ID: string;
  Name: string;
  Category: string;
  Description: string;
  Status: string;
  ParameterCount: number;
  Parameters: QueryCatalogParam[];
}

export interface LiveDatasetPayload {
  SourceKind: DataSourceKind;
  SourceID: string;
  SourceName: string;
  Rows: DisplayRecord[];
  Schema: IMJDatasetSchema;
  TotalRowCount: number;
  LoadedAt: string;
  ExecutionTimeMs: number;
}

export interface MJAPIConnectResult {
  Provider: GraphQLDataProvider;
  UserName: string;
  UserEmail: string;
  Entities: EntityCatalogItem[];
  Queries: QueryCatalogItem[];
}

export interface ShowcaseQueryError {
  Kind: MJAPIErrorKind;
  Message: string;
}

/** Converts an arbitrary runtime row returned by RunView/RunQuery into a pure L0 `DisplayRecord`. */
export function ToDisplayRecord(row: Record<string, unknown>): DisplayRecord {
  const output: DisplayRecord = {};
  for (const [key, value] of Object.entries(row)) {
    output[key] = normalizeFieldValue(value);
  }
  return output;
}

function normalizeFieldValue(value: unknown): DisplayFieldValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value instanceof Date
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    if (value.every((entry) => typeof entry === 'string')) {
      return value;
    }
    if (value.every((entry) => typeof entry === 'number')) {
      return value;
    }
    if (value.every((entry) => entry !== null && typeof entry === 'object' && !Array.isArray(entry))) {
      return value as readonly Record<string, unknown>[];
    }
    return JSON.stringify(value);
  }
  return JSON.stringify(value);
}

function mapEntityToCatalogItem(entity: EntityInfo): EntityCatalogItem {
  return {
    ID: entity.ID,
    Name: entity.Name,
    DisplayName: entity.DisplayNameOrName,
    SchemaName: entity.SchemaName ?? 'default',
    Description: entity.Description ?? '',
    FieldCount: entity.Fields?.length ?? 0,
    RowCountEstimate: typeof entity.RowCount === 'number' ? entity.RowCount : null,
  };
}

function mapQueryToCatalogItem(query: QueryInfo): QueryCatalogItem {
  const parameters: QueryCatalogParam[] = (query.Parameters ?? [])
    .filter((p) => !p.IsServerSet)
    .map((p) => ({
      Name: p.Name ?? '',
      Type: p.Type ?? 'string',
      IsRequired: Boolean(p.IsRequired),
      DefaultValue: p.DefaultValue ?? '',
      Description: p.Description ?? '',
      SampleValue: p.SampleValue ?? '',
    }));

  return {
    ID: query.ID,
    Name: query.Name,
    Category: query.Category ?? 'Uncategorized',
    Description: query.Description ?? '',
    Status: query.Status ?? 'Unknown',
    ParameterCount: parameters.length,
    Parameters: parameters,
  };
}

function mapQueryEntityToCatalogItem(query: MJQueryEntityExtended): QueryCatalogItem {
  const parameters: QueryCatalogParam[] = (query.QueryParameters ?? [])
    .filter((p) => !p.IsServerSet)
    .map((p) => ({
      Name: p.Name ?? '',
      Type: (p.Type ?? 'string') as QueryCatalogParam['Type'],
      IsRequired: Boolean(p.IsRequired),
      DefaultValue: p.DefaultValue ?? '',
      Description: p.Description ?? '',
      SampleValue: p.SampleValue ?? '',
    }));

  return {
    ID: query.ID,
    Name: query.Name,
    Category: query.Category ?? 'Uncategorized',
    Description: query.Description ?? '',
    Status: query.Status ?? 'Unknown',
    ParameterCount: parameters.length,
    Parameters: parameters,
  };
}

async function buildUserFacingCatalogs(provider: GraphQLDataProvider): Promise<{
  Entities: EntityCatalogItem[];
  Queries: QueryCatalogItem[];
}> {
  const user = provider.CurrentUser;
  const entities = provider.Entities
    .filter((entity) => {
      if (!user) return true;
      const permissions = entity.GetUserPermisions(user);
      return permissions.CanRead;
    })
    .map(mapEntityToCatalogItem)
    .sort((a, b) => a.DisplayName.localeCompare(b.DisplayName));

  let queries: QueryCatalogItem[];
  if (provider.Queries.length > 0) {
    queries = provider.Queries
      .filter((query) => !user || query.UserHasRunPermissions(user))
      .map(mapQueryToCatalogItem)
      .sort((a, b) => a.Name.localeCompare(b.Name));
  } else {
    const qe = QueryEngine.GetProviderInstance(provider, QueryEngine) as QueryEngine;
    await qe.Config(false, user, provider);
    queries = qe.Queries
      .filter((query) => !user || query.UserCanRun(user).canRun)
      .map(mapQueryEntityToCatalogItem)
      .sort((a, b) => a.Name.localeCompare(b.Name));
  }

  return { Entities: entities, Queries: queries };
}

/**
 * Establishes a live `GraphQLDataProvider` session against `settings.BaseUrl`.
 * Uses Bearer JWT (`Token`) and/or user API key (`UserApiKey`).
 */
export async function ConnectToLiveMJAPI(
  settings: MJAPIConnectionSettings,
): Promise<MJAPIConnectResult> {
  const endpoints = NormalizeMJAPIEndpoints(settings.BaseUrl, settings.WsUrl);
  const provider = new GraphQLDataProvider(true);

  const configData = new GraphQLProviderConfigData(
    settings.Token.trim(),
    endpoints.GraphQLUrl,
    endpoints.WsUrl,
    async () => settings.Token.trim(),
    undefined,
    undefined,
    undefined,
    undefined,
    settings.UserApiKey.trim() || undefined,
  );

  await provider.Config(configData);
  SetProvider(provider);

  if (provider.Entities.length === 0) {
    const causeMessage = provider.LastMetadataLoadError?.message;
    const message = causeMessage
      ? `Connected to ${endpoints.GraphQLUrl} but no entity metadata loaded: ${causeMessage}`
      : `Connected to ${endpoints.GraphQLUrl} but no entity metadata was returned. Provide a valid JWT Token or mj_sk_* User API Key if MJAPI requires authentication.`;
    throw new Error(message);
  }

  const catalogs = await buildUserFacingCatalogs(provider);
  return {
    Provider: provider,
    UserName: provider.CurrentUser?.Name ?? 'Authenticated User',
    UserEmail: provider.CurrentUser?.Email ?? '',
    Entities: catalogs.Entities,
    Queries: catalogs.Queries,
  };
}

/** Executes a live `RunView` for the selected entity and adapts its metadata to `IMJDatasetSchema`. */
export async function FetchLiveEntityDataset(
  provider: GraphQLDataProvider,
  entityName: string,
  maxRows: number,
  extraFilter: string | PlatformSQL,
): Promise<LiveDatasetPayload> {
  const entityInfo = provider.EntityByName(entityName);
  if (!entityInfo) {
    throw new Error(`Entity "${entityName}" was not found in live MJAPI metadata.`);
  }

  const resolvedExtraFilter: string | PlatformSQL | undefined =
    typeof extraFilter === 'string' ? (extraFilter.trim() || undefined) : extraFilter;

  const startedAt = performance.now();
  const rv = RunView.FromMetadataProvider(provider);
  const result = await rv.RunView<Record<string, unknown>>(
    {
      EntityName: entityInfo.Name,
      MaxRows: maxRows,
      ExtraFilter: resolvedExtraFilter,
      ResultType: 'simple',
    },
    provider.CurrentUser,
  );

  if (!result.Success) {
    throw new Error(result.ErrorMessage || `RunView failed for entity "${entityInfo.Name}".`);
  }

  const rows = (result.Results ?? []).map(ToDisplayRecord);
  const schema = EntitySchemaAdapter.FromEntity(entityInfo, {
    User: provider.CurrentUser ?? null,
    IncludeSystemFields: false,
    IncludeBinaryFields: false,
  });

  return {
    SourceKind: 'entity',
    SourceID: entityInfo.ID,
    SourceName: entityInfo.Name,
    Rows: rows,
    Schema: schema,
    TotalRowCount: result.TotalRowCount ?? rows.length,
    LoadedAt: new Date().toISOString(),
    ExecutionTimeMs: Math.round(performance.now() - startedAt),
  };
}

function coerceQueryParameters(
  query: QueryInfo,
  rawParams: Record<string, string>,
): Record<string, unknown> {
  const coerced: Record<string, unknown> = {};
  for (const param of query.Parameters ?? []) {
    if (param.IsServerSet || !param.Name) continue;
    const raw = rawParams[param.Name];
    if (raw === undefined || raw.trim() === '') {
      if (param.DefaultValue !== null && param.DefaultValue !== undefined && param.DefaultValue !== '') {
        coerced[param.Name] = coerceSingleParamValue(param.Type, param.DefaultValue);
      }
      continue;
    }
    coerced[param.Name] = coerceSingleParamValue(param.Type, raw);
  }
  return coerced;
}

function coerceSingleParamValue(
  paramType: QueryCatalogParam['Type'],
  rawValue: string,
): unknown {
  const trimmed = rawValue.trim();
  if (paramType === 'number') {
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : trimmed;
  }
  if (paramType === 'boolean') {
    return trimmed.toLowerCase() === 'true' || trimmed === '1';
  }
  if (paramType === 'array') {
    return trimmed
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return trimmed;
}

function coerceQueryEntityParameters(
  query: MJQueryEntityExtended,
  rawParams: Record<string, string>,
): Record<string, unknown> {
  const coerced: Record<string, unknown> = {};
  for (const param of query.QueryParameters ?? []) {
    if (param.IsServerSet || !param.Name) continue;
    const raw = rawParams[param.Name];
    if (raw === undefined || raw.trim() === '') {
      if (param.DefaultValue !== null && param.DefaultValue !== undefined && param.DefaultValue !== '') {
        coerced[param.Name] = coerceSingleParamValue((param.Type ?? 'string') as QueryCatalogParam['Type'], param.DefaultValue);
      }
      continue;
    }
    coerced[param.Name] = coerceSingleParamValue((param.Type ?? 'string') as QueryCatalogParam['Type'], raw);
  }
  return coerced;
}

/** Executes a live `RunQueryByID` and builds its `IMJDatasetSchema` from `QueryInfo` or `QueryEngine` + server field metadata. */
export async function FetchLiveQueryDataset(
  provider: GraphQLDataProvider,
  queryId: string,
  maxRows: number,
  rawParams: Record<string, string>,
): Promise<LiveDatasetPayload> {
  const queryInfo = provider.Queries.find((q) => UUIDsEqual(q.ID, queryId));
  let queryEntity: MJQueryEntityExtended | undefined;
  if (!queryInfo) {
    const qe = QueryEngine.GetProviderInstance(provider, QueryEngine) as QueryEngine;
    if (!qe.Loaded) {
      await qe.Config(false, provider.CurrentUser, provider);
    }
    queryEntity = qe.Queries.find((q) => UUIDsEqual(q.ID, queryId));
  }
  if (!queryInfo && !queryEntity) {
    throw new Error(`Query "${queryId}" was not found in live MJAPI metadata.`);
  }

  const targetId = queryInfo ? queryInfo.ID : (queryEntity as MJQueryEntityExtended).ID;
  const targetName = queryInfo ? queryInfo.Name : (queryEntity as MJQueryEntityExtended).Name;
  const startedAt = performance.now();
  const parameters = queryInfo
    ? coerceQueryParameters(queryInfo, rawParams)
    : coerceQueryEntityParameters(queryEntity as MJQueryEntityExtended, rawParams);
  const result = await provider.RunQueryByID(
    targetId,
    undefined,
    undefined,
    provider.CurrentUser,
    Object.keys(parameters).length > 0 ? parameters : undefined,
    maxRows,
  );

  if (!result.Success) {
    throw new Error(result.ErrorMessage || `RunQuery failed for query "${targetName}".`);
  }

  const rawRows = (result.Results ?? []) as Record<string, unknown>[];
  const rows = rawRows.map(ToDisplayRecord);
  const schema = queryInfo
    ? QuerySchemaAdapter.FromQuery(queryInfo, {
        Provider: provider,
        User: provider.CurrentUser ?? null,
        ResultFields: result.Fields ?? null,
        SampleRows: rawRows,
      })
    : QuerySchemaAdapter.FromResultFields(targetName, result.Fields ?? [], {
        Provider: provider,
        User: provider.CurrentUser ?? null,
        SampleRows: rawRows,
      });

  return {
    SourceKind: 'query',
    SourceID: targetId,
    SourceName: targetName,
    Rows: rows,
    Schema: schema,
    TotalRowCount: result.TotalRowCount ?? rows.length,
    LoadedAt: new Date().toISOString(),
    ExecutionTimeMs: Math.round(performance.now() - startedAt),
  };
}

/** Wraps an unknown error into a structured {@link ShowcaseQueryError}. */
export function ToShowcaseError(error: unknown): ShowcaseQueryError {
  const message = FormatErrorMessage(error);
  return {
    Kind: ClassifyMJAPIError(message),
    Message: message,
  };
}
