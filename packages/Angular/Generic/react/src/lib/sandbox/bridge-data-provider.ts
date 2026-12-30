/**
 * @fileoverview Frame-side RPC bridge data provider and host-side policy-enforcing
 * dispatcher with uniform P11 RunView vs RunQuery date normalization and allowlisted
 * `utilities.ops.Execute` routing.
 * @module @memberjunction/ng-react/sandbox
 */

import {
  AssertClientInputWritableForUser,
  BaseEntity,
  BaseRemotableOperation,
  CompositeFilterDescriptor,
  CompositeKey,
  EntityFieldTSType,
  EntityInfo,
  FieldSecurityError,
  IMetadataProvider,
  IRemoteOperationProvider,
  IRunQueryProvider,
  KeyValuePair,
  Metadata,
  OmitDeniedFieldKeys,
  PlatformSQL,
  ProjectEntityValueRowsForUser,
  QueryInfo,
  RunQuery,
  RunQueryOrderBy,
  RunQueryParams,
  RunQueryResult,
  RunView,
  RunViewParams,
  RunViewResult,
  TypeScriptTypeFromSQLType,
  UserInfo,
} from '@memberjunction/core';
import { UserViewEngine } from '@memberjunction/core-entities';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
  ComponentCallbacks,
  ComponentEntitySimplePermission,
  ComponentUtilities,
  IsJsonObject,
  IsJsonValue,
  IsNonEmptyString,
  IsPlainObject,
  IsValidOperationKey,
  JsonArray,
  JsonObject,
  JsonValue,
  OpenUserViewOptions,
  RuntimeValue,
  SimpleCompositeFilterDescriptor,
  SimpleDatasetSchemaSummary,
  SimpleDisplayConfiguration,
  SimpleExecuteQueryParams,
  SimpleExecuteQueryResult,
  SimpleExecuteViewParams,
  SimpleExecuteViewResult,
  SimpleListQueriesParams,
  SimpleMetadata,
  SimpleQueryInfo,
  SimpleQuerySearchParams,
  SimpleQuerySelector,
  SimpleRunQuery,
  SimpleRunView,
  SimpleUserViewInfo,
  SimpleViewColumnInfo,
  SimpleViewingFilterAstNode,
  SimpleViewingRecord,
  SimpleViewSearchParams,
  SimpleViewSelector,
} from '@memberjunction/interactive-component-types';
import {
  BuildQueryDatasetSchema,
  CreateQueryingUtilities,
  CreateViewingUtilities,
  NormalizeQuerySearchParams,
  NormalizeQuerySelector,
  NormalizeQueryWireRows,
  QueryingMetadataSource,
  ScrubDeniedFieldsFromDisplayConfig,
  SerializeDatasetSchemaSummary,
  SerializeQueryInfo,
  SerializeUserViewEntity,
} from '@memberjunction/react-runtime';
import {
  ExtendedCompositeFilterDescriptor,
  ViewerQueryPlanner,
} from '@memberjunction/viewing-core';
import { ComponentAccessPolicy, ComponentAccessPolicyError } from './component-access-policy';
import {
  CreateRpcRequestMessage,
  CreateRpcResponseMessage,
  IsSandboxRpcRequestMessage,
  IsSandboxRpcResponseMessage,
  SandboxMessage,
  SandboxRpcError,
  SandboxRpcMethod,
  SandboxTransportAdapter,
  SandboxTransportUnsubscribe,
} from './sandbox-protocol';

/**
 * Default RPC timeout (ms) for host <-> frame data bridge calls.
 */
export const DEFAULT_BRIDGE_RPC_TIMEOUT_MS = 30_000; // 30s default timeout to prevent hung bridge promises on frame teardown

/**
 * Strongly-typed cell value inside a normalized simple-mode {@link RunViewResult} row.
 */
export type BridgeRowCellValue = JsonValue | Date | undefined;

/**
 * Plain-object row shape returned by {@link BridgeDataProvider.RunView} in `'simple'` mode.
 */
export type BridgeRunViewRow = Record<string, BridgeRowCellValue>;

export interface BridgeEntityFieldValueOption {
  Value: string;
  Code?: string;
  Sequence?: number;
}

/**
 * Serialized field metadata descriptor passed across the sandbox boundary so the
 * frame-side provider preserves schema richness while excluding FLS-denied fields.
 */
export interface BridgeEntityFieldMetadata {
  Name: string;
  CodeName?: string;
  DisplayName?: string;
  Description?: string;
  Type?: string;
  TSType?: string;
  IsPrimaryKey?: boolean;
  IsNameField?: boolean;
  AllowsNull?: boolean;
  DefaultInView?: boolean;
  Sequence?: number;
  ExtendedType?: string;
  ValueListType?: string;
  RelatedEntity?: string;
  PossibleValues?: readonly BridgeEntityFieldValueOption[];
}

/**
 * Serialized entity metadata descriptor passed to {@link BridgeDataProvider}.
 */
export interface BridgeEntityMetadata {
  ID?: string;
  Name: string;
  DisplayName?: string;
  Description?: string;
  Fields: readonly BridgeEntityFieldMetadata[];
}

/**
 * Structured outcome returned by bridged `utilities.ops.Execute(operationKey, input)` calls.
 */
export interface SandboxOperationExecuteResult<TOutput extends JsonValue = JsonValue> {
  Success: boolean;
  ResultCode: string;
  ErrorMessage?: string;
  Output?: TOutput;
  Handle?: string;
  ExecutionTimeMs?: number;
}

/**
 * `utilities.ops` contract exposed to sandboxed components (P11).
 */
export interface SandboxRemoteOperations {
  Execute<TInput extends JsonObject = JsonObject, TOutput extends JsonValue = JsonValue>(
    operationKey: string,
    input: TInput,
  ): Promise<SandboxOperationExecuteResult<TOutput>>;
}

/**
 * Extended {@link ComponentUtilities} surface adding policy-gated `ops` for sandboxed components.
 */
export interface SandboxComponentUtilities extends ComponentUtilities {
  ops: SandboxRemoteOperations;
}

/**
 * Outcome returned by bridged entity save/delete RPC calls.
 */
export interface BridgeEntityMutationResult {
  Success: boolean;
  ErrorMessage?: string;
  Record?: JsonObject;
}

/**
 * Options configuring the frame-side {@link BridgeDataProvider}.
 */
export interface BridgeDataProviderOptions {
  Entities?: readonly BridgeEntityMetadata[];
  TimeoutMs?: number;
  AccessPolicy?: ComponentAccessPolicy;
}

/**
 * Host-side RunView runner contract (satisfied by `RunView`).
 */
export interface SandboxHostRunViewRunner {
  RunView(params: RunViewParams): Promise<RunViewResult<BridgeRunViewRow>>;
  RunViews(params: RunViewParams[]): Promise<Array<RunViewResult<BridgeRunViewRow>>>;
}

/**
 * Host-side RunQuery runner contract (satisfied by `RunQuery`).
 */
export interface SandboxHostRunQueryRunner {
  RunQuery(params: RunQueryParams): Promise<RunQueryResult>;
}

/**
 * Host-side executor invoked for policy-approved `utilities.ops.Execute` calls.
 */
export type SandboxHostOperationExecutor = (operationKey: string, input: JsonObject) => Promise<SandboxOperationExecuteResult>;

/**
 * Notification callback invoked when {@link BridgeHostDispatcher} rejects a call via {@link ComponentAccessPolicy}.
 */
export type SandboxPolicyDenialCallback = (method: SandboxRpcMethod, error: ComponentAccessPolicyError) => void;

/**
 * Minimal provider surface required by {@link BridgeHostDispatcher}. Every
 * `IMetadataProvider` satisfies this contract directly.
 */
export type SandboxHostMetadataProvider = Pick<IMetadataProvider, 'Entities' | 'CurrentUser' | 'EntityByName' | 'GetEntityObject'> & {
  readonly Queries?: readonly QueryInfo[];
  EntityByID?: (id: string) => EntityInfo | undefined;
};

/**
 * Options configuring {@link BridgeHostDispatcher}.
 */
export interface BridgeHostDispatcherOptions {
  Provider?: IMetadataProvider | SandboxHostMetadataProvider;
  RunViewRunner?: SandboxHostRunViewRunner;
  RunQueryRunner?: SandboxHostRunQueryRunner;
  OperationExecutor?: SandboxHostOperationExecutor;
  OnPolicyDenied?: SandboxPolicyDenialCallback;
  OnOpenEntityRecord?: (entityName: string, primaryKey: JsonObject) => void | Promise<void>;
  OnOpenUserView?: (options: OpenUserViewOptions) => void | Promise<void>;
  OnCreateSimpleNotification?: (message: string, style: 'none' | 'success' | 'error' | 'warning' | 'info', hideAfter?: number) => void;
  OnSaveUserSettings?: (settings: JsonObject) => void | Promise<void>;
}

interface PendingRpcEntry {
  Method: SandboxRpcMethod;
  Resolve: (payload: JsonValue | undefined) => void;
  Reject: (reason: Error) => void;
  TimerId: ReturnType<typeof setTimeout>;
}

/**
 * Projects `EntityInfo` instances into enriched, FLS-filtered JSON-safe {@link BridgeEntityMetadata}
 * descriptors for sandbox initialization and `GetEntityMetadata` RPC responses.
 * When `user` is supplied, read-denied fields (`entity.GetEffectiveDeniedReadFields(user)`, which includes
 * hidden declared columns) are omitted.
 */
export function SerializeEntityMetadata(entities: readonly EntityInfo[], user?: UserInfo | null): BridgeEntityMetadata[] {
  return entities
    .filter((entity) => !user || !entity.Permissions?.length || entity.GetUserPermisions(user).CanRead)
    .map((entity) => {
      const denied = user ? entity.GetEffectiveDeniedReadFields(user) : new Set<string>();
      return {
        ...(entity.ID ? { ID: entity.ID } : {}),
        Name: entity.Name,
        ...(entity.DisplayName ? { DisplayName: entity.DisplayName } : {}),
        ...(entity.Description ? { Description: entity.Description } : {}),
        Fields: entity.Fields
          .filter((field) => !denied.has(field.Name.trim().toLowerCase()))
          .map((field) => {
            const values = Array.isArray(field.EntityFieldValues) && field.EntityFieldValues.length > 0
              ? field.EntityFieldValues.map((v) => ({
                  Value: v.Value,
                  ...(v.Code ? { Code: v.Code } : {}),
                  ...(typeof v.Sequence === 'number' ? { Sequence: v.Sequence } : {}),
                }))
              : undefined;
            return {
              Name: field.Name,
              ...(field.CodeName && field.CodeName !== field.Name ? { CodeName: field.CodeName } : {}),
              ...(field.DisplayName ? { DisplayName: field.DisplayName } : {}),
              ...(field.Description ? { Description: field.Description } : {}),
              Type: field.Type,
              TSType: field.TSType,
              IsPrimaryKey: field.IsPrimaryKey,
              IsNameField: field.IsNameField,
              AllowsNull: field.AllowsNull,
              DefaultInView: field.DefaultInView,
              Sequence: field.Sequence,
              ...(field.ExtendedType ? { ExtendedType: field.ExtendedType } : {}),
              ...(field.ValueListType ? { ValueListType: String(field.ValueListType) } : {}),
              ...(field.RelatedEntity ? { RelatedEntity: field.RelatedEntity } : {}),
              ...(values ? { PossibleValues: values } : {}),
            };
          }),
      };
    });
}

/**
 * Converts {@link BridgeEntityMetadata} descriptors into a JSON array preserving all enriched
 * schema fields cleanly without loss across `init` and `GetEntityMetadata` RPC payloads.
 */
export function SerializeBridgeEntityMetadataToJsonArray(entities: readonly BridgeEntityMetadata[]): JsonArray {
  return entities.map((entity) =>
    toJsonObject({
      ID: entity.ID,
      Name: entity.Name,
      DisplayName: entity.DisplayName,
      Description: entity.Description,
      Fields: entity.Fields.map((field) =>
        toJsonObject({
          Name: field.Name,
          CodeName: field.CodeName,
          DisplayName: field.DisplayName,
          Description: field.Description,
          Type: field.Type,
          TSType: field.TSType,
          IsPrimaryKey: field.IsPrimaryKey,
          IsNameField: field.IsNameField,
          AllowsNull: field.AllowsNull,
          DefaultInView: field.DefaultInView,
          Sequence: field.Sequence,
          ExtendedType: field.ExtendedType,
          ValueListType: field.ValueListType,
          RelatedEntity: field.RelatedEntity,
          PossibleValues: field.PossibleValues
            ? field.PossibleValues.map((v) => toJsonObject({ Value: v.Value, Code: v.Code, Sequence: v.Sequence }))
            : undefined,
        }),
      ),
    }),
  );
}

/**
 * Determines whether an entity field metadata entry represents a Date/DateTime column.
 */
export function IsDateEntityField(field: BridgeEntityFieldMetadata): boolean {
  if (field.TSType === EntityFieldTSType.Date) {
    return true;
  }
  if (typeof field.Type === 'string' && field.Type.trim().length > 0) {
    return TypeScriptTypeFromSQLType(field.Type) === EntityFieldTSType.Date;
  }
  return false;
}

function findBridgeEntity(entityName: string | undefined, entities: readonly BridgeEntityMetadata[]): BridgeEntityMetadata | undefined {
  if (!IsNonEmptyString(entityName)) {
    return undefined;
  }
  const wanted = entityName.trim().toLowerCase();
  return entities.find((entity) => typeof entity.Name === 'string' && entity.Name.trim().toLowerCase() === wanted);
}

/**
 * Resolves all row keys (`Name` and distinct `CodeName`) representing date/datetime
 * fields for `entityName`.
 */
export function CollectEntityDateKeys(entityName: string | undefined, entities: readonly BridgeEntityMetadata[]): string[] {
  const entity = findBridgeEntity(entityName, entities);
  if (!entity || !Array.isArray(entity.Fields)) {
    return [];
  }
  const keys: string[] = [];
  for (const field of entity.Fields) {
    if (!field || typeof field.Name !== 'string' || !IsDateEntityField(field)) {
      continue;
    }
    keys.push(field.Name);
    if (field.CodeName && field.CodeName !== field.Name) {
      keys.push(field.CodeName);
    }
  }
  return keys;
}

/**
 * Parses a single simple-mode date cell matching `ProviderBase.NormalizeSimpleRowTypes`:
 * valid `Date`, ISO/date string, or finite epoch number yields a `Date`; `null`,
 * `undefined`, empty strings, and unparseable values return `null` (left untouched).
 */
export function ParseBridgeDateCell(value: BridgeRowCellValue): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string') {
    if (value.trim().length === 0) {
      return null;
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return null;
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function normalizeSingleRunViewRow(row: BridgeRunViewRow, dateKeys: readonly string[]): BridgeRunViewRow | null {
  if (!row || typeof row !== 'object') {
    return null;
  }
  let copy: BridgeRunViewRow | null = null;
  for (const key of dateKeys) {
    const current = (copy ?? row)[key];
    if (current instanceof Date) {
      continue;
    }
    const parsed = ParseBridgeDateCell(current);
    if (parsed !== null) {
      copy = copy ?? { ...row };
      copy[key] = parsed;
    }
  }
  return copy;
}

/**
 * Uniformly deserializes `RunView` simple-mode date/datetime fields into `Date` instances
 * using entity field metadata (matching `ProviderBase.NormalizeSimpleRowTypes`).
 */
export function NormalizeBridgeRunViewRows(
  params: Pick<RunViewParams, 'EntityName' | 'ResultType'>,
  rows: BridgeRunViewRow[],
  entities: readonly BridgeEntityMetadata[],
): BridgeRunViewRow[] {
  if (params.ResultType === 'entity_object' || params.ResultType === 'count_only') {
    return rows;
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return rows;
  }
  const dateKeys = CollectEntityDateKeys(params.EntityName, entities);
  if (dateKeys.length === 0) {
    return rows;
  }
  let anyChanged = false;
  const normalized = rows.map((row) => {
    const updated = normalizeSingleRunViewRow(row, dateKeys);
    if (updated) {
      anyChanged = true;
      return updated;
    }
    return row;
  });
  return anyChanged ? normalized : rows;
}

/**
 * Applies P11 simple-mode date normalization to a {@link RunViewResult}.
 */
export function NormalizeBridgeRunViewResult(
  params: Pick<RunViewParams, 'EntityName' | 'ResultType'>,
  result: RunViewResult<BridgeRunViewRow>,
  entities: readonly BridgeEntityMetadata[],
): RunViewResult<BridgeRunViewRow> {
  if (!result?.Success || !Array.isArray(result.Results) || result.Results.length === 0) {
    return result;
  }
  const normalized = NormalizeBridgeRunViewRows(params, result.Results, entities);
  if (normalized === result.Results) {
    return result;
  }
  return {
    ...result,
    Results: normalized,
  };
}

function normalizeQueryCellValue(value: BridgeRowCellValue): JsonValue {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeQueryCellValue(item as BridgeRowCellValue));
  }
  if (IsPlainObject(value)) {
    return normalizeQueryRowToJson(value as Record<string, BridgeRowCellValue>);
  }
  if (IsJsonValue(value)) {
    return value;
  }
  return String(value);
}

function normalizeQueryRowToJson(row: Record<string, BridgeRowCellValue>): JsonObject {
  const out: JsonObject = {};
  for (const [key, val] of Object.entries(row)) {
    if (val !== undefined) {
      out[key] = normalizeQueryCellValue(val);
    }
  }
  return out;
}

/**
 * Enforces P11 parity for `RunQueryResult`: preserves all date/datetime strings as ISO strings
 * (never deserializing them to `Date`) and converts any `Date` instances produced by an in-memory
 * or structured-clone transport into ISO strings.
 */
export function NormalizeBridgeRunQueryResult(result: RunQueryResult): RunQueryResult {
  if (!result?.Success || !Array.isArray(result.Results) || result.Results.length === 0) {
    return result;
  }
  const normalizedRows: JsonObject[] = [];
  for (const row of result.Results) {
    if (row && typeof row === 'object') {
      normalizedRows.push(normalizeQueryRowToJson(row as Record<string, BridgeRowCellValue>));
    }
  }
  return {
    ...result,
    Results: normalizedRows,
  };
}

function toJsonValue(value: RuntimeValue | Date): JsonValue {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => toJsonValue(entry as RuntimeValue | Date));
  }
  if (IsPlainObject(value)) {
    return toJsonObject(value as Record<string, RuntimeValue | Date>);
  }
  if (IsJsonValue(value)) {
    return value;
  }
  return String(value);
}

function toJsonObject(obj: Record<string, RuntimeValue | Date>): JsonObject {
  const out: JsonObject = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val !== undefined) {
      out[key] = toJsonValue(val);
    }
  }
  return out;
}

function serializePlatformSqlOrString(value: string | PlatformSQL): JsonValue {
  if (typeof value === 'string') {
    return value;
  }
  return toJsonObject({
    default: value.default,
    sqlserver: value.sqlserver,
    postgresql: value.postgresql,
  });
}

function deserializePlatformSqlOrString(value: JsonValue | undefined): string | PlatformSQL | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (IsJsonObject(value) && typeof value['default'] === 'string') {
    const out: PlatformSQL = { default: value['default'] };
    if (typeof value['sqlserver'] === 'string') out.sqlserver = value['sqlserver'];
    if (typeof value['postgresql'] === 'string') out.postgresql = value['postgresql'];
    return out;
  }
  return undefined;
}

function serializeRunViewParams(params: RunViewParams): JsonObject {
  const out: JsonObject = {};
  if (params.EntityName !== undefined) out['EntityName'] = params.EntityName;
  if (params.ViewID !== undefined) out['ViewID'] = params.ViewID;
  if (params.ViewName !== undefined) out['ViewName'] = params.ViewName;
  if (params.ExtraFilter !== undefined) out['ExtraFilter'] = serializePlatformSqlOrString(params.ExtraFilter);
  if (params.OrderBy !== undefined) out['OrderBy'] = serializePlatformSqlOrString(params.OrderBy);
  if (params.Fields !== undefined) out['Fields'] = [...params.Fields];
  if (params.UserSearchString !== undefined) out['UserSearchString'] = params.UserSearchString;
  if (params.MaxRows !== undefined) out['MaxRows'] = params.MaxRows;
  if (params.StartRow !== undefined) out['StartRow'] = params.StartRow;
  if (params.ResultType !== undefined) out['ResultType'] = params.ResultType;
  if (params.CacheLocal !== undefined) out['CacheLocal'] = params.CacheLocal;
  if (params.IgnoreMaxRows !== undefined) out['IgnoreMaxRows'] = params.IgnoreMaxRows;
  if (params.SkipTotalRowCount !== undefined) out['SkipTotalRowCount'] = params.SkipTotalRowCount;
  if (params.AlternateBaseView !== undefined) out['AlternateBaseView'] = params.AlternateBaseView;
  return out;
}

function serializeRunQueryOrderBy(orderBy: ReadonlyArray<RunQueryOrderBy> | undefined): JsonValue[] | undefined {
  if (!Array.isArray(orderBy) || orderBy.length === 0) {
    return undefined;
  }
  // Forward every entry faithfully (including malformed Field / Direction values) so host-side
  // RunQuery validation produces the same error as the non-sandboxed execution path.
  return orderBy.map((item) => {
    const raw = item as unknown as Record<string, unknown> | null | undefined;
    const field = raw && typeof raw['Field'] === 'string' ? raw['Field'] : '';
    const direction = raw && typeof raw['Direction'] === 'string' ? raw['Direction'] : '';
    return { Field: field, Direction: direction };
  });
}

function parseRunQueryOrderBy(raw: JsonValue | undefined): RunQueryOrderBy[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  // Preserve malformed entries so provider-level validation rejects them identically to direct calls.
  return raw.map((item) => {
    if (!IsJsonObject(item)) {
      return { Field: '', Direction: '' as RunQueryOrderBy['Direction'] };
    }
    const field = typeof item['Field'] === 'string' ? item['Field'] : '';
    const direction = typeof item['Direction'] === 'string' ? item['Direction'] : '';
    return { Field: field, Direction: direction as RunQueryOrderBy['Direction'] };
  });
}

function serializeRunQueryParams(params: RunQueryParams): JsonObject {
  const out: JsonObject = {};
  if (params.QueryID !== undefined) out['QueryID'] = params.QueryID;
  if (params.QueryName !== undefined) out['QueryName'] = params.QueryName;
  if (params.CategoryPath !== undefined) out['CategoryPath'] = params.CategoryPath;
  if (params.Parameters !== undefined && IsPlainObject(params.Parameters)) {
    out['Parameters'] = toJsonObject(params.Parameters as Record<string, RuntimeValue | Date>);
  }
  if (params.MaxRows !== undefined) out['MaxRows'] = params.MaxRows;
  if (params.StartRow !== undefined) out['StartRow'] = params.StartRow;
  const serializedOrderBy = serializeRunQueryOrderBy(params.OrderBy);
  if (serializedOrderBy !== undefined) out['OrderBy'] = serializedOrderBy;
  if (params.CacheLocal !== undefined) out['CacheLocal'] = params.CacheLocal;
  return out;
}

function buildEmptyRunViewFailure(errorMessage: string): RunViewResult<BridgeRunViewRow> {
  return {
    Success: false,
    Results: [],
    RowCount: 0,
    TotalRowCount: 0,
    ExecutionTime: 0,
    ErrorMessage: errorMessage,
  };
}

function buildEmptyRunQueryFailure(params: RunQueryParams, errorMessage: string): RunQueryResult {
  return {
    QueryID: params.QueryID ?? '',
    QueryName: params.QueryName ?? '',
    Success: false,
    Results: [],
    RowCount: 0,
    TotalRowCount: 0,
    ExecutionTime: 0,
    ErrorMessage: errorMessage,
  };
}

function parseRunViewResult(payload: JsonValue | undefined): RunViewResult<BridgeRunViewRow> {
  if (!IsJsonObject(payload)) {
    return buildEmptyRunViewFailure('Malformed RunView RPC response payload.');
  }
  const resultsVal = payload['Results'];
  const rows: BridgeRunViewRow[] = Array.isArray(resultsVal) ? resultsVal.filter((entry): entry is JsonObject => IsJsonObject(entry)) : [];

  return {
    Success: payload['Success'] === true,
    Results: rows,
    RowCount: typeof payload['RowCount'] === 'number' ? payload['RowCount'] : rows.length,
    TotalRowCount: typeof payload['TotalRowCount'] === 'number' ? payload['TotalRowCount'] : rows.length,
    ExecutionTime: typeof payload['ExecutionTime'] === 'number' ? payload['ExecutionTime'] : 0,
    ErrorMessage: typeof payload['ErrorMessage'] === 'string' ? payload['ErrorMessage'] : '',
    UserViewRunID: typeof payload['UserViewRunID'] === 'string' ? payload['UserViewRunID'] : undefined,
  };
}

function parseRunQueryResult(params: RunQueryParams, payload: JsonValue | undefined): RunQueryResult {
  if (!IsJsonObject(payload)) {
    return buildEmptyRunQueryFailure(params, 'Malformed RunQuery RPC response payload.');
  }
  const resultsVal = payload['Results'];
  const rows: JsonObject[] = Array.isArray(resultsVal) ? resultsVal.filter((entry): entry is JsonObject => IsJsonObject(entry)) : [];

  return {
    QueryID: typeof payload['QueryID'] === 'string' ? payload['QueryID'] : (params.QueryID ?? ''),
    QueryName: typeof payload['QueryName'] === 'string' ? payload['QueryName'] : (params.QueryName ?? ''),
    Success: payload['Success'] === true,
    Results: rows,
    RowCount: typeof payload['RowCount'] === 'number' ? payload['RowCount'] : rows.length,
    TotalRowCount: typeof payload['TotalRowCount'] === 'number' ? payload['TotalRowCount'] : rows.length,
    ExecutionTime: typeof payload['ExecutionTime'] === 'number' ? payload['ExecutionTime'] : 0,
    ErrorMessage: typeof payload['ErrorMessage'] === 'string' ? payload['ErrorMessage'] : '',
  };
}

function parseFilterAstNode(obj: JsonObject): SimpleViewingFilterAstNode | null {
  const logicRaw = obj['logic'];
  if ((logicRaw === 'and' || logicRaw === 'or') && Array.isArray(obj['filters'])) {
    return parseBridgeCompositeFilter(obj);
  }
  const quantifier = obj['quantifier'] === 'none' ? 'none' : obj['quantifier'] === 'any' ? 'any' : null;
  if (quantifier && IsJsonObject(obj['list']) && typeof obj['list']['listId'] === 'string') {
    return {
      list: { listId: obj['list']['listId'] },
      quantifier,
    };
  }
  if (quantifier && IsJsonObject(obj['related']) && typeof obj['related']['relatedEntity'] === 'string') {
    const relObj = obj['related'];
    const relatedEntity: string = obj['related']['relatedEntity'];
    const whereObj = IsJsonObject(obj['where']) ? parseFilterAstNode(obj['where']) : null;
    if (relObj['kind'] === 'reverse' && typeof relObj['joinField'] === 'string') {
      return {
        related: { kind: 'reverse', relatedEntity, joinField: relObj['joinField'] },
        quantifier,
        where: whereObj,
      };
    }
    if (relObj['kind'] === 'forward' && typeof relObj['field'] === 'string') {
      return {
        related: { kind: 'forward', relatedEntity, field: relObj['field'] },
        quantifier,
        where: whereObj,
      };
    }
    if (relObj['kind'] === 'polymorphic' && typeof relObj['recordIdField'] === 'string') {
      return {
        related: {
          kind: 'polymorphic',
          relatedEntity,
          recordIdField: relObj['recordIdField'],
          ...(typeof relObj['entityIdField'] === 'string' ? { entityIdField: relObj['entityIdField'] } : {}),
        },
        quantifier,
        where: whereObj,
      };
    }
  }
  const field = typeof obj['field'] === 'string' ? obj['field'] : '';
  const operator = typeof obj['operator'] === 'string' ? obj['operator'] : 'eq';
  if (field.length > 0) {
    return {
      field,
      operator: operator as SimpleCompositeFilterDescriptor['filters'] extends Array<infer N>
        ? N extends { operator: infer O }
          ? O
          : never
        : never,
      value: obj['value'] as string | number | boolean | null,
    };
  }
  return null;
}

function parseBridgeCompositeFilter(obj: JsonObject): SimpleCompositeFilterDescriptor {
  const logicRaw = obj['logic'];
  const logic: SimpleCompositeFilterDescriptor['logic'] = logicRaw === 'or' ? 'or' : 'and';
  const rawFilters = Array.isArray(obj['filters']) ? obj['filters'] : [];
  const filters: SimpleViewingFilterAstNode[] = [];
  for (const entry of rawFilters) {
    if (IsJsonObject(entry)) {
      const parsed = parseFilterAstNode(entry);
      if (parsed) {
        filters.push(parsed);
      }
    }
  }
  return { logic, filters };
}

function parseBridgeUserViewInfo(obj: JsonObject): SimpleUserViewInfo {
  const filterRaw = IsJsonObject(obj['FilterState']) ? parseBridgeCompositeFilter(obj['FilterState']) : null;
  let gridState: SimpleUserViewInfo['GridState'] = null;
  if (IsJsonObject(obj['GridState'])) {
    const rawCols = Array.isArray(obj['GridState']['columnSettings']) ? obj['GridState']['columnSettings'] : undefined;
    const rawSorts = Array.isArray(obj['GridState']['sortSettings']) ? obj['GridState']['sortSettings'] : undefined;
    const columnSettings: SimpleViewColumnInfo[] | undefined = rawCols
      ? rawCols
          .filter((c): c is JsonObject => IsJsonObject(c) && typeof c['Name'] === 'string')
          .map((c) => ({
            ...(typeof c['ID'] === 'string' ? { ID: c['ID'] } : {}),
            Name: String(c['Name']),
            ...(typeof c['DisplayName'] === 'string' ? { DisplayName: c['DisplayName'] } : {}),
            ...(typeof c['hidden'] === 'boolean' ? { hidden: c['hidden'] } : {}),
            ...(typeof c['width'] === 'number' ? { width: c['width'] } : {}),
            ...(typeof c['orderIndex'] === 'number' ? { orderIndex: c['orderIndex'] } : {}),
          }))
      : undefined;
    const sortSettings = rawSorts
      ? rawSorts
          .filter((s): s is JsonObject => IsJsonObject(s) && typeof s['field'] === 'string')
          .map((s) => ({
            field: String(s['field']),
            dir: s['dir'] === 'desc' ? ('desc' as const) : ('asc' as const),
          }))
      : undefined;
    gridState = { columnSettings, sortSettings };
  }

  let displayState: SimpleUserViewInfo['DisplayState'] = null;
  if (IsJsonObject(obj['DisplayState'])) {
    const enabledRaw = IsJsonObject(obj['DisplayState']['enabledModes']) ? obj['DisplayState']['enabledModes'] : undefined;
    const enabledModes: Record<string, boolean> | undefined = enabledRaw
      ? Object.fromEntries(
          Object.entries(enabledRaw).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
        )
      : undefined;
    const rawViewTypeConfigs = Array.isArray(obj['DisplayState']['viewTypeConfigs'])
      ? obj['DisplayState']['viewTypeConfigs']
          .filter((entry): entry is JsonObject => IsJsonObject(entry) && typeof entry['viewTypeId'] === 'string' && IsJsonObject(entry['config']))
          .map((entry) => ({
            viewTypeId: String(entry['viewTypeId']),
            config: entry['config'] as JsonObject,
          }))
      : undefined;
    const rawEnabledIds = Array.isArray(obj['DisplayState']['enabledViewTypeIds'])
      ? obj['DisplayState']['enabledViewTypeIds'].filter((id): id is string => typeof id === 'string')
      : undefined;
    const rawUniversal = IsJsonObject(obj['DisplayState']['universalSettings'])
      ? obj['DisplayState']['universalSettings']
      : undefined;
    displayState = {
      ...(typeof obj['DisplayState']['defaultMode'] === 'string' ? { defaultMode: obj['DisplayState']['defaultMode'] } : {}),
      ...(enabledModes ? { enabledModes } : {}),
      ...(rawViewTypeConfigs ? { viewTypeConfigs: rawViewTypeConfigs } : {}),
      ...(rawEnabledIds ? { enabledViewTypeIds: rawEnabledIds } : {}),
      ...(rawUniversal ? { universalSettings: rawUniversal } : {}),
    };
  }

  const sortState = Array.isArray(obj['SortState'])
    ? obj['SortState']
        .filter((s): s is JsonObject => IsJsonObject(s) && typeof s['field'] === 'string')
        .map((s) => ({
          field: String(s['field']),
          direction: s['direction'] === 'desc' ? ('desc' as const) : ('asc' as const),
        }))
    : null;

  return {
    ID: typeof obj['ID'] === 'string' ? obj['ID'] : '',
    Name: typeof obj['Name'] === 'string' ? obj['Name'] : '',
    Description: typeof obj['Description'] === 'string' ? obj['Description'] : null,
    EntityID: typeof obj['EntityID'] === 'string' ? obj['EntityID'] : '',
    Entity: typeof obj['Entity'] === 'string' ? obj['Entity'] : '',
    CategoryID: typeof obj['CategoryID'] === 'string' ? obj['CategoryID'] : null,
    IsShared: obj['IsShared'] === true,
    IsDefault: obj['IsDefault'] === true,
    UserID: typeof obj['UserID'] === 'string' ? obj['UserID'] : '',
    UserCanView: obj['UserCanView'] === true,
    UserCanEdit: obj['UserCanEdit'] === true,
    UserCanDelete: obj['UserCanDelete'] === true,
    FilterState: filterRaw,
    WhereClause: typeof obj['WhereClause'] === 'string' ? obj['WhereClause'] : null,
    OrderByClause: typeof obj['OrderByClause'] === 'string' ? obj['OrderByClause'] : null,
    GridState: gridState,
    DisplayState: displayState,
    ViewTypeID: typeof obj['ViewTypeID'] === 'string' ? obj['ViewTypeID'] : null,
    SortState: sortState,
    AlternateBaseView: typeof obj['AlternateBaseView'] === 'string' ? obj['AlternateBaseView'] : null,
  };
}

function serializeUserViewInfoToJson(view: SimpleUserViewInfo): JsonObject {
  return toJsonObject({
    ID: view.ID,
    Name: view.Name,
    Description: view.Description ?? null,
    EntityID: view.EntityID,
    Entity: view.Entity,
    CategoryID: view.CategoryID ?? null,
    IsShared: view.IsShared,
    IsDefault: view.IsDefault,
    UserID: view.UserID,
    UserCanView: view.UserCanView,
    UserCanEdit: view.UserCanEdit,
    UserCanDelete: view.UserCanDelete,
    FilterState: view.FilterState
      ? toJsonObject({
          logic: view.FilterState.logic,
          filters: view.FilterState.filters as RuntimeValue,
        })
      : null,
    WhereClause: view.WhereClause ?? null,
    OrderByClause: view.OrderByClause ?? null,
    GridState: view.GridState
      ? toJsonObject({
          columnSettings: view.GridState.columnSettings as RuntimeValue,
          sortSettings: view.GridState.sortSettings as RuntimeValue,
        })
      : null,
    DisplayState: view.DisplayState
      ? toJsonObject(view.DisplayState as Record<string, RuntimeValue | Date>)
      : null,
    ViewTypeID: view.ViewTypeID ?? null,
    SortState: view.SortState as RuntimeValue,
    AlternateBaseView: view.AlternateBaseView ?? null,
  });
}

/**
 * Frame-side RPC data client executing `RunView`, `RunViews`, `RunQuery`, and
 * `utilities.ops.Execute` over a {@link SandboxTransportAdapter}.
 *
 * Enforces P11 parity: `RunView` simple-mode date/datetime fields deserialize into
 * `Date` instances from entity field metadata while `RunQuery` date fields remain
 * ISO strings.
 */
export class BridgeDataProvider {
  private readonly transport: SandboxTransportAdapter;
  private readonly timeoutMs: number;
  private readonly accessPolicy?: ComponentAccessPolicy;
  private readonly pendingRequests = new Map<string, PendingRpcEntry>();
  private readonly unsubscribe: SandboxTransportUnsubscribe;
  private entities: BridgeEntityMetadata[];
  private requestCounter = 0;
  private disposed = false;

  constructor(transport: SandboxTransportAdapter, options?: BridgeDataProviderOptions) {
    this.transport = transport;
    this.timeoutMs = options?.TimeoutMs ?? DEFAULT_BRIDGE_RPC_TIMEOUT_MS;
    this.accessPolicy = options?.AccessPolicy;
    this.entities = options?.Entities ? [...options.Entities] : [];
    this.unsubscribe = this.transport.Subscribe((message) => {
      this.handleMessage(message);
    });
  }

  /** Updates cached entity metadata used for P11 `RunView` date deserialization and `md.Entities`. */
  public SetEntityMetadata(entities: readonly BridgeEntityMetadata[]): void {
    this.entities = [...entities];
  }

  /** Returns the currently loaded {@link BridgeEntityMetadata} snapshot. */
  public GetEntityMetadata(): readonly BridgeEntityMetadata[] {
    return this.entities;
  }

  /**
   * Resolves metadata for a single saved `MJ: User Views` record across the sandbox RPC bridge.
   */
  public async GetView(selector: SimpleViewSelector | string): Promise<SimpleUserViewInfo | null> {
    const normalizedSelector: SimpleViewSelector =
      typeof selector === 'string'
        ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(selector.trim())
          ? { viewId: selector.trim() }
          : { viewName: selector.trim() }
        : selector;

    if (this.accessPolicy) {
      this.accessPolicy.AssertViewAccess({
        viewId: normalizedSelector.viewId,
        viewName: normalizedSelector.viewName,
        entityName: normalizedSelector.entityName,
      });
    }

    const raw = await this.sendRpcRequest('GetView', {
      ...(normalizedSelector.viewId ? { ViewID: normalizedSelector.viewId } : {}),
      ...(normalizedSelector.viewName ? { ViewName: normalizedSelector.viewName } : {}),
      ...(normalizedSelector.entityName ? { EntityName: normalizedSelector.entityName } : {}),
    });
    if (raw === null || raw === undefined) {
      return null;
    }
    if (!IsJsonObject(raw)) {
      throw new Error('Malformed GetView RPC response payload.');
    }
    return parseBridgeUserViewInfo(raw);
  }

  /**
   * Lists saved `MJ: User Views` accessible for `entityName` across the sandbox RPC bridge.
   */
  public async ListViewsForEntity(entityName: string): Promise<SimpleUserViewInfo[]> {
    if (this.accessPolicy) {
      this.accessPolicy.AssertViewListForEntity(entityName);
    }
    const raw = await this.sendRpcRequest('ListViewsForEntity', { EntityName: entityName });
    if (!Array.isArray(raw)) {
      return [];
    }
    const out: SimpleUserViewInfo[] = [];
    for (const item of raw) {
      if (IsJsonObject(item)) {
        out.push(parseBridgeUserViewInfo(item));
      }
    }
    return out;
  }

  /**
   * Searches accessible saved `MJ: User Views` across the sandbox RPC bridge.
   */
  public async SearchViews(queryOrParams: string | SimpleViewSearchParams): Promise<SimpleUserViewInfo[]> {
    const params: SimpleViewSearchParams =
      typeof queryOrParams === 'string' ? { searchText: queryOrParams } : queryOrParams;
    if (this.accessPolicy) {
      this.accessPolicy.AssertViewSearchAccess(params.entityName);
    }
    const raw = await this.sendRpcRequest(
      'SearchViews',
      toJsonObject({
        searchText: params.searchText,
        entityName: params.entityName,
        categoryId: params.categoryId,
        viewTypeId: params.viewTypeId,
        scope: params.scope,
        maxResults: params.maxResults,
      }),
    );
    if (!Array.isArray(raw)) {
      return [];
    }
    const out: SimpleUserViewInfo[] = [];
    for (const item of raw) {
      if (IsJsonObject(item)) {
        out.push(parseBridgeUserViewInfo(item));
      }
    }
    return out;
  }

  /**
   * Resolves metadata for a single saved `MJ: Queries` record across the sandbox RPC bridge.
   */
  public async GetQuery(selector: SimpleQuerySelector | string): Promise<SimpleQueryInfo | null> {
    const normalized = NormalizeQuerySelector(selector);
    if (this.accessPolicy) {
      this.accessPolicy.AssertQueryAccess(normalized.queryName, normalized.categoryPath, {
        queryId: normalized.queryId,
      });
    }
    const raw = await this.sendRpcRequest(
      'GetQuery',
      toJsonObject({
        queryId: normalized.queryId,
        queryName: normalized.queryName,
        categoryPath: normalized.categoryPath,
      }),
    );
    if (raw === null || raw === undefined) {
      return null;
    }
    return IsJsonObject(raw) ? (raw as unknown as SimpleQueryInfo) : null;
  }

  /**
   * Lists permitted saved `MJ: Queries` records across the sandbox RPC bridge.
   */
  public async ListQueries(params?: SimpleListQueriesParams): Promise<SimpleQueryInfo[]> {
    if (this.accessPolicy) {
      this.accessPolicy.AssertQueryListAccess();
    }
    const raw = await this.sendRpcRequest(
      'ListQueries',
      toJsonObject({
        categoryId: params?.categoryId,
        viewTypeId: params?.viewTypeId,
        status: params?.status,
        maxResults: params?.maxResults,
      }),
    );
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.filter((item): item is JsonObject => IsJsonObject(item)) as unknown as SimpleQueryInfo[];
  }

  /**
   * Searches permitted saved `MJ: Queries` records across the sandbox RPC bridge.
   */
  public async SearchQueries(queryOrParams: string | SimpleQuerySearchParams): Promise<SimpleQueryInfo[]> {
    const params = NormalizeQuerySearchParams(queryOrParams);
    if (this.accessPolicy) {
      this.accessPolicy.AssertQueryListAccess();
    }
    const raw = await this.sendRpcRequest(
      'SearchQueries',
      toJsonObject({
        searchText: params.searchText,
        categoryId: params.categoryId,
        viewTypeId: params.viewTypeId,
        status: params.status,
        maxResults: params.maxResults,
      }),
    );
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.filter((item): item is JsonObject => IsJsonObject(item)) as unknown as SimpleQueryInfo[];
  }

  /**
   * Executes a permitted saved `MJ: Queries` record across the sandbox RPC bridge,
   * returning wire rows plus FLS-filtered `Schema` and `DisplayConfiguration`.
   */
  public async ExecuteQuery(params: SimpleExecuteQueryParams): Promise<SimpleExecuteQueryResult> {
    if (this.accessPolicy) {
      const decision = this.accessPolicy.CheckQueryAccess(params.queryName, params.categoryPath, {
        queryId: params.queryId,
        requireExecute: true,
      });
      if (!decision.Allowed) {
        return {
          Query: null,
          RunQueryResult: buildEmptyRunQueryFailure(
            { QueryID: params.queryId, QueryName: params.queryName, CategoryPath: params.categoryPath },
            decision.Reason ?? 'Query execution denied.',
          ),
          Schema: null,
          DisplayConfiguration: null,
          TotalRowCount: 0,
        };
      }
    }
    try {
      const raw = await this.sendRpcRequest(
        'ExecuteQuery',
        toJsonObject({
          queryId: params.queryId,
          queryName: params.queryName,
          categoryPath: params.categoryPath,
          parameters: params.parameters,
          maxRows: params.maxRows,
          startRow: params.startRow,
          orderBy: serializeRunQueryOrderBy(params.orderBy),
          cacheLocal: params.cacheLocal,
        }),
      );
      if (!IsJsonObject(raw)) {
        return {
          Query: null,
          RunQueryResult: buildEmptyRunQueryFailure(
            { QueryID: params.queryId, QueryName: params.queryName, CategoryPath: params.categoryPath },
            'Malformed ExecuteQuery RPC response payload.',
          ),
          Schema: null,
          DisplayConfiguration: null,
          TotalRowCount: 0,
        };
      }
      const parsedResult = NormalizeBridgeRunQueryResult(
        parseRunQueryResult(
          { QueryID: params.queryId, QueryName: params.queryName, CategoryPath: params.categoryPath },
          raw['RunQueryResult'],
        ),
      );
      return {
        Query: IsJsonObject(raw['Query']) ? (raw['Query'] as unknown as SimpleQueryInfo) : null,
        RunQueryResult: parsedResult,
        Schema: IsJsonObject(raw['Schema']) ? (raw['Schema'] as unknown as SimpleDatasetSchemaSummary) : null,
        DisplayConfiguration: IsJsonObject(raw['DisplayConfiguration'])
          ? (raw['DisplayConfiguration'] as unknown as SimpleDisplayConfiguration)
          : null,
        TotalRowCount: typeof raw['TotalRowCount'] === 'number' ? raw['TotalRowCount'] : parsedResult.TotalRowCount ?? 0,
      };
    } catch (err) {
      return {
        Query: null,
        RunQueryResult: buildEmptyRunQueryFailure(
          { QueryID: params.queryId, QueryName: params.queryName, CategoryPath: params.categoryPath },
          err instanceof Error ? err.message : String(err),
        ),
        Schema: null,
        DisplayConfiguration: null,
        TotalRowCount: 0,
      };
    }
  }

  /**
   * Executes a saved or ad-hoc entity view via the host `ViewerQueryPlanner` + FLS-scrubbed bridge.
   */
  public async ExecuteView(params: SimpleExecuteViewParams): Promise<SimpleExecuteViewResult> {
    if (this.accessPolicy) {
      this.accessPolicy.AssertViewAccess({
        viewId: params.viewId,
        viewName: params.viewName,
        entityName: params.entityName,
        requireExecute: true,
      });
    }
    try {
      const rpcParams: Record<string, RuntimeValue | Date> = {
        viewId: params.viewId,
        viewName: params.viewName,
        entityName: params.entityName,
        extraFilter: typeof params.extraFilter === 'string'
          ? params.extraFilter
          : params.extraFilter
            ? serializePlatformSqlOrString(params.extraFilter)
            : undefined,
        draftFilter: params.draftFilter as RuntimeValue,
        replaceViewWhereClause: params.replaceViewWhereClause,
        orderBy: typeof params.orderBy === 'string'
          ? params.orderBy
          : params.orderBy
            ? serializePlatformSqlOrString(params.orderBy)
            : undefined,
        fields: params.fields,
        userSearchString: params.userSearchString,
        maxRows: params.maxRows,
        startRow: params.startRow,
        cacheLocal: params.cacheLocal,
        ignoreMaxRows: params.ignoreMaxRows,
        alternateBaseView: params.alternateBaseView,
      };
      const raw = await this.sendRpcRequest('ExecuteView', toJsonObject(rpcParams));
      if (!IsJsonObject(raw)) {
        return {
          View: null,
          RunViewResult: buildEmptyRunViewFailure('Malformed ExecuteView RPC response payload.'),
          TotalRowCount: 0,
        };
      }
      const viewObj = IsJsonObject(raw['View']) ? parseBridgeUserViewInfo(raw['View']) : null;
      const entityName = viewObj?.Entity || params.entityName;
      const parsedRunView = parseRunViewResult(raw['RunViewResult']);
      const normalizedRunView = NormalizeBridgeRunViewResult(
        { EntityName: entityName },
        parsedRunView,
        this.entities,
      );
      return {
        View: viewObj,
        RunViewResult: normalizedRunView,
        TotalRowCount: typeof raw['TotalRowCount'] === 'number' ? raw['TotalRowCount'] : normalizedRunView.TotalRowCount ?? 0,
        EffectiveFilter: IsJsonObject(raw['EffectiveFilter'])
          ? parseBridgeCompositeFilter(raw['EffectiveFilter'])
          : null,
      };
    } catch (err) {
      return {
        View: null,
        RunViewResult: buildEmptyRunViewFailure(err instanceof Error ? err.message : String(err)),
        TotalRowCount: 0,
      };
    }
  }

  /**
   * Requests the host UI to open a saved MemberJunction User View or entity view via RPC.
   */
  public async OpenUserView(options: OpenUserViewOptions): Promise<void> {
    if (this.accessPolicy) {
      this.accessPolicy.AssertViewAccess({
        viewId: options.viewId,
        viewName: options.viewName,
        entityName: options.entityName,
      });
    }
    await this.sendRpcRequest(
      'OpenUserView',
      toJsonObject({
        viewId: options.viewId,
        viewName: options.viewName,
        entityName: options.entityName,
        openInNewTab: options.openInNewTab,
      }),
    );
  }

  /**
   * Executes a single `RunView` RPC call and normalizes simple-mode date/datetime
   * columns into `Date` instances based on entity field metadata.
   */
  public async RunView(params: RunViewParams): Promise<RunViewResult<BridgeRunViewRow>> {
    if (this.accessPolicy) {
      const check = this.accessPolicy.CheckEntityAccess(params.EntityName, 'read');
      if (!check.Allowed) {
        return buildEmptyRunViewFailure(check.Reason ?? 'Entity read denied.');
      }
    }
    try {
      const raw = await this.sendRpcRequest('RunView', { Params: serializeRunViewParams(params) });
      const parsed = parseRunViewResult(raw);
      return NormalizeBridgeRunViewResult(params, parsed, this.entities);
    } catch (err) {
      return buildEmptyRunViewFailure(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Executes a batched `RunViews` RPC call and normalizes simple-mode date/datetime
   * columns per view result.
   */
  public async RunViews(paramsList: RunViewParams[]): Promise<Array<RunViewResult<BridgeRunViewRow>>> {
    if (this.accessPolicy) {
      for (const params of paramsList) {
        const check = this.accessPolicy.CheckEntityAccess(params.EntityName, 'read');
        if (!check.Allowed) {
          return paramsList.map(() => buildEmptyRunViewFailure(check.Reason ?? 'Entity read denied.'));
        }
      }
    }
    try {
      const raw = await this.sendRpcRequest('RunViews', {
        ParamsList: paramsList.map((params) => serializeRunViewParams(params)),
      });
      if (!Array.isArray(raw)) {
        return paramsList.map(() => buildEmptyRunViewFailure('Malformed RunViews RPC response payload.'));
      }
      return paramsList.map((params, index) => {
        const item = parseRunViewResult(raw[index]);
        return NormalizeBridgeRunViewResult(params, item, this.entities);
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return paramsList.map(() => buildEmptyRunViewFailure(message));
    }
  }

  /**
   * Executes a stored query via RPC while preserving all date values as ISO strings (P11).
   */
  public async RunQuery(params: RunQueryParams): Promise<RunQueryResult> {
    if (this.accessPolicy) {
      const check = this.accessPolicy.CheckQueryAccess(params.QueryName, params.CategoryPath, {
        queryId: params.QueryID,
        requireExecute: true,
      });
      if (!check.Allowed) {
        return buildEmptyRunQueryFailure(params, check.Reason ?? 'Query execution denied.');
      }
    }
    try {
      const raw = await this.sendRpcRequest('RunQuery', { Params: serializeRunQueryParams(params) });
      const parsed = parseRunQueryResult(params, raw);
      return NormalizeBridgeRunQueryResult(parsed);
    } catch (err) {
      return buildEmptyRunQueryFailure(params, err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Invokes a `BaseRemotableOperation` by key across the sandbox bridge (`utilities.ops.Execute`),
   * gated strictly by `ComponentAccessPolicy` on the host (and pre-validated here).
   */
  public async ExecuteOperation<TInput extends JsonObject = JsonObject, TOutput extends JsonValue = JsonValue>(
    operationKey: string,
    input: TInput,
  ): Promise<SandboxOperationExecuteResult<TOutput>> {
    if (!IsValidOperationKey(operationKey)) {
      return {
        Success: false,
        ResultCode: 'OPERATION_INVALID_KEY',
        ErrorMessage: `Invalid operationKey "${operationKey}": wildcards and empty keys are rejected.`,
      };
    }
    if (this.accessPolicy) {
      const check = this.accessPolicy.CheckOperationAccess(operationKey);
      if (!check.Allowed) {
        return {
          Success: false,
          ResultCode: check.Code ?? 'OPERATION_NOT_ALLOWED',
          ErrorMessage: check.Reason ?? `Operation "${operationKey}" is not allowed.`,
        };
      }
    }
    try {
      const raw = await this.sendRpcRequest('ExecuteOperation', {
        OperationKey: operationKey,
        Input: input,
      });
      if (!IsJsonObject(raw)) {
        return {
          Success: false,
          ResultCode: 'MALFORMED_RESPONSE',
          ErrorMessage: 'Malformed ExecuteOperation RPC response payload.',
        };
      }
      return {
        Success: raw['Success'] === true,
        ResultCode: typeof raw['ResultCode'] === 'string' ? raw['ResultCode'] : 'UNKNOWN',
        ErrorMessage: typeof raw['ErrorMessage'] === 'string' ? raw['ErrorMessage'] : undefined,
        Output: raw['Output'] as TOutput | undefined,
        Handle: typeof raw['Handle'] === 'string' ? raw['Handle'] : undefined,
        ExecutionTimeMs: typeof raw['ExecutionTimeMs'] === 'number' ? raw['ExecutionTimeMs'] : undefined,
      };
    } catch (err) {
      return {
        Success: false,
        ResultCode: 'RPC_ERROR',
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Saves an entity record across the bridge, subject to `create`/`update` access policy.
   */
  public async SaveEntity(entityName: string, fields: JsonObject, isNew: boolean = false): Promise<BridgeEntityMutationResult> {
    if (this.accessPolicy) {
      const perm: ComponentEntitySimplePermission = isNew ? 'create' : 'update';
      const check = this.accessPolicy.CheckEntityAccess(entityName, perm);
      if (!check.Allowed) {
        return { Success: false, ErrorMessage: check.Reason };
      }
    }
    try {
      const raw = await this.sendRpcRequest('SaveEntity', {
        EntityName: entityName,
        Fields: fields,
        IsNew: isNew,
      });
      if (!IsJsonObject(raw)) {
        return { Success: false, ErrorMessage: 'Malformed SaveEntity RPC response.' };
      }
      return {
        Success: raw['Success'] === true,
        ErrorMessage: typeof raw['ErrorMessage'] === 'string' ? raw['ErrorMessage'] : undefined,
        Record: IsJsonObject(raw['Record']) ? raw['Record'] : undefined,
      };
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Deletes an entity record across the bridge, subject to `delete` access policy.
   */
  public async DeleteEntity(entityName: string, primaryKeyValues: JsonObject): Promise<BridgeEntityMutationResult> {
    if (this.accessPolicy) {
      const check = this.accessPolicy.CheckEntityAccess(entityName, 'delete');
      if (!check.Allowed) {
        return { Success: false, ErrorMessage: check.Reason };
      }
    }
    try {
      const raw = await this.sendRpcRequest('DeleteEntity', {
        EntityName: entityName,
        PrimaryKey: primaryKeyValues,
      });
      if (!IsJsonObject(raw)) {
        return { Success: false, ErrorMessage: 'Malformed DeleteEntity RPC response.' };
      }
      return {
        Success: raw['Success'] === true,
        ErrorMessage: typeof raw['ErrorMessage'] === 'string' ? raw['ErrorMessage'] : undefined,
      };
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Builds the sandboxed {@link SandboxComponentUtilities} object passed to interactive components,
   * exposing enriched `md.Entities` and `utilities.views` (backed by `@memberjunction/viewing-core`
   * + policy-gated bridge RPC).
   */
  public CreateUtilities(): SandboxComponentUtilities {
    const rv: SimpleRunView = {
      RunView: (params: RunViewParams) => this.RunView(params),
      RunViews: (params: RunViewParams[]) => this.RunViews(params),
    };
    const rq: SimpleRunQuery = {
      RunQuery: (params: RunQueryParams) => this.RunQuery(params),
    };
    const entitiesSnapshot = this.entities.map(
      (entity) =>
        new EntityInfo({
          ID: entity.ID,
          Name: entity.Name,
          DisplayName: entity.DisplayName,
          Description: entity.Description,
          Fields: entity.Fields.map((field) => ({
            Name: field.Name,
            CodeName: field.CodeName,
            DisplayName: field.DisplayName,
            Description: field.Description,
            Type: field.Type,
            IsPrimaryKey: field.IsPrimaryKey,
            IsNameField: field.IsNameField,
            AllowsNull: field.AllowsNull,
            DefaultInView: field.DefaultInView,
            Sequence: field.Sequence,
            ExtendedType: field.ExtendedType,
            ValueListType: field.ValueListType,
            RelatedEntity: field.RelatedEntity,
            EntityFieldValues: field.PossibleValues?.map((v) => ({ ...v })),
          })),
        }),
    );
    const md: SimpleMetadata = {
      Entities: entitiesSnapshot,
      GetEntityObject: async (entityName: string): Promise<BaseEntity> => {
        throw new Error(`Direct BaseEntity instantiation for "${entityName}" is unavailable inside an opaque sandbox; use SaveEntity/RunView RPC.`);
      },
    };
    const ops: SandboxRemoteOperations = {
      Execute: <TInput extends JsonObject = JsonObject, TOutput extends JsonValue = JsonValue>(
        operationKey: string,
        input: TInput,
      ): Promise<SandboxOperationExecuteResult<TOutput>> => this.ExecuteOperation<TInput, TOutput>(operationKey, input),
    };
    const views = CreateViewingUtilities({
      GetView: (selector) => this.GetView(selector),
      ListViewsForEntity: (entityName) => this.ListViewsForEntity(entityName),
      SearchViews: (queryOrParams) => this.SearchViews(queryOrParams),
      ExecuteView: (params) => this.ExecuteView(params),
    });
    const queries = CreateQueryingUtilities({
      GetQuery: (selector) => this.GetQuery(selector),
      ListQueries: (params) => this.ListQueries(params),
      SearchQueries: (queryOrParams) => this.SearchQueries(queryOrParams),
      ExecuteQuery: (params) => this.ExecuteQuery(params),
    });

    return { md, rv, rq, ops, views, queries };
  }

  /**
   * Builds the sandboxed {@link ComponentCallbacks} bridge exposing `OpenEntityRecord`,
   * `OpenUserView`, `CreateSimpleNotification`, and `RegisterMethod`.
   */
  public CreateCallbacks(): ComponentCallbacks {
    return {
      OpenEntityRecord: (entityName: string, key: CompositeKey) => {
        const primaryKey: Record<string, RuntimeValue | Date> = {};
        if (key && Array.isArray(key.KeyValuePairs)) {
          for (const kvp of key.KeyValuePairs) {
            primaryKey[kvp.FieldName] = kvp.Value;
          }
        }
        void this.sendRpcRequest('OpenEntityRecord', {
          EntityName: entityName,
          PrimaryKey: toJsonObject(primaryKey),
        });
      },
      OpenUserView: (options: OpenUserViewOptions) => {
        void this.OpenUserView(options);
      },
      CreateSimpleNotification: (
        message: string,
        style: 'none' | 'success' | 'error' | 'warning' | 'info',
        hideAfter?: number,
      ) => {
        void this.sendRpcRequest(
          'CreateSimpleNotification',
          toJsonObject({
            Message: message,
            Style: style,
            HideAfter: hideAfter,
          }),
        );
      },
      RegisterMethod: () => {},
    };
  }

  /**
   * Disposes the provider, unsubscribing from transport and rejecting all pending calls.
   */
  public Dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribe();
    for (const [requestId, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.TimerId);
      pending.Reject(new Error(`BridgeDataProvider disposed before RPC "${pending.Method}" (${requestId}) completed.`));
    }
    this.pendingRequests.clear();
  }

  private sendRpcRequest(method: SandboxRpcMethod, params: JsonObject): Promise<JsonValue | undefined> {
    if (this.disposed || this.transport.IsClosed) {
      return Promise.reject(new Error(`Cannot send RPC "${method}": BridgeDataProvider is closed.`));
    }
    const requestId = `mj_rpc_${++this.requestCounter}`;
    return new Promise<JsonValue | undefined>((resolve, reject) => {
      const timerId = setTimeout(() => {
        if (this.pendingRequests.delete(requestId)) {
          reject(new Error(`Sandbox RPC "${method}" (${requestId}) timed out after ${this.timeoutMs}ms.`));
        }
      }, this.timeoutMs);

      this.pendingRequests.set(requestId, {
        Method: method,
        Resolve: resolve,
        Reject: reject,
        TimerId: timerId,
      });

      try {
        const message = CreateRpcRequestMessage(this.transport.ChannelId, {
          RequestId: requestId,
          Method: method,
          Params: params,
        });
        this.transport.Send(message);
      } catch (err) {
        clearTimeout(timerId);
        this.pendingRequests.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private handleMessage(message: SandboxMessage): void {
    if (this.disposed || !IsSandboxRpcResponseMessage(message)) {
      return;
    }
    const payload = message.Payload;
    const pending = this.pendingRequests.get(payload.RequestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.TimerId);
    this.pendingRequests.delete(payload.RequestId);

    if (payload.Success) {
      pending.Resolve(payload.Result);
    } else {
      const errMsg = payload.Error?.Message ?? `Sandbox RPC "${pending.Method}" failed.`;
      const error = new Error(errMsg);
      if (payload.Error?.Code) {
        error.name = payload.Error.Code;
      }
      pending.Reject(error);
    }
  }
}

function isFullMetadataProvider(provider: IMetadataProvider | SandboxHostMetadataProvider | undefined | null): provider is IMetadataProvider {
  return Boolean(provider && typeof provider === 'object' && 'Refresh' in provider && typeof provider.Refresh === 'function');
}

function isRemoteOperationProvider(
  provider: IMetadataProvider | SandboxHostMetadataProvider | undefined | null,
): provider is (IMetadataProvider | SandboxHostMetadataProvider) & IRemoteOperationProvider {
  return Boolean(
    provider &&
      typeof provider === 'object' &&
      'RouteOperation' in provider &&
      typeof (provider as { RouteOperation?: unknown }).RouteOperation === 'function',
  );
}

/**
 * Creates the default host-side executor dispatching `utilities.ops.Execute` through
 * `BaseRemotableOperation` via `MJGlobal.Instance.ClassFactory`, falling back to
 * `IRemoteOperationProvider.RouteOperation` when the operation is server-registered
 * (for example, Open App remote operations invoked from the browser).
 */
export function CreateDefaultOperationExecutor(provider: IMetadataProvider | SandboxHostMetadataProvider): SandboxHostOperationExecutor {
  return async (operationKey: string, input: JsonObject): Promise<SandboxOperationExecuteResult> => {
    const start = Date.now();
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, operationKey);
    if (!registration) {
      if (isRemoteOperationProvider(provider)) {
        const res = await provider.RouteOperation<JsonObject, JsonValue>(operationKey, input, {
          provider: isFullMetadataProvider(provider) ? provider : undefined,
          user: provider.CurrentUser,
        });
        return {
          Success: res.Success,
          ResultCode: res.ResultCode ?? (res.Success ? 'SUCCESS' : 'EXECUTION_ERROR'),
          ErrorMessage: res.ErrorMessage,
          Output: res.Output !== undefined ? toJsonValue(res.Output as RuntimeValue | Date) : undefined,
          Handle: res.Handle,
          ExecutionTimeMs: Date.now() - start,
        };
      }
      return {
        Success: false,
        ResultCode: 'UNKNOWN_OPERATION',
        ErrorMessage: `No BaseRemotableOperation registered for key "${operationKey}".`,
        ExecutionTimeMs: Date.now() - start,
      };
    }

    const op = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRemotableOperation<JsonObject, JsonValue>>(BaseRemotableOperation, operationKey);
    if (!op) {
      return {
        Success: false,
        ResultCode: 'OPERATION_INSTANTIATION_FAILED',
        ErrorMessage: `Failed to instantiate BaseRemotableOperation "${operationKey}".`,
        ExecutionTimeMs: Date.now() - start,
      };
    }

    const res = await op.Execute(input, {
      provider: isFullMetadataProvider(provider) ? provider : undefined,
      user: provider.CurrentUser,
    });

    return {
      Success: res.Success,
      ResultCode: res.ResultCode ?? (res.Success ? 'SUCCESS' : 'EXECUTION_ERROR'),
      ErrorMessage: res.ErrorMessage,
      Output: res.Output !== undefined ? toJsonValue(res.Output as RuntimeValue | Date) : undefined,
      Handle: res.Handle,
      ExecutionTimeMs: Date.now() - start,
    };
  };
}

function isRunQueryProvider(provider: IMetadataProvider | SandboxHostMetadataProvider | IRunQueryProvider | undefined | null): provider is IRunQueryProvider {
  return Boolean(
    provider &&
    typeof provider === 'object' &&
    'RunQuery' in provider &&
    typeof provider.RunQuery === 'function' &&
    'RunQueries' in provider &&
    typeof provider.RunQueries === 'function',
  );
}

function resolveRunQueryProvider(provider: IMetadataProvider | SandboxHostMetadataProvider | undefined | null): IRunQueryProvider | null {
  if (isRunQueryProvider(provider)) {
    return provider;
  }
  return null;
}

function assertSaveInputWritableForUser(entityInfo: EntityInfo | undefined, fields: JsonObject, user: UserInfo | null | undefined): void {
  AssertClientInputWritableForUser(entityInfo, fields, user);
  const oldValues = fields['OldValues___'];
  if (!entityInfo || !user || oldValues === undefined || oldValues === null) {
    return;
  }
  if (Array.isArray(oldValues)) {
    const oldValueKeys: Record<string, JsonValue> = {};
    for (const item of oldValues) {
      if (IsJsonObject(item) && typeof item['Key'] === 'string') {
        oldValueKeys[item['Key']] = null;
      }
    }
    AssertClientInputWritableForUser(entityInfo, oldValueKeys, user);
    return;
  }
  if (IsJsonObject(oldValues)) {
    AssertClientInputWritableForUser(entityInfo, oldValues, user);
  }
}

/**
 * Host-side RPC dispatcher enforcing {@link ComponentAccessPolicy} fail-closed before
 * delegating any request to `RunView`, `RunQuery`, `GetEntityObject`, or `BaseRemotableOperation`.
 */
export class BridgeHostDispatcher {
  private readonly transport: SandboxTransportAdapter;
  private readonly policy: ComponentAccessPolicy;
  private readonly provider: IMetadataProvider | SandboxHostMetadataProvider | undefined;
  private readonly runViewRunner: SandboxHostRunViewRunner;
  private readonly runQueryRunner: SandboxHostRunQueryRunner;
  private readonly operationExecutor: SandboxHostOperationExecutor;
  private readonly options: BridgeHostDispatcherOptions;
  private readonly unsubscribe: SandboxTransportUnsubscribe;
  private disposed = false;

  constructor(transport: SandboxTransportAdapter, policy: ComponentAccessPolicy, options?: BridgeHostDispatcherOptions) {
    this.transport = transport;
    this.policy = policy;
    this.options = options ?? {};
    this.provider = options?.Provider ?? Metadata.Provider;
    const fullProvider = isFullMetadataProvider(this.provider) ? this.provider : undefined;
    const effectiveProvider = fullProvider ?? Metadata.Provider;
    this.runViewRunner =
      options?.RunViewRunner ?? ((effectiveProvider ? RunView.FromMetadataProvider(effectiveProvider) : new RunView(null)) as SandboxHostRunViewRunner);
    this.runQueryRunner = options?.RunQueryRunner ?? new RunQuery(resolveRunQueryProvider(this.provider));
    this.operationExecutor =
      options?.OperationExecutor ??
      (this.provider
        ? CreateDefaultOperationExecutor(this.provider)
        : async (operationKey: string): Promise<SandboxOperationExecuteResult> => ({
            Success: false,
            ResultCode: 'PROVIDER_UNAVAILABLE',
            ErrorMessage: `Cannot execute operation "${operationKey}": no MetadataProvider configured.`,
          }));

    this.unsubscribe = this.transport.Subscribe((message) => {
      if (IsSandboxRpcRequestMessage(message)) {
        void this.dispatchRpcRequest(message.Payload.RequestId, message.Payload.Method, message.Payload.Params);
      }
    });
  }

  /**
   * Serializes entity metadata strictly for entities declared in {@link ComponentAccessPolicy},
   * stripped of any fields the current user lacks read permission for (`GetEffectiveDeniedReadFields`).
   */
  public SerializePermittedEntityMetadata(): BridgeEntityMetadata[] {
    const allowedNames = new Set(this.policy.GetAllowedEntityNames().map((name) => name.trim().toLowerCase()));
    const permittedEntities = (this.provider?.Entities ?? []).filter((entity) => allowedNames.has(entity.Name.trim().toLowerCase()));
    return SerializeEntityMetadata(permittedEntities, this.provider?.CurrentUser);
  }

  /**
   * Unsubscribes from the underlying transport.
   */
  public Dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribe();
  }

  private async dispatchRpcRequest(requestId: string, method: SandboxRpcMethod, params: JsonObject): Promise<void> {
    if (this.disposed || this.transport.IsClosed) {
      return;
    }
    try {
      const result = await this.executeMethod(method, params);
      if (this.disposed || this.transport.IsClosed) {
        return;
      }
      this.transport.Send(
        CreateRpcResponseMessage(this.transport.ChannelId, {
          RequestId: requestId,
          Success: true,
          Result: result,
        }),
      );
    } catch (err) {
      if (err instanceof ComponentAccessPolicyError) {
        this.options.OnPolicyDenied?.(method, err);
      }
      if (this.disposed || this.transport.IsClosed) {
        return;
      }
      const rpcError: SandboxRpcError =
        err instanceof ComponentAccessPolicyError
          ? { Code: err.Code, Message: err.message }
          : err instanceof FieldSecurityError
            ? { Code: 'FIELD_SECURITY_DENIED', Message: err.message }
            : { Code: 'DISPATCH_ERROR', Message: err instanceof Error ? err.message : String(err) };
      this.transport.Send(
        CreateRpcResponseMessage(this.transport.ChannelId, {
          RequestId: requestId,
          Success: false,
          Error: rpcError,
        }),
      );
    }
  }

  private async executeMethod(method: SandboxRpcMethod, params: JsonObject): Promise<JsonValue> {
    switch (method) {
      case 'RunView':
        return this.handleRunView(params);
      case 'RunViews':
        return this.handleRunViews(params);
      case 'RunQuery':
        return this.handleRunQuery(params);
      case 'ExecuteOperation':
        return this.handleExecuteOperation(params);
      case 'GetEntityMetadata':
        return this.handleGetEntityMetadata();
      case 'SaveEntity':
        return this.handleSaveEntity(params);
      case 'DeleteEntity':
        return this.handleDeleteEntity(params);
      case 'OpenEntityRecord':
        return this.handleOpenEntityRecord(params);
      case 'CreateSimpleNotification':
        return this.handleCreateSimpleNotification(params);
      case 'SaveUserSettings':
        return this.handleSaveUserSettings(params);
      case 'GetView':
        return this.handleGetView(params);
      case 'ListViewsForEntity':
        return this.handleListViewsForEntity(params);
      case 'SearchViews':
        return this.handleSearchViews(params);
      case 'ExecuteView':
        return this.handleExecuteView(params);
      case 'OpenUserView':
        return this.handleOpenUserView(params);
      case 'GetQuery':
        return this.handleGetQuery(params);
      case 'ListQueries':
        return this.handleListQueries(params);
      case 'SearchQueries':
        return this.handleSearchQueries(params);
      case 'ExecuteQuery':
        return this.handleExecuteQuery(params);
      default:
        throw new Error(`Unsupported sandbox RPC method "${method}".`);
    }
  }

  private assertReadableAndPrepareViewParams(viewParams: RunViewParams): {
    filteredParams: RunViewParams;
    entityInfo: EntityInfo | undefined;
    denied: ReadonlySet<string>;
  } {
    this.policy.AssertEntityAccess(viewParams.EntityName, 'read');
    const entityInfo = viewParams.EntityName ? this.provider?.EntityByName(viewParams.EntityName) : undefined;
    const currentUser = this.provider?.CurrentUser;
    if (!entityInfo || !currentUser) {
      return { filteredParams: viewParams, entityInfo, denied: new Set<string>() };
    }
    if (!entityInfo.GetUserPermisions(currentUser).CanRead) {
      throw new FieldSecurityError('*', entityInfo.Name, `Current user does not have Read permission on entity "${entityInfo.Name}".`);
    }
    const denied = entityInfo.GetEffectiveDeniedReadFields(currentUser);
    if (denied.size === 0 || !Array.isArray(viewParams.Fields)) {
      return { filteredParams: viewParams, entityInfo, denied };
    }
    return {
      filteredParams: {
        ...viewParams,
        Fields: viewParams.Fields.filter((f) => !denied.has(f.trim().toLowerCase())),
      },
      entityInfo,
      denied,
    };
  }

  private scrubRowsHostSide(
    result: RunViewResult<BridgeRunViewRow>,
    entityInfo: EntityInfo | undefined,
    denied: ReadonlySet<string>,
  ): RunViewResult<BridgeRunViewRow> {
    const currentUser = this.provider?.CurrentUser;
    if (!entityInfo || !currentUser || !result.Success || !Array.isArray(result.Results)) {
      return result;
    }
    // fls-guard: host-side Read field projection enforced before MessagePort serialization
    const projected = ProjectEntityValueRowsForUser(
      this.provider as IMetadataProvider,
      entityInfo,
      result.Results,
      currentUser,
    ) ?? result.Results;
    const scrubbed = projected.map((row) => OmitDeniedFieldKeys(row, denied));
    return {
      ...result,
      Results: scrubbed,
    };
  }

  private async handleRunView(params: JsonObject): Promise<JsonValue> {
    const rawParams = this.extractRunViewParams(params['Params']);
    const { filteredParams, entityInfo, denied } = this.assertReadableAndPrepareViewParams(rawParams);
    const result = await this.runViewRunner.RunView(filteredParams);
    return this.serializeRunViewResult(this.scrubRowsHostSide(result, entityInfo, denied));
  }

  private async handleRunViews(params: JsonObject): Promise<JsonValue> {
    const rawList = params['ParamsList'];
    if (!Array.isArray(rawList)) {
      throw new Error('RunViews requires ParamsList array.');
    }
    const prepared = rawList.map((entry) => this.assertReadableAndPrepareViewParams(this.extractRunViewParams(entry)));
    const results = await this.runViewRunner.RunViews(prepared.map((item) => item.filteredParams));
    return results.map((res, idx) =>
      this.serializeRunViewResult(this.scrubRowsHostSide(res, prepared[idx].entityInfo, prepared[idx].denied)),
    );
  }

  private async handleRunQuery(params: JsonObject): Promise<JsonValue> {
    const queryParams = this.extractRunQueryParams(params['Params']);
    this.policy.AssertQueryAccess(queryParams.QueryName, queryParams.CategoryPath, {
      queryId: queryParams.QueryID,
      requireExecute: true,
    });
    const resolvedQuery = this.findHostQuery({
      queryId: queryParams.QueryID,
      queryName: queryParams.QueryName,
      categoryPath: queryParams.CategoryPath,
    });
    if (resolvedQuery) {
      this.policy.AssertQueryAccess(resolvedQuery.Name, resolvedQuery.CategoryPath, {
        queryId: resolvedQuery.ID,
        requireExecute: true,
      });
      const currentUser = this.provider?.CurrentUser;
      if (
        currentUser &&
        typeof resolvedQuery.UserHasRunPermissions === 'function' &&
        !resolvedQuery.UserHasRunPermissions(currentUser)
      ) {
        return toJsonObject({
          QueryID: resolvedQuery.ID,
          QueryName: resolvedQuery.Name,
          Success: false,
          Results: [],
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0,
          ErrorMessage: 'Requested Saved Query is not accessible to the current user.',
        });
      }
    }
    const result = await this.runQueryRunner.RunQuery(
      resolvedQuery
        ? {
            ...queryParams,
            QueryID: resolvedQuery.ID,
            QueryName: resolvedQuery.Name,
            CategoryPath: queryParams.CategoryPath ?? resolvedQuery.CategoryPath,
          }
        : queryParams,
    );
    const normalized = NormalizeBridgeRunQueryResult(result);
    return toJsonObject({
      QueryID: normalized.QueryID,
      QueryName: normalized.QueryName,
      Success: normalized.Success,
      Results: normalized.Results as JsonArray,
      RowCount: normalized.RowCount,
      TotalRowCount: normalized.TotalRowCount,
      ExecutionTime: normalized.ExecutionTime,
      ErrorMessage: normalized.ErrorMessage,
    });
  }

  private async handleExecuteOperation(params: JsonObject): Promise<JsonValue> {
    const operationKey = typeof params['OperationKey'] === 'string' ? params['OperationKey'] : '';
    this.policy.AssertOperationAccess(operationKey);
    const input = IsJsonObject(params['Input']) ? params['Input'] : {};
    const outcome = await this.operationExecutor(operationKey, input);
    return toJsonObject({
      Success: outcome.Success,
      ResultCode: outcome.ResultCode,
      ErrorMessage: outcome.ErrorMessage,
      Output: outcome.Output,
      Handle: outcome.Handle,
      ExecutionTimeMs: outcome.ExecutionTimeMs,
    });
  }

  private handleGetEntityMetadata(): JsonValue {
    return SerializeBridgeEntityMetadataToJsonArray(this.SerializePermittedEntityMetadata());
  }

  private resolveViewInEngine(selector: { viewId?: string; viewName?: string; entityName?: string }) {
    const allViews = UserViewEngine.Instance.AllViews;
    if (selector.viewId) {
      return allViews.find((v) => UUIDsEqual(v.ID, selector.viewId)) ?? null;
    }
    if (!selector.viewName) {
      return null;
    }
    const targetName = selector.viewName.trim().toLowerCase();
    const targetEntity = selector.entityName ? this.provider?.EntityByName(selector.entityName) : undefined;
    for (const view of allViews) {
      if (view.Name.trim().toLowerCase() !== targetName) {
        continue;
      }
      if (targetEntity && !UUIDsEqual(view.EntityID, targetEntity.ID)) {
        continue;
      }
      if (selector.entityName && !targetEntity && view.Entity?.trim().toLowerCase() !== selector.entityName.trim().toLowerCase()) {
        continue;
      }
      return view;
    }
    return null;
  }

  private resolveEntityForView(entityId?: string, entityName?: string): EntityInfo | undefined {
    if (entityId && this.provider) {
      const byId = this.provider.Entities.find((e) => UUIDsEqual(e.ID, entityId));
      if (byId) {
        return byId;
      }
    }
    return entityName ? this.provider?.EntityByName(entityName) : undefined;
  }

  private async handleGetView(params: JsonObject): Promise<JsonValue> {
    const viewId = typeof params['ViewID'] === 'string' ? params['ViewID'] : undefined;
    const viewName = typeof params['ViewName'] === 'string' ? params['ViewName'] : undefined;
    const entityName = typeof params['EntityName'] === 'string' ? params['EntityName'] : undefined;
    this.policy.AssertViewAccess({ viewId, viewName, entityName });

    const currentUser = this.provider?.CurrentUser;
    await UserViewEngine.Instance.Config(false, currentUser);
    const view = this.resolveViewInEngine({ viewId, viewName, entityName });
    if (!view || !view.UserCanView) {
      return null;
    }

    const resolvedEntityName = view.Entity || entityName;
    this.policy.AssertViewAccess({ viewId: view.ID, viewName: view.Name, entityName: resolvedEntityName });

    const entityInfo = this.resolveEntityForView(view.EntityID, resolvedEntityName);
    if (entityInfo && currentUser && !entityInfo.GetUserPermisions(currentUser).CanRead) {
      throw new FieldSecurityError('*', entityInfo.Name, `Current user does not have Read permission on entity "${entityInfo.Name}".`);
    }
    const denied = entityInfo && currentUser ? entityInfo.GetEffectiveDeniedReadFields(currentUser) : undefined;
    const serialized = SerializeUserViewEntity(view, denied);
    return serializeUserViewInfoToJson(serialized);
  }

  private async handleListViewsForEntity(params: JsonObject): Promise<JsonValue> {
    const entityName = typeof params['EntityName'] === 'string' ? params['EntityName'] : '';
    this.policy.AssertViewListForEntity(entityName);

    const currentUser = this.provider?.CurrentUser;
    await UserViewEngine.Instance.Config(false, currentUser);
    const entityInfo = this.provider?.EntityByName(entityName);
    if (!entityInfo) {
      return [];
    }
    if (currentUser && !entityInfo.GetUserPermisions(currentUser).CanRead) {
      throw new FieldSecurityError('*', entityInfo.Name, `Current user does not have Read permission on entity "${entityInfo.Name}".`);
    }

    const denied = currentUser ? entityInfo.GetEffectiveDeniedReadFields(currentUser) : undefined;
    const accessible = UserViewEngine.Instance.GetAccessibleViewsForEntity(entityInfo.ID);
    const permitted = accessible.filter(
      (v) =>
        v.UserCanView &&
        this.policy.CheckViewAccess({
          viewId: v.ID,
          viewName: v.Name,
          entityName: entityInfo.Name,
        }).Allowed,
    );

    return permitted.map((v) =>
      serializeUserViewInfoToJson(SerializeUserViewEntity(v, denied)),
    );
  }

  private async handleSearchViews(params: JsonObject): Promise<JsonValue> {
    const searchText = typeof params['searchText'] === 'string' ? params['searchText'].trim().toLowerCase() : '';
    const entityName = typeof params['entityName'] === 'string' ? params['entityName'] : undefined;
    const categoryId = typeof params['categoryId'] === 'string' ? params['categoryId'] : undefined;
    const viewTypeId = typeof params['viewTypeId'] === 'string' ? params['viewTypeId'] : undefined;
    const scope = params['scope'] === 'mine' || params['scope'] === 'shared' ? params['scope'] : 'all';
    const maxResults = typeof params['maxResults'] === 'number' && params['maxResults'] > 0 ? params['maxResults'] : undefined;

    this.policy.AssertViewSearchAccess(entityName);

    const currentUser = this.provider?.CurrentUser;
    await UserViewEngine.Instance.Config(false, currentUser);
    const targetEntity = entityName ? this.provider?.EntityByName(entityName) : undefined;

    const results: JsonValue[] = [];
    for (const view of UserViewEngine.Instance.AllViews) {
      if (!view.UserCanView) continue;
      if (scope === 'mine' && currentUser && !UUIDsEqual(view.UserID, currentUser.ID)) continue;
      if (scope === 'shared' && !view.IsShared) continue;
      if (categoryId && !UUIDsEqual(view.CategoryID, categoryId)) continue;
      if (viewTypeId && !UUIDsEqual(view.ViewTypeID, viewTypeId)) continue;
      if (targetEntity && !UUIDsEqual(view.EntityID, targetEntity.ID)) continue;

      const resolvedEntityName = view.Entity || entityName;
      if (!this.policy.CheckViewAccess({ viewId: view.ID, viewName: view.Name, entityName: resolvedEntityName }).Allowed) {
        continue;
      }

      if (searchText.length > 0) {
        const hay = `${view.Name} ${view.Description ?? ''} ${view.Entity ?? ''}`.toLowerCase();
        if (!hay.includes(searchText)) continue;
      }

      const entityInfo = this.resolveEntityForView(view.EntityID, resolvedEntityName);
      if (entityInfo && currentUser && !entityInfo.GetUserPermisions(currentUser).CanRead) {
        continue;
      }
      const denied = entityInfo && currentUser ? entityInfo.GetEffectiveDeniedReadFields(currentUser) : undefined;
      results.push(serializeUserViewInfoToJson(SerializeUserViewEntity(view, denied)));
      if (maxResults !== undefined && results.length >= maxResults) {
        break;
      }
    }

    return results;
  }

  private getQueryMetadataSource(): QueryingMetadataSource {
    const prov = this.provider;
    return {
      CurrentUser: prov?.CurrentUser as UserInfo,
      Queries: prov?.Queries ? [...prov.Queries] : [],
      Entities: prov?.Entities ? [...prov.Entities] : [],
      EntityByName: (name: string) => prov?.EntityByName(name),
      EntityByID: (id: string) =>
        prov?.EntityByID
          ? prov.EntityByID(id)
          : prov?.Entities.find((e) => UUIDsEqual(e.ID, id)),
    };
  }

  private findHostQuery(selector: { queryId?: string; queryName?: string; categoryPath?: string }): QueryInfo | null {
    const queries = this.provider?.Queries ?? [];
    if (selector.queryId) {
      return queries.find((q) => UUIDsEqual(q.ID, selector.queryId)) ?? null;
    }
    if (!selector.queryName) {
      return null;
    }
    const targetName = selector.queryName.trim().toLowerCase();
    const targetCategory = selector.categoryPath?.trim().toLowerCase();
    for (const q of queries) {
      if (q.Name.trim().toLowerCase() !== targetName) continue;
      if (targetCategory && (q.CategoryPath ?? '').trim().toLowerCase() !== targetCategory) continue;
      return q;
    }
    return null;
  }

  private serializeHostQueryForUser(query: QueryInfo): { serialized: SimpleQueryInfo; denied: Set<string> } {
    const mdSource = this.getQueryMetadataSource();
    const schema = BuildQueryDatasetSchema(query, mdSource);
    const denied = new Set((schema.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase()));
    const currentUser = this.provider?.CurrentUser;
    const canRun = !currentUser || typeof query.UserHasRunPermissions !== 'function' || query.UserHasRunPermissions(currentUser);
    return {
      serialized: SerializeQueryInfo(query, { UserCanRun: canRun, DeniedFields: denied }),
      denied,
    };
  }

  private async handleGetQuery(params: JsonObject): Promise<JsonValue> {
    const queryId = typeof params['queryId'] === 'string' ? params['queryId'] : undefined;
    const queryName = typeof params['queryName'] === 'string' ? params['queryName'] : undefined;
    const categoryPath = typeof params['categoryPath'] === 'string' ? params['categoryPath'] : undefined;
    this.policy.AssertQueryAccess(queryName, categoryPath, { queryId });

    const query = this.findHostQuery({ queryId, queryName, categoryPath });
    if (!query) {
      return null;
    }
    const currentUser = this.provider?.CurrentUser;
    if (currentUser && typeof query.UserHasRunPermissions === 'function' && !query.UserHasRunPermissions(currentUser)) {
      return null;
    }
    this.policy.AssertQueryAccess(query.Name, query.CategoryPath, { queryId: query.ID });
    return toJsonObject(this.serializeHostQueryForUser(query).serialized as unknown as Record<string, RuntimeValue | Date>);
  }

  private async handleListQueries(params: JsonObject): Promise<JsonValue> {
    this.policy.AssertQueryListAccess();
    const categoryId = typeof params['categoryId'] === 'string' ? params['categoryId'] : undefined;
    const viewTypeId = typeof params['viewTypeId'] === 'string' ? params['viewTypeId'] : undefined;
    const status = typeof params['status'] === 'string' ? params['status'] : 'Approved';
    const maxResults = typeof params['maxResults'] === 'number' && params['maxResults'] > 0 ? params['maxResults'] : undefined;
    const currentUser = this.provider?.CurrentUser;

    const out: JsonValue[] = [];
    for (const query of this.provider?.Queries ?? []) {
      if ((query.Status ?? '').trim().toLowerCase() !== status.trim().toLowerCase()) continue;
      if (categoryId && !UUIDsEqual(query.CategoryID, categoryId)) continue;
      const qViewTypeId = Reflect.get(query, 'ViewTypeID');
      if (viewTypeId && !UUIDsEqual(typeof qViewTypeId === 'string' ? qViewTypeId : null, viewTypeId)) continue;
      if (currentUser && typeof query.UserHasRunPermissions === 'function' && !query.UserHasRunPermissions(currentUser)) continue;
      if (!this.policy.CheckQueryAccess(query.Name, query.CategoryPath, { queryId: query.ID }).Allowed) continue;

      out.push(toJsonObject(this.serializeHostQueryForUser(query).serialized as unknown as Record<string, RuntimeValue | Date>));
      if (maxResults !== undefined && out.length >= maxResults) break;
    }
    return out;
  }

  private async handleSearchQueries(params: JsonObject): Promise<JsonValue> {
    this.policy.AssertQueryListAccess();
    const searchText = typeof params['searchText'] === 'string' ? params['searchText'].trim().toLowerCase() : '';
    const categoryId = typeof params['categoryId'] === 'string' ? params['categoryId'] : undefined;
    const viewTypeId = typeof params['viewTypeId'] === 'string' ? params['viewTypeId'] : undefined;
    const status = typeof params['status'] === 'string' ? params['status'] : 'Approved';
    const maxResults = typeof params['maxResults'] === 'number' && params['maxResults'] > 0 ? params['maxResults'] : undefined;
    const currentUser = this.provider?.CurrentUser;

    const out: JsonValue[] = [];
    for (const query of this.provider?.Queries ?? []) {
      if ((query.Status ?? '').trim().toLowerCase() !== status.trim().toLowerCase()) continue;
      if (categoryId && !UUIDsEqual(query.CategoryID, categoryId)) continue;
      const qViewTypeId = Reflect.get(query, 'ViewTypeID');
      if (viewTypeId && !UUIDsEqual(typeof qViewTypeId === 'string' ? qViewTypeId : null, viewTypeId)) continue;
      if (currentUser && typeof query.UserHasRunPermissions === 'function' && !query.UserHasRunPermissions(currentUser)) continue;
      if (!this.policy.CheckQueryAccess(query.Name, query.CategoryPath, { queryId: query.ID }).Allowed) continue;
      if (searchText.length > 0) {
        const userQuestion = Reflect.get(query, 'UserQuestion');
        const hay = `${query.Name} ${query.Description ?? ''} ${typeof userQuestion === 'string' ? userQuestion : ''} ${query.CategoryPath ?? ''}`.toLowerCase();
        if (!hay.includes(searchText)) continue;
      }

      out.push(toJsonObject(this.serializeHostQueryForUser(query).serialized as unknown as Record<string, RuntimeValue | Date>));
      if (maxResults !== undefined && out.length >= maxResults) break;
    }
    return out;
  }

  private async handleExecuteQuery(params: JsonObject): Promise<JsonValue> {
    const queryId = typeof params['queryId'] === 'string' ? params['queryId'] : undefined;
    const queryName = typeof params['queryName'] === 'string' ? params['queryName'] : undefined;
    const categoryPath = typeof params['categoryPath'] === 'string' ? params['categoryPath'] : undefined;
    this.policy.AssertQueryAccess(queryName, categoryPath, { queryId, requireExecute: true });

    const query = this.findHostQuery({ queryId, queryName, categoryPath });
    const currentUser = this.provider?.CurrentUser;
    if (!query || (currentUser && typeof query.UserHasRunPermissions === 'function' && !query.UserHasRunPermissions(currentUser))) {
      return toJsonObject({
        Query: null,
        RunQueryResult: toJsonObject(
          buildEmptyRunQueryFailure(
            { QueryID: queryId, QueryName: queryName, CategoryPath: categoryPath },
            'Requested Saved Query was not found or is not accessible to the current user.',
          ) as unknown as Record<string, RuntimeValue | Date>,
        ),
        Schema: null,
        DisplayConfiguration: null,
        TotalRowCount: 0,
      });
    }

    this.policy.AssertQueryAccess(query.Name, query.CategoryPath, { queryId: query.ID, requireExecute: true });

    const rawResult = await this.runQueryRunner.RunQuery({
      QueryID: query.ID,
      QueryName: query.Name,
      CategoryPath: categoryPath ?? query.CategoryPath,
      Parameters: IsJsonObject(params['parameters']) ? params['parameters'] : undefined,
      MaxRows: typeof params['maxRows'] === 'number' ? params['maxRows'] : undefined,
      StartRow: typeof params['startRow'] === 'number' ? params['startRow'] : undefined,
      OrderBy: parseRunQueryOrderBy(params['orderBy']),
      CacheLocal: typeof params['cacheLocal'] === 'boolean' ? params['cacheLocal'] : undefined,
    });

    const normalized = NormalizeBridgeRunQueryResult(rawResult);
    const mdSource = this.getQueryMetadataSource();
    const schema = BuildQueryDatasetSchema(
      query,
      mdSource,
      rawResult.Fields,
      normalized.Results as Record<string, unknown>[],
    );
    const denied = new Set((schema.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase()));
    const scrubbedRows = NormalizeQueryWireRows(
      (normalized.Results ?? []).map((row) => OmitDeniedFieldKeys(row as Record<string, unknown>, denied)),
    );
    const serializedQuery = SerializeQueryInfo(query, { UserCanRun: true, DeniedFields: denied });
    const displayConfig = ScrubDeniedFieldsFromDisplayConfig(serializedQuery.DisplayState, denied);

    return toJsonObject({
      Query: serializedQuery as unknown as Record<string, RuntimeValue | Date>,
      RunQueryResult: {
        QueryID: normalized.QueryID,
        QueryName: normalized.QueryName,
        Success: normalized.Success,
        Results: scrubbedRows as unknown as JsonArray,
        RowCount: normalized.RowCount,
        TotalRowCount: normalized.TotalRowCount,
        ExecutionTime: normalized.ExecutionTime,
        ErrorMessage: normalized.ErrorMessage,
      } as unknown as Record<string, RuntimeValue | Date>,
      Schema: SerializeDatasetSchemaSummary(schema) as unknown as Record<string, RuntimeValue | Date>,
      DisplayConfiguration: displayConfig as unknown as Record<string, RuntimeValue | Date>,
      TotalRowCount: normalized.TotalRowCount ?? scrubbedRows.length,
    });
  }

  private async handleExecuteView(params: JsonObject): Promise<JsonValue> {
    const viewId = typeof params['viewId'] === 'string' ? params['viewId'] : undefined;
    const viewName = typeof params['viewName'] === 'string' ? params['viewName'] : undefined;
    const requestedEntityName = typeof params['entityName'] === 'string' ? params['entityName'] : undefined;
    const hasSelector = Boolean(viewId || viewName);

    this.policy.AssertViewAccess({
      viewId,
      viewName,
      entityName: requestedEntityName,
      requireExecute: true,
    });

    const currentUser = this.provider?.CurrentUser;
    let resolvedView: ReturnType<BridgeHostDispatcher['resolveViewInEngine']> = null;
    let entityInfo: EntityInfo | undefined;

    if (hasSelector) {
      await UserViewEngine.Instance.Config(false, currentUser);
      resolvedView = this.resolveViewInEngine({ viewId, viewName, entityName: requestedEntityName });
      if (!resolvedView || !resolvedView.UserCanView) {
        return toJsonObject({
          View: null,
          RunViewResult: this.serializeRunViewResult(
            buildEmptyRunViewFailure('Requested User View was not found or is not accessible to the current user.'),
          ),
          TotalRowCount: 0,
        });
      }
      const viewEntityName = resolvedView.Entity || requestedEntityName;
      this.policy.AssertViewAccess({
        viewId: resolvedView.ID,
        viewName: resolvedView.Name,
        entityName: viewEntityName,
        requireExecute: true,
      });
      if (viewEntityName) {
        this.policy.AssertEntityAccess(viewEntityName, 'read');
      }
      entityInfo = this.resolveEntityForView(resolvedView.EntityID, viewEntityName);
    } else {
      if (requestedEntityName) {
        this.policy.AssertEntityAccess(requestedEntityName, 'read');
        entityInfo = this.provider?.EntityByName(requestedEntityName);
      }
    }

    if (entityInfo && currentUser && !entityInfo.GetUserPermisions(currentUser).CanRead) {
      throw new FieldSecurityError('*', entityInfo.Name, `Current user does not have Read permission on entity "${entityInfo.Name}".`);
    }

    const denied = entityInfo && currentUser ? entityInfo.GetEffectiveDeniedReadFields(currentUser) : new Set<string>();
    const requestedFields = Array.isArray(params['fields'])
      ? params['fields']
          .filter((f): f is string => typeof f === 'string')
          .filter((f) => !denied.has(f.trim().toLowerCase()))
      : undefined;

    const draftFilter = IsJsonObject(params['draftFilter'])
      ? (parseBridgeCompositeFilter(params['draftFilter']) as CompositeFilterDescriptor)
      : null;
    const replaceViewWhereClause = params['replaceViewWhereClause'] === true;
    const extraFilter = deserializePlatformSqlOrString(params['extraFilter']);
    const orderBy = deserializePlatformSqlOrString(params['orderBy']);
    const userSearchString = typeof params['userSearchString'] === 'string' ? params['userSearchString'] : null;
    const maxRows = typeof params['maxRows'] === 'number' ? params['maxRows'] : undefined;
    const startRow = typeof params['startRow'] === 'number' ? params['startRow'] : undefined;
    const alternateBaseView = typeof params['alternateBaseView'] === 'string' ? params['alternateBaseView'] : null;

    let runViewParams: RunViewParams;
    if (entityInfo) {
      const plan = ViewerQueryPlanner.Plan({
        EntityInfo: entityInfo,
        User: currentUser ?? undefined,
        ViewEntity: resolvedView,
        AlternateBaseView: alternateBaseView,
        HostColumnFields: requestedFields ?? null,
        DraftFilter: draftFilter,
        ExtraFilter: extraFilter ?? null,
        ReplaceViewWhereClause: replaceViewWhereClause,
        OrderBy: orderBy ?? null,
        UserSearchString: userSearchString,
        MaxRows: maxRows,
        StartRow: startRow,
        DeniedReadFields: denied,
      });
      runViewParams = {
        ...plan.DataParams,
        ResultType: 'simple',
        CacheLocal: typeof params['cacheLocal'] === 'boolean' ? params['cacheLocal'] : plan.DataParams.CacheLocal,
        IgnoreMaxRows: typeof params['ignoreMaxRows'] === 'boolean' ? params['ignoreMaxRows'] : plan.DataParams.IgnoreMaxRows,
      };
    } else {
      runViewParams = {
        EntityName: resolvedView?.Entity ?? requestedEntityName,
        ViewID: resolvedView?.ID ?? viewId,
        ViewName: resolvedView?.Name ?? viewName,
        ExtraFilter: extraFilter,
        OrderBy: orderBy,
        Fields: requestedFields,
        UserSearchString: userSearchString ?? undefined,
        MaxRows: maxRows,
        StartRow: startRow,
        ResultType: 'simple',
        AlternateBaseView: alternateBaseView ?? undefined,
      };
    }

    const rawResult = await this.runViewRunner.RunView(runViewParams);
    const scrubbedResult = this.scrubRowsHostSide(rawResult, entityInfo, denied);
    const serializedView = resolvedView ? SerializeUserViewEntity(resolvedView, denied) : null;

    const effectiveFilterObj = replaceViewWhereClause
      ? draftFilter
      : (draftFilter ?? serializedView?.FilterState ?? null);

    return toJsonObject({
      View: serializedView ? serializeUserViewInfoToJson(serializedView) : null,
      RunViewResult: this.serializeRunViewResult(scrubbedResult),
      TotalRowCount: scrubbedResult.TotalRowCount ?? scrubbedResult.Results.length,
      EffectiveFilter: effectiveFilterObj
        ? toJsonObject({
            logic: effectiveFilterObj.logic,
            filters: effectiveFilterObj.filters as RuntimeValue,
          })
        : null,
    });
  }

  private async handleOpenUserView(params: JsonObject): Promise<JsonValue> {
    const viewId = typeof params['viewId'] === 'string' ? params['viewId'] : undefined;
    const viewName = typeof params['viewName'] === 'string' ? params['viewName'] : undefined;
    const entityName = typeof params['entityName'] === 'string' ? params['entityName'] : undefined;
    const openInNewTab = typeof params['openInNewTab'] === 'boolean' ? params['openInNewTab'] : undefined;

    this.policy.AssertViewAccess({ viewId, viewName, entityName });
    await this.options.OnOpenUserView?.({ viewId, viewName, entityName, openInNewTab });
    return { Success: true };
  }

  private async handleSaveEntity(params: JsonObject): Promise<JsonValue> {
    const entityName = typeof params['EntityName'] === 'string' ? params['EntityName'] : '';
    const isNew = params['IsNew'] === true;
    this.policy.AssertEntityAccess(entityName, isNew ? 'create' : 'update');
    if (!this.provider) {
      return { Success: false, ErrorMessage: 'No MetadataProvider configured.' };
    }
    const fields = IsJsonObject(params['Fields']) ? params['Fields'] : {};
    const entityInfo = this.provider.EntityByName(entityName);
    assertSaveInputWritableForUser(entityInfo, fields, this.provider.CurrentUser);
    const entity = await this.provider.GetEntityObject<BaseEntity>(entityName, this.provider.CurrentUser);
    const resolvedEntityInfo = entityInfo ?? entity.EntityInfo;
    if (!entityInfo && resolvedEntityInfo) {
      assertSaveInputWritableForUser(resolvedEntityInfo, fields, this.provider.CurrentUser);
    }
    if (!isNew && resolvedEntityInfo) {
      const kvps = resolvedEntityInfo.PrimaryKeys.map((pk) => new KeyValuePair(pk.Name, fields[pk.Name] ?? null));
      const key = new CompositeKey(kvps);
      const loaded = await entity.InnerLoad(key);
      if (!loaded) {
        return { Success: false, ErrorMessage: `Record not found for "${entityName}".` };
      }
    }
    entity.SetMany(fields);
    const saved = await entity.Save();
    if (!saved) {
      return { Success: false, ErrorMessage: entity.LatestResult?.CompleteMessage ?? 'Entity save failed.' };
    }
    return {
      Success: true,
      Record: toJsonObject(entity.GetAll() as Record<string, RuntimeValue | Date>),
    };
  }

  private async handleDeleteEntity(params: JsonObject): Promise<JsonValue> {
    const entityName = typeof params['EntityName'] === 'string' ? params['EntityName'] : '';
    this.policy.AssertEntityAccess(entityName, 'delete');
    if (!this.provider) {
      return { Success: false, ErrorMessage: 'No MetadataProvider configured.' };
    }
    const pkFields = IsJsonObject(params['PrimaryKey']) ? params['PrimaryKey'] : {};
    const entity = await this.provider.GetEntityObject<BaseEntity>(entityName, this.provider.CurrentUser);
    const kvps = Object.entries(pkFields).map(([fieldName, value]) => new KeyValuePair(fieldName, value));
    const loaded = await entity.InnerLoad(new CompositeKey(kvps));
    if (!loaded) {
      return { Success: false, ErrorMessage: `Record not found for "${entityName}".` };
    }
    const deleted = await entity.Delete();
    if (!deleted) {
      return { Success: false, ErrorMessage: entity.LatestResult?.CompleteMessage ?? 'Entity delete failed.' };
    }
    return { Success: true };
  }

  private async handleOpenEntityRecord(params: JsonObject): Promise<JsonValue> {
    const entityName = typeof params['EntityName'] === 'string' ? params['EntityName'] : '';
    this.policy.AssertEntityAccess(entityName, 'read');
    const primaryKey = IsJsonObject(params['PrimaryKey']) ? params['PrimaryKey'] : {};
    await this.options.OnOpenEntityRecord?.(entityName, primaryKey);
    return { Success: true };
  }

  private handleCreateSimpleNotification(params: JsonObject): JsonValue {
    const message = typeof params['Message'] === 'string' ? params['Message'] : '';
    const styleRaw = params['Style'];
    const style: 'none' | 'success' | 'error' | 'warning' | 'info' =
      styleRaw === 'success' || styleRaw === 'error' || styleRaw === 'warning' || styleRaw === 'info' ? styleRaw : 'none';
    const hideAfter = typeof params['HideAfter'] === 'number' ? params['HideAfter'] : undefined;
    this.options.OnCreateSimpleNotification?.(message, style, hideAfter);
    return { Success: true };
  }

  private async handleSaveUserSettings(params: JsonObject): Promise<JsonValue> {
    const settings = IsJsonObject(params['Settings']) ? params['Settings'] : {};
    await this.options.OnSaveUserSettings?.(settings);
    return { Success: true };
  }

  private extractRunViewParams(raw: JsonValue | undefined): RunViewParams {
    const obj = IsJsonObject(raw) ? raw : {};
    const out: RunViewParams = {};
    if (typeof obj['EntityName'] === 'string') out.EntityName = obj['EntityName'];
    if (typeof obj['ViewID'] === 'string') out.ViewID = obj['ViewID'];
    if (typeof obj['ViewName'] === 'string') out.ViewName = obj['ViewName'];
    const extraFilter = deserializePlatformSqlOrString(obj['ExtraFilter']);
    if (extraFilter !== undefined) out.ExtraFilter = extraFilter;
    const orderBy = deserializePlatformSqlOrString(obj['OrderBy']);
    if (orderBy !== undefined) out.OrderBy = orderBy;
    if (Array.isArray(obj['Fields'])) {
      out.Fields = obj['Fields'].filter((field): field is string => typeof field === 'string');
    }
    if (typeof obj['UserSearchString'] === 'string') out.UserSearchString = obj['UserSearchString'];
    if (typeof obj['MaxRows'] === 'number') out.MaxRows = obj['MaxRows'];
    if (typeof obj['StartRow'] === 'number') out.StartRow = obj['StartRow'];
    if (obj['ResultType'] === 'simple' || obj['ResultType'] === 'entity_object' || obj['ResultType'] === 'count_only') {
      out.ResultType = obj['ResultType'];
    }
    if (typeof obj['CacheLocal'] === 'boolean') out.CacheLocal = obj['CacheLocal'];
    if (typeof obj['IgnoreMaxRows'] === 'boolean') out.IgnoreMaxRows = obj['IgnoreMaxRows'];
    if (typeof obj['SkipTotalRowCount'] === 'boolean') out.SkipTotalRowCount = obj['SkipTotalRowCount'];
    if (typeof obj['AlternateBaseView'] === 'string') out.AlternateBaseView = obj['AlternateBaseView'];
    return out;
  }

  private extractRunQueryParams(raw: JsonValue | undefined): RunQueryParams {
    const obj = IsJsonObject(raw) ? raw : {};
    const out: RunQueryParams = {};
    if (typeof obj['QueryID'] === 'string') out.QueryID = obj['QueryID'];
    if (typeof obj['QueryName'] === 'string') out.QueryName = obj['QueryName'];
    if (typeof obj['CategoryPath'] === 'string') out.CategoryPath = obj['CategoryPath'];
    if (IsJsonObject(obj['Parameters'])) out.Parameters = obj['Parameters'];
    if (typeof obj['MaxRows'] === 'number') out.MaxRows = obj['MaxRows'];
    if (typeof obj['StartRow'] === 'number') out.StartRow = obj['StartRow'];
    const parsedOrderBy = parseRunQueryOrderBy(obj['OrderBy']);
    if (parsedOrderBy) out.OrderBy = parsedOrderBy;
    if (typeof obj['CacheLocal'] === 'boolean') out.CacheLocal = obj['CacheLocal'];
    return out;
  }

  private serializeRunViewResult(result: RunViewResult<BridgeRunViewRow>): JsonObject {
    const serializedRows = (result.Results ?? []).map((row) => toJsonObject(row as Record<string, RuntimeValue | Date>));
    return toJsonObject({
      Success: result.Success,
      Results: serializedRows,
      RowCount: result.RowCount,
      TotalRowCount: result.TotalRowCount,
      ExecutionTime: result.ExecutionTime,
      ErrorMessage: result.ErrorMessage,
      UserViewRunID: result.UserViewRunID,
    });
  }
}
