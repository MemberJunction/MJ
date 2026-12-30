/**
 * @fileoverview Shared `utilities.queries` implementation backed by `@memberjunction/viewing-core`
 * (`QuerySchemaAdapter`), `QueryInfo`, and `RunQuery`. Enforces `UserHasRunPermissions` and
 * source-entity FLS projection before crossing a React component or sandbox boundary.
 * @module @memberjunction/react-runtime/utilities
 */

import {
  IMetadataProvider,
  OmitDeniedFieldKeys,
  QueryInfo,
  RunQueryParams,
  RunQueryResult,
  UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { IDisplayConfiguration } from '@memberjunction/display-core';
import {
  IsPlainObject,
  JsonObject,
  RuntimeValue,
  SimpleDatasetFieldSummary,
  SimpleDatasetSchemaSummary,
  SimpleDisplayConfiguration,
  SimpleExecuteQueryParams,
  SimpleExecuteQueryResult,
  SimpleListQueriesParams,
  SimpleQueryFieldDescriptor,
  SimpleQueryInfo,
  SimpleQueryParameterDescriptor,
  SimpleQuerySearchParams,
  SimpleQuerySelector,
  SimpleQueryUtilities,
} from '@memberjunction/interactive-component-types';
import {
  IMJDatasetSchema,
  QuerySchemaAdapter,
} from '@memberjunction/viewing-core';

/**
 * Host transport invoked by {@link CreateQueryingUtilities} for query discovery and execution.
 * Implemented by both in-realm containers and opaque sandboxed iframe RPC bridges.
 */
export interface QueryingHostTransport {
  GetQuery: (selector: SimpleQuerySelector | string) => Promise<SimpleQueryInfo | null>;
  ListQueries: (params?: SimpleListQueriesParams) => Promise<SimpleQueryInfo[]>;
  SearchQueries: (queryOrParams: string | SimpleQuerySearchParams) => Promise<SimpleQueryInfo[]>;
  ExecuteQuery: (params: SimpleExecuteQueryParams) => Promise<SimpleExecuteQueryResult>;
}

/**
 * Minimal metadata provider slice required by {@link CreateInRealmQueryingTransport}.
 * Full `@memberjunction/core` `IMetadataProvider` instances satisfy this interface directly.
 */
export interface QueryingMetadataSource {
  readonly CurrentUser: UserInfo;
  readonly Queries: QueryInfo[];
  readonly Entities: IMetadataProvider['Entities'];
  EntityByName: IMetadataProvider['EntityByName'];
  EntityByID?: IMetadataProvider['EntityByID'];
}

/**
 * Minimal RunQuery runner slice required by {@link CreateInRealmQueryingTransport}.
 * Full `@memberjunction/core` `RunQuery` instances satisfy this interface directly.
 */
export interface QueryingRunQuerySource {
  RunQuery: (params: RunQueryParams, contextUser?: UserInfo) => Promise<RunQueryResult>;
}

const DISPLAY_CONFIG_FIELD_KEYS: ReadonlySet<string> = new Set([
  'datefieldname',
  'datefield',
  'startdatefield',
  'enddatefield',
  'baselinestartfield',
  'baselineendfield',
  'latitudefield',
  'longitudefield',
  'latfield',
  'lngfield',
  'locationfield',
  'regionfield',
  'dimensionfields',
  'dimensions',
  'displayfields',
  'fields',
  'columns',
  'metricfields',
  'cardfields',
  'titlefields',
  'thumbnailfields',
  'xfield',
  'yfield',
  'sizefield',
  'groupbyfield',
  'swimlanefield',
  'assigneefield',
  'statusfield',
  'progressfield',
  'effortfield',
  'dependencyfield',
  'parentfield',
  'sourcefield',
  'targetfield',
  'edgelabelfield',
  'edgeweightfield',
  'nodecategoryfield',
  'nodelabelfield',
  'nodeweightfield',
  'tagfield',
  'colorfield',
  'colorbyfield',
  'iconfield',
  'labelfield',
  'titlefield',
  'namefield',
  'subtitlefield',
  'descriptionfield',
  'field',
  'fieldname',
  'sortfield',
  'sortbyfield',
  'valuefield',
  'secondaryvaluefield',
  'categoryfield',
  'seriesfield',
  'rowfields',
  'columnfields',
  'footerfields',
  'leftcolumns',
  'coverfield',
  'metricfield',
  'badgefield',
  'avatarfield',
  'duedatefield',
  'priorityfield',
  'weightfield',
  'values',
]);

/**
 * Safely parses a persisted `DisplayState` JSON string into a canonical
 * `IDisplayConfiguration` without rewriting keys.
 */
export function ParseDisplayConfiguration(
  raw: string | SimpleDisplayConfiguration | null | undefined,
): (IDisplayConfiguration & SimpleDisplayConfiguration) | null {
  if (!raw) {
    return null;
  }
  if (typeof raw === 'string') {
    try {
      const parsed: RuntimeValue = JSON.parse(raw);
      return IsPlainObject(parsed)
        ? (parsed as IDisplayConfiguration & SimpleDisplayConfiguration)
        : null;
    } catch {
      return null;
    }
  }
  return IsPlainObject(raw)
    ? (raw as IDisplayConfiguration & SimpleDisplayConfiguration)
    : null;
}

function scrubDeniedInDisplayValue(
  node: RuntimeValue,
  deniedLower: ReadonlySet<string>,
): RuntimeValue {
  if (Array.isArray(node)) {
    return node.map((item) => scrubDeniedInDisplayValue(item, deniedLower));
  }
  if (!IsPlainObject(node)) {
    return node;
  }

  const out: Record<string, RuntimeValue> = {};
  for (const [key, value] of Object.entries(node)) {
    const keyLower = key.trim().toLowerCase();
    if (keyLower === 'fieldoverrides' && Array.isArray(value)) {
      out[key] = value.filter((item) => {
        if (!IsPlainObject(item)) return false;
        const fieldName = Reflect.get(item, 'fieldName');
        return typeof fieldName !== 'string' || !deniedLower.has(fieldName.trim().toLowerCase());
      });
      continue;
    }
    if (keyLower === 'conditionalformatrules' && Array.isArray(value)) {
      out[key] = value.filter((item) => {
        if (!IsPlainObject(item)) return false;
        const fieldName = Reflect.get(item, 'field');
        return typeof fieldName !== 'string' || !deniedLower.has(fieldName.trim().toLowerCase());
      });
      continue;
    }
    if (DISPLAY_CONFIG_FIELD_KEYS.has(keyLower)) {
      if (typeof value === 'string') {
        if (deniedLower.has(value.trim().toLowerCase())) {
          continue;
        }
        out[key] = value;
        continue;
      }
      if (Array.isArray(value)) {
        const filtered: RuntimeValue[] = [];
        for (const item of value) {
          if (typeof item === 'string') {
            if (!deniedLower.has(item.trim().toLowerCase())) {
              filtered.push(item);
            }
          } else if (IsPlainObject(item)) {
            const candidate =
              Reflect.get(item, 'field') ??
              Reflect.get(item, 'fieldName') ??
              Reflect.get(item, 'Name') ??
              Reflect.get(item, 'Field');
            if (typeof candidate === 'string' && deniedLower.has(candidate.trim().toLowerCase())) {
              continue;
            }
            filtered.push(scrubDeniedInDisplayValue(item, deniedLower));
          } else {
            filtered.push(item);
          }
        }
        out[key] = filtered;
        continue;
      }
    }
    out[key] = scrubDeniedInDisplayValue(value, deniedLower);
  }
  return out;
}

/**
 * Scrubs FLS-denied field references from a serialized {@link SimpleDisplayConfiguration}.
 */
export function ScrubDeniedFieldsFromDisplayConfig(
  config: SimpleDisplayConfiguration | null | undefined,
  deniedFields: ReadonlySet<string> | null | undefined,
): SimpleDisplayConfiguration | null {
  if (!config) {
    return null;
  }
  if (!deniedFields || deniedFields.size === 0) {
    return config;
  }
  const deniedLower = new Set<string>();
  for (const field of deniedFields) {
    const normalized = field.trim().toLowerCase();
    if (normalized.length > 0) {
      deniedLower.add(normalized);
    }
  }
  if (deniedLower.size === 0) {
    return config;
  }
  return scrubDeniedInDisplayValue(config as RuntimeValue, deniedLower) as SimpleDisplayConfiguration;
}

/**
 * Projects an {@link IMJDatasetSchema} into a JSON-safe {@link SimpleDatasetSchemaSummary}
 * suitable for crossing both in-realm and sandbox MessagePort boundaries.
 */
export function SerializeDatasetSchemaSummary(
  schema: IMJDatasetSchema | null | undefined,
): SimpleDatasetSchemaSummary | null {
  if (!schema) {
    return null;
  }
  const fields: SimpleDatasetFieldSummary[] = schema.Fields.map((field) => ({
    Name: field.Name,
    DisplayName: field.DisplayName,
    DataType: field.DataType,
    ...(field.SemanticRole ? { SemanticRole: field.SemanticRole } : {}),
    ...(field.IsDateOnly !== undefined ? { IsDateOnly: field.IsDateOnly } : {}),
    ...(field.IsKey !== undefined ? { IsKey: field.IsKey } : {}),
    ...(field.AllowedValues ? { AllowedValues: [...field.AllowedValues] } : {}),
    ...(field.IsAggregate !== undefined ? { IsAggregate: field.IsAggregate } : {}),
    ...(field.IsEditable !== undefined ? { IsEditable: field.IsEditable } : {}),
    ...(field.IsLinkable !== undefined ? { IsLinkable: field.IsLinkable } : {}),
    ...(field.Description ? { Description: field.Description } : {}),
    ...(typeof field.Sequence === 'number' ? { Sequence: field.Sequence } : {}),
    ...(field.MJ
      ? {
          MJ: {
            ...(field.MJ.SourceEntityName ? { SourceEntityName: field.MJ.SourceEntityName } : {}),
            ...(field.MJ.SourceEntityID ? { SourceEntityID: field.MJ.SourceEntityID } : {}),
            ...(field.MJ.SourceFieldName ? { SourceFieldName: field.MJ.SourceFieldName } : {}),
            ...(field.MJ.RelatedEntityName ? { RelatedEntityName: field.MJ.RelatedEntityName } : {}),
            ...(field.MJ.RelatedEntityID ? { RelatedEntityID: field.MJ.RelatedEntityID } : {}),
            ...(field.MJ.RelatedEntityFieldName ? { RelatedEntityFieldName: field.MJ.RelatedEntityFieldName } : {}),
            ...(field.MJ.RelatedEntityNameFieldMap ? { RelatedEntityNameFieldMap: field.MJ.RelatedEntityNameFieldMap } : {}),
            ...(field.MJ.EntityIDFieldName ? { EntityIDFieldName: field.MJ.EntityIDFieldName } : {}),
            ...(field.MJ.IsDeniedByFLS !== undefined ? { IsDeniedByFLS: field.MJ.IsDeniedByFLS } : {}),
            ...(field.MJ.SQLBaseType ? { SQLBaseType: field.MJ.SQLBaseType } : {}),
            ...(field.MJ.SQLFullType ? { SQLFullType: field.MJ.SQLFullType } : {}),
            ...(field.MJ.ExtendedType ? { ExtendedType: String(field.MJ.ExtendedType) } : {}),
            ...(field.MJ.ValueListType ? { ValueListType: field.MJ.ValueListType } : {}),
            ...(field.MJ.IsSummary !== undefined ? { IsSummary: field.MJ.IsSummary } : {}),
            ...(field.MJ.IsComputed !== undefined ? { IsComputed: field.MJ.IsComputed } : {}),
          },
        }
      : {}),
  }));

  return {
    Name: schema.Name,
    ...(schema.DisplayName ? { DisplayName: schema.DisplayName } : {}),
    SourceKind: schema.SourceKind,
    Fields: fields,
    ...(schema.KeyFields ? { KeyFields: [...schema.KeyFields] } : {}),
    ...(schema.TitleField ? { TitleField: schema.TitleField } : {}),
    ...(schema.HasSelfReference !== undefined ? { HasSelfReference: schema.HasSelfReference } : {}),
    ...(schema.HasGraphEdges !== undefined ? { HasGraphEdges: schema.HasGraphEdges } : {}),
    ...(schema.DeniedFieldNames ? { DeniedFieldNames: [...schema.DeniedFieldNames] } : {}),
    ...(schema.CanRead !== undefined ? { CanRead: schema.CanRead } : {}),
    CanCreate: false,
    CanUpdate: false,
    CanDelete: false,
  };
}

/**
 * Strips FLS-denied fields from a serialized {@link SimpleQueryInfo}.
 */
export function StripDeniedFieldsFromQueryInfo(
  query: SimpleQueryInfo,
  deniedFields: ReadonlySet<string> | null | undefined,
): SimpleQueryInfo {
  if (!deniedFields || deniedFields.size === 0) {
    return query;
  }
  const deniedLower = new Set<string>();
  for (const field of deniedFields) {
    const normalized = field.trim().toLowerCase();
    if (normalized.length > 0) {
      deniedLower.add(normalized);
    }
  }
  if (deniedLower.size === 0) {
    return query;
  }

  return {
    ...query,
    Fields: query.Fields.filter((f) => !deniedLower.has(f.Name.trim().toLowerCase())),
    DisplayState: ScrubDeniedFieldsFromDisplayConfig(query.DisplayState, deniedLower),
  };
}

function readOptionalStringProp(source: object, key: string): string | null {
  const value = Reflect.get(source, key);
  return typeof value === 'string' ? value : null;
}

/**
 * Converts a {@link QueryInfo} into a JSON-safe, FLS-scrubbed {@link SimpleQueryInfo} snapshot.
 */
export function SerializeQueryInfo(
  query: QueryInfo,
  options?: {
    UserCanRun?: boolean;
    DeniedFields?: ReadonlySet<string> | null;
  },
): SimpleQueryInfo {
  const fields: SimpleQueryFieldDescriptor[] = (query.Fields ?? []).map((f) => ({
    Name: f.Name,
    DisplayName: f.Name,
    Description: f.Description ?? null,
    Sequence: f.Sequence,
    SQLBaseType: f.SQLBaseType ?? null,
    SQLFullType: f.SQLFullType ?? null,
    SourceEntityID: f.SourceEntityID ?? null,
    SourceEntity: f.SourceEntity ?? null,
    SourceFieldName: f.SourceFieldName ?? null,
    IsComputed: Boolean(f.IsComputed),
    IsSummary: Boolean(f.IsSummary),
  }));

  const parameters: SimpleQueryParameterDescriptor[] = (query.Parameters ?? []).map((p) => ({
    Name: p.Name,
    Type: p.Type ?? null,
    DefaultValue: p.DefaultValue ?? null,
    IsRequired: Boolean(p.IsRequired),
    Description: p.Description ?? null,
    SampleValue: p.SampleValue ?? null,
  }));

  const rawViewTypeId = readOptionalStringProp(query, 'ViewTypeID');
  const rawDisplayState = readOptionalStringProp(query, 'DisplayState');
  const parsedDisplay = ParseDisplayConfiguration(rawDisplayState);

  const snapshot: SimpleQueryInfo = {
    ID: query.ID,
    Name: query.Name,
    Description: query.Description ?? null,
    CategoryID: query.CategoryID ?? null,
    CategoryPath: query.CategoryPath ?? null,
    Status: query.Status ?? null,
    UserQuestion: readOptionalStringProp(query, 'UserQuestion'),
    UsesTemplate: Boolean(query.UsesTemplate),
    ViewTypeID: rawViewTypeId,
    DisplayState: parsedDisplay,
    Fields: fields,
    Parameters: parameters,
    UserCanRun: options?.UserCanRun ?? true,
  };

  return StripDeniedFieldsFromQueryInfo(snapshot, options?.DeniedFields);
}

/**
 * Normalizes a string or structured {@link SimpleQuerySelector}.
 */
export function NormalizeQuerySelector(selector: SimpleQuerySelector | string): SimpleQuerySelector {
  if (typeof selector === 'string') {
    const trimmed = selector.trim();
    const looksLikeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
    return looksLikeUuid ? { queryId: trimmed } : { queryName: trimmed };
  }
  return selector;
}

/**
 * Normalizes a string or structured {@link SimpleQuerySearchParams}.
 */
export function NormalizeQuerySearchParams(queryOrParams: string | SimpleQuerySearchParams): SimpleQuerySearchParams {
  if (typeof queryOrParams === 'string') {
    return { searchText: queryOrParams };
  }
  return queryOrParams;
}

/**
 * Normalizes `RunQueryResult` date values to ISO strings (matching the P11 wire contract).
 */
export function NormalizeQueryWireRows(rows: readonly object[]): JsonObject[] {
  return rows.map((row) => {
    const out: JsonObject = {};
    for (const [key, val] of Object.entries(row)) {
      if (val === undefined) {
        continue;
      }
      if (val instanceof Date) {
        out[key] = Number.isNaN(val.getTime()) ? '' : val.toISOString();
      } else {
        out[key] = val as JsonObject[string];
      }
    }
    return out;
  });
}

function findMatchingQuery(
  queries: readonly QueryInfo[],
  selector: SimpleQuerySelector,
): QueryInfo | null {
  if (selector.queryId) {
    return queries.find((q) => UUIDsEqual(q.ID, selector.queryId)) ?? null;
  }
  if (!selector.queryName) {
    return null;
  }
  const targetName = selector.queryName.trim().toLowerCase();
  const targetCategory = selector.categoryPath?.trim().toLowerCase();
  for (const query of queries) {
    if (query.Name.trim().toLowerCase() !== targetName) {
      continue;
    }
    if (targetCategory && (query.CategoryPath ?? '').trim().toLowerCase() !== targetCategory) {
      continue;
    }
    return query;
  }
  return null;
}

function canUserRunQuery(query: QueryInfo, user: UserInfo | null | undefined): boolean {
  if (!user) {
    return true;
  }
  if (typeof query.UserHasRunPermissions === 'function') {
    return query.UserHasRunPermissions(user);
  }
  return true;
}

function scoreQueryMatch(query: QueryInfo, searchText: string): number {
  const needle = searchText.trim().toLowerCase();
  if (!needle) {
    return 1;
  }
  const name = query.Name.toLowerCase();
  const description = (query.Description ?? '').toLowerCase();
  const question = (readOptionalStringProp(query, 'UserQuestion') ?? '').toLowerCase();
  const category = (query.CategoryPath ?? '').toLowerCase();
  const fieldNames = (query.Fields ?? []).map((f) => f.Name.toLowerCase()).join(' ');

  if (name === needle) return 100;
  if (name.startsWith(needle)) return 80;
  if (name.includes(needle)) return 60;
  if (question.includes(needle)) return 45;
  if (description.includes(needle)) return 35;
  if (category.includes(needle)) return 25;
  if (fieldNames.includes(needle)) return 15;
  return 0;
}

function filterQueriesByMeta(
  queries: readonly QueryInfo[],
  params: { categoryId?: string; viewTypeId?: string; status?: string },
  user: UserInfo | null | undefined,
): QueryInfo[] {
  return queries.filter((query) => {
    if (!canUserRunQuery(query, user)) {
      return false;
    }
    if (params.status && (query.Status ?? '').trim().toLowerCase() !== params.status.trim().toLowerCase()) {
      return false;
    }
    if (params.categoryId && !UUIDsEqual(query.CategoryID, params.categoryId)) {
      return false;
    }
    if (params.viewTypeId) {
      const vtId = readOptionalStringProp(query, 'ViewTypeID');
      if (!UUIDsEqual(vtId, params.viewTypeId)) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Wraps a {@link QueryingHostTransport} into the canonical {@link SimpleQueryUtilities} surface.
 */
export function CreateQueryingUtilities(transport: QueryingHostTransport): SimpleQueryUtilities {
  return {
    GetQuery: (selector) => transport.GetQuery(selector),
    ListQueries: (params) => transport.ListQueries(params),
    SearchQueries: (queryOrParams) => transport.SearchQueries(queryOrParams),
    ExecuteQuery: (params) => transport.ExecuteQuery(params),
  };
}

/**
 * Builds an {@link IMJDatasetSchema} for a saved {@link QueryInfo} using
 * `@memberjunction/viewing-core`'s {@link QuerySchemaAdapter}.
 */
export function BuildQueryDatasetSchema(
  query: QueryInfo,
  md: QueryingMetadataSource,
  resultFields?: RunQueryResult['Fields'],
  sampleRows?: readonly Record<string, unknown>[],
): IMJDatasetSchema {
  return QuerySchemaAdapter.FromQuery(query, {
    Provider: md as IMetadataProvider,
    User: md.CurrentUser,
    ResultFields: resultFields,
    SampleRows: sampleRows,
  });
}

/**
 * In-realm {@link QueryingHostTransport} backed by `IMetadataProvider.Queries`,
 * `QueryInfo.UserHasRunPermissions`, `QuerySchemaAdapter`, and source-entity FLS scrubbing.
 */
export function CreateInRealmQueryingTransport(
  md: QueryingMetadataSource,
  rq: QueryingRunQuerySource,
): QueryingHostTransport {
  const currentUser = md.CurrentUser;

  const serializeForUser = (query: QueryInfo): SimpleQueryInfo => {
    const schema = BuildQueryDatasetSchema(query, md);
    const denied = new Set((schema.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase()));
    return SerializeQueryInfo(query, {
      UserCanRun: canUserRunQuery(query, currentUser),
      DeniedFields: denied,
    });
  };

  return {
    GetQuery: async (rawSelector: SimpleQuerySelector | string): Promise<SimpleQueryInfo | null> => {
      const selector = NormalizeQuerySelector(rawSelector);
      const query = findMatchingQuery(md.Queries ?? [], selector);
      if (!query || !canUserRunQuery(query, currentUser)) {
        return null;
      }
      return serializeForUser(query);
    },

    ListQueries: async (params?: SimpleListQueriesParams): Promise<SimpleQueryInfo[]> => {
      const status = params?.status ?? 'Approved';
      const filtered = filterQueriesByMeta(
        md.Queries ?? [],
        { categoryId: params?.categoryId, viewTypeId: params?.viewTypeId, status },
        currentUser,
      );
      const limited = typeof params?.maxResults === 'number' && params.maxResults > 0
        ? filtered.slice(0, params.maxResults)
        : filtered;
      return limited.map(serializeForUser);
    },

    SearchQueries: async (queryOrParams: string | SimpleQuerySearchParams): Promise<SimpleQueryInfo[]> => {
      const params = NormalizeQuerySearchParams(queryOrParams);
      const status = params.status ?? 'Approved';
      const candidates = filterQueriesByMeta(
        md.Queries ?? [],
        { categoryId: params.categoryId, viewTypeId: params.viewTypeId, status },
        currentUser,
      );
      const searchText = (params.searchText ?? '').trim();
      const scored = candidates
        .map((query) => ({ query, score: scoreQueryMatch(query, searchText) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || a.query.Name.localeCompare(b.query.Name));
      const limited = typeof params.maxResults === 'number' && params.maxResults > 0
        ? scored.slice(0, params.maxResults)
        : scored;
      return limited.map((entry) => serializeForUser(entry.query));
    },

    ExecuteQuery: async (params: SimpleExecuteQueryParams): Promise<SimpleExecuteQueryResult> => {
      const query = findMatchingQuery(md.Queries ?? [], {
        queryId: params.queryId,
        queryName: params.queryName,
        categoryPath: params.categoryPath,
      });

      if (!query || !canUserRunQuery(query, currentUser)) {
        return {
          Query: null,
          RunQueryResult: {
            QueryID: params.queryId ?? '',
            QueryName: params.queryName ?? '',
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: 'Requested Saved Query was not found or is not accessible to the current user.',
          },
          Schema: null,
          DisplayConfiguration: null,
          TotalRowCount: 0,
        };
      }

      const rawResult = await rq.RunQuery(
        {
          QueryID: query.ID,
          QueryName: query.Name,
          CategoryPath: params.categoryPath ?? query.CategoryPath,
          Parameters: params.parameters,
          MaxRows: params.maxRows,
          StartRow: params.startRow,
          ...(params.orderBy && params.orderBy.length > 0 ? { OrderBy: params.orderBy } : {}),
          CacheLocal: params.cacheLocal,
        },
        currentUser,
      );

      const rawRows = Array.isArray(rawResult.Results) ? rawResult.Results : [];
      const schema = BuildQueryDatasetSchema(
        query,
        md,
        rawResult.Fields,
        rawRows as Record<string, unknown>[],
      );
      const denied = new Set((schema.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase()));
      const scrubbedRows = NormalizeQueryWireRows(
        rawRows.map((row) => OmitDeniedFieldKeys(row as Record<string, unknown>, denied)),
      );
      const serializedQuery = SerializeQueryInfo(query, {
        UserCanRun: true,
        DeniedFields: denied,
      });
      const sanitizedResult: RunQueryResult = {
        ...rawResult,
        Results: scrubbedRows,
        RowCount: rawResult.RowCount ?? scrubbedRows.length,
        TotalRowCount: rawResult.TotalRowCount ?? scrubbedRows.length,
      };
      const displayConfig = ScrubDeniedFieldsFromDisplayConfig(serializedQuery.DisplayState, denied);

      return {
        Query: serializedQuery,
        RunQueryResult: sanitizedResult,
        Schema: SerializeDatasetSchemaSummary(schema),
        DisplayConfiguration: displayConfig,
        TotalRowCount: sanitizedResult.TotalRowCount ?? scrubbedRows.length,
      };
    },
  };
}
