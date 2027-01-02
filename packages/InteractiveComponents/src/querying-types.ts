import type { RunQueryOrderBy, RunQueryResult } from '@memberjunction/core';
import type { JsonObject, JsonValue } from './json-types';

/**
 * Persisted canonical display configuration shape shared with `MJ: User Views.DisplayState`
 * and `MJ: Queries.DisplayState` (strict camelCase JSON keys matching live DB rows).
 */
export interface SimpleDisplayConfiguration {
    enabledViewTypeIds?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    universalSettings?: Record<string, JsonValue>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    viewTypeConfigs?: Array<{
        viewTypeId: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
        config: Record<string, JsonValue>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    }>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    defaultMode?: string; // case-violation-ok-legacy-back-compat: legacy DisplayState key
    enabledModes?: Readonly<Record<string, boolean>>; // case-violation-ok-legacy-back-compat: legacy DisplayState key
}

/**
 * JSON-safe field schema descriptor returned with `ExecuteQuery` responses,
 * aligned structurally with `@memberjunction/viewing-core` `IMJDataFieldSchema`.
 */
export interface SimpleDatasetFieldSummary {
    Name: string;
    DisplayName: string;
    DataType: string;
    SemanticRole?: string;
    IsDateOnly?: boolean;
    IsKey?: boolean;
    AllowedValues?: readonly string[];
    IsAggregate?: boolean;
    IsEditable?: boolean;
    IsLinkable?: boolean;
    Description?: string;
    Sequence?: number;
    MJ?: {
        SourceEntityName?: string;
        SourceEntityID?: string;
        SourceFieldName?: string;
        RelatedEntityName?: string;
        RelatedEntityID?: string;
        RelatedEntityFieldName?: string;
        RelatedEntityNameFieldMap?: string;
        EntityIDFieldName?: string;
        IsDeniedByFLS?: boolean;
        SQLBaseType?: string;
        SQLFullType?: string;
        ExtendedType?: string;
        ValueListType?: string;
        IsSummary?: boolean;
        IsComputed?: boolean;
    };
}

/**
 * JSON-safe dataset schema descriptor returned by `utilities.queries.ExecuteQuery`,
 * aligned structurally with `@memberjunction/viewing-core` `IMJDatasetSchema`.
 */
export interface SimpleDatasetSchemaSummary {
    Name: string;
    DisplayName?: string;
    SourceKind: 'entity' | 'query' | 'runtime';
    Fields: readonly SimpleDatasetFieldSummary[];
    KeyFields?: readonly string[];
    TitleField?: string;
    HasSelfReference?: boolean;
    HasGraphEdges?: boolean;
    DeniedFieldNames?: readonly string[];
    CanRead?: boolean;
    CanCreate?: boolean;
    CanUpdate?: boolean;
    CanDelete?: boolean;
}

/**
 * Selector identifying a saved `MJ: Queries` record by ID or name (+ optional category path).
 */
export interface SimpleQuerySelector {
    queryId?: string;
    queryName?: string;
    categoryPath?: string;
}

/**
 * JSON-safe metadata snapshot for a single `MJ: Query Fields` lineage entry.
 */
export interface SimpleQueryFieldDescriptor {
    Name: string;
    DisplayName?: string;
    Description?: string | null;
    Sequence?: number;
    SQLBaseType?: string | null;
    SQLFullType?: string | null;
    SourceEntityID?: string | null;
    SourceEntity?: string | null;
    SourceFieldName?: string | null;
    IsComputed?: boolean;
    IsSummary?: boolean;
}

/**
 * JSON-safe metadata snapshot for a single `MJ: Query Parameters` entry.
 */
export interface SimpleQueryParameterDescriptor {
    Name: string;
    Type?: string | null;
    DefaultValue?: string | null;
    IsRequired: boolean;
    Description?: string | null;
    SampleValue?: string | null;
}

/**
 * JSON-safe metadata snapshot for a persisted `MJ: Queries` record.
 */
export interface SimpleQueryInfo {
    ID: string;
    Name: string;
    Description?: string | null;
    CategoryID?: string | null;
    CategoryPath?: string | null;
    Status?: string | null;
    UserQuestion?: string | null;
    UsesTemplate?: boolean;
    ViewTypeID?: string | null;
    DisplayState?: SimpleDisplayConfiguration | null;
    Fields: SimpleQueryFieldDescriptor[];
    Parameters: SimpleQueryParameterDescriptor[];
    UserCanRun: boolean;
}

/**
 * Optional filter parameters for `utilities.queries.ListQueries`.
 */
export interface SimpleListQueriesParams {
    categoryId?: string;
    viewTypeId?: string;
    status?: string;
    maxResults?: number;
}

/**
 * Search parameters for `utilities.queries.SearchQueries`.
 */
export interface SimpleQuerySearchParams {
    searchText?: string;
    categoryId?: string;
    viewTypeId?: string;
    status?: string;
    maxResults?: number;
}

/**
 * Execution parameters for `utilities.queries.ExecuteQuery`.
 */
export interface SimpleExecuteQueryParams {
    queryId?: string;
    queryName?: string;
    categoryPath?: string;
    parameters?: Record<string, JsonValue>;
    maxRows?: number;
    startRow?: number;
    orderBy?: RunQueryOrderBy[];
    cacheLocal?: boolean;
}

/**
 * Result returned by `utilities.queries.ExecuteQuery`, pairing wire rows with
 * FLS-filtered `Schema` (`IMJDatasetSchema`-compatible) and canonical `DisplayConfiguration`.
 */
export interface SimpleExecuteQueryResult {
    Query: SimpleQueryInfo | null;
    RunQueryResult: RunQueryResult;
    Schema: SimpleDatasetSchemaSummary | null;
    DisplayConfiguration: SimpleDisplayConfiguration | null;
    TotalRowCount: number;
}

/**
 * Host querying utilities backed by `QueryInfo`, `QuerySchemaAdapter`, and permission/FLS enforcement.
 */
export interface SimpleQueryUtilities {
    GetQuery: (selector: SimpleQuerySelector | string) => Promise<SimpleQueryInfo | null>;
    ListQueries: (params?: SimpleListQueriesParams) => Promise<SimpleQueryInfo[]>;
    SearchQueries: (queryOrParams: string | SimpleQuerySearchParams) => Promise<SimpleQueryInfo[]>;
    ExecuteQuery: (params: SimpleExecuteQueryParams) => Promise<SimpleExecuteQueryResult>;
}

/**
 * Structured outcome returned by `utilities.ops.Execute(operationKey, input)`.
 */
export interface SimpleOperationExecuteResult<TOutput extends JsonValue = JsonValue> {
    Success: boolean;
    ResultCode: string;
    ErrorMessage?: string;
    Output?: TOutput;
    Handle?: string;
    ExecutionTimeMs?: number;
}

/**
 * Policy-gated remote operation surface exposed on `utilities.ops` across both in-realm
 * and opaque-origin sandbox hosts.
 */
export interface SimpleRemoteOperations {
    Execute: <TInput extends JsonObject = JsonObject, TOutput extends JsonValue = JsonValue>(
        operationKey: string,
        input: TInput,
    ) => Promise<SimpleOperationExecuteResult<TOutput>>;
}
