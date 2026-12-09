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
  CompositeKey,
  EntityFieldTSType,
  EntityInfo,
  FieldSecurityError,
  IMetadataProvider,
  IRunQueryProvider,
  KeyValuePair,
  Metadata,
  PlatformSQL,
  RunQuery,
  RunQueryParams,
  RunQueryResult,
  RunView,
  RunViewParams,
  RunViewResult,
  TypeScriptTypeFromSQLType,
  UserInfo,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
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
  RuntimeValue,
  SimpleMetadata,
  SimpleRunQuery,
  SimpleRunView,
} from '@memberjunction/interactive-component-types';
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

/**
 * Serialized field metadata descriptor passed across the sandbox boundary so the
 * frame-side provider knows which columns represent date/datetime values (P11).
 */
export interface BridgeEntityFieldMetadata {
  Name: string;
  CodeName?: string;
  Type?: string;
  TSType?: string;
}

/**
 * Serialized entity metadata descriptor passed to {@link BridgeDataProvider}.
 */
export interface BridgeEntityMetadata {
  Name: string;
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
export type SandboxHostMetadataProvider = Pick<IMetadataProvider, 'Entities' | 'CurrentUser' | 'EntityByName' | 'GetEntityObject'>;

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
 * Projects `EntityInfo` instances into minimal JSON-safe {@link BridgeEntityMetadata}
 * descriptors for sandbox initialization.
 */
export function SerializeEntityMetadata(entities: readonly EntityInfo[]): BridgeEntityMetadata[] {
  return entities.map((entity) => ({
    Name: entity.Name,
    Fields: entity.Fields.map((field) => ({
      Name: field.Name,
      CodeName: field.CodeName && field.CodeName !== field.Name ? field.CodeName : undefined,
      Type: field.Type,
      TSType: field.TSType,
    })),
  }));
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

  /** Updates cached entity metadata used for P11 `RunView` date deserialization. */
  public SetEntityMetadata(entities: readonly BridgeEntityMetadata[]): void {
    this.entities = [...entities];
  }

  /** Returns the currently loaded {@link BridgeEntityMetadata} snapshot. */
  public GetEntityMetadata(): readonly BridgeEntityMetadata[] {
    return this.entities;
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
      const check = this.accessPolicy.CheckQueryAccess(params.QueryName, params.CategoryPath);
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
   * Builds the sandboxed {@link SandboxComponentUtilities} object passed to interactive components.
   */
  public CreateUtilities(): SandboxComponentUtilities {
    const rv: SimpleRunView = {
      RunView: (params: RunViewParams) => this.RunView(params),
      RunViews: (params: RunViewParams[]) => this.RunViews(params),
    };
    const rq: SimpleRunQuery = {
      RunQuery: (params: RunQueryParams) => this.RunQuery(params),
    };
    const md: SimpleMetadata = {
      Entities: [],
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

    return { md, rv, rq, ops };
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

/**
 * Creates the default host-side executor dispatching `utilities.ops.Execute` through
 * `BaseRemotableOperation` via `MJGlobal.Instance.ClassFactory`.
 */
export function CreateDefaultOperationExecutor(provider: IMetadataProvider | SandboxHostMetadataProvider): SandboxHostOperationExecutor {
  return async (operationKey: string, input: JsonObject): Promise<SandboxOperationExecuteResult> => {
    const start = Date.now();
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, operationKey);
    if (!registration) {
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
   * Serializes entity metadata strictly for entities declared in {@link ComponentAccessPolicy}.
   */
  public SerializePermittedEntityMetadata(): BridgeEntityMetadata[] {
    const allowedNames = new Set(this.policy.GetAllowedEntityNames().map((name) => name.trim().toLowerCase()));
    const permittedEntities = (this.provider?.Entities ?? []).filter((entity) => allowedNames.has(entity.Name.trim().toLowerCase()));
    return SerializeEntityMetadata(permittedEntities);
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
      default:
        throw new Error(`Unsupported sandbox RPC method "${method}".`);
    }
  }

  private async handleRunView(params: JsonObject): Promise<JsonValue> {
    const viewParams = this.extractRunViewParams(params['Params']);
    this.policy.AssertEntityAccess(viewParams.EntityName, 'read');
    const result = await this.runViewRunner.RunView(viewParams);
    return this.serializeRunViewResult(result);
  }

  private async handleRunViews(params: JsonObject): Promise<JsonValue> {
    const rawList = params['ParamsList'];
    if (!Array.isArray(rawList)) {
      throw new Error('RunViews requires ParamsList array.');
    }
    const parsedList = rawList.map((entry) => this.extractRunViewParams(entry));
    for (const viewParams of parsedList) {
      this.policy.AssertEntityAccess(viewParams.EntityName, 'read');
    }
    const results = await this.runViewRunner.RunViews(parsedList);
    return results.map((res) => this.serializeRunViewResult(res));
  }

  private async handleRunQuery(params: JsonObject): Promise<JsonValue> {
    const queryParams = this.extractRunQueryParams(params['Params']);
    this.policy.AssertQueryAccess(queryParams.QueryName, queryParams.CategoryPath);
    const result = await this.runQueryRunner.RunQuery(queryParams);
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
    return this.SerializePermittedEntityMetadata().map((entity) =>
      toJsonObject({
        Name: entity.Name,
        Fields: entity.Fields.map((field) =>
          toJsonObject({
            Name: field.Name,
            CodeName: field.CodeName,
            Type: field.Type,
            TSType: field.TSType,
          }),
        ),
      }),
    );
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
