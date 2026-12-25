import {
  BaseEntity,
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionType,
  IMetadataProvider,
  Metadata,
  type RemoteOpInvokeOptions,
  type RemoteOpProgress,
  type RemoteOpResult,
  TransactionGroupBase,
  UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import {
  ENTITY_BULK_UPDATE_FIELD_KEY,
  type BulkUpdateEntityFieldInput,
  type BulkUpdateEntityFieldOutput,
} from './bulk-update.operation.js';

/**
 * Maximum number of records submitted inside a single `TransactionGroup` bulk edit batch.
 * Keeps individual API payloads and SQL row locks bounded while chunking larger selections.
 */
export const MAX_BULK_EDIT_RECORDS = 100; // ResourceGuard: bounds per-TransactionGroup batch payload and SQL row locks

/** Provider interface capable of creating `BaseEntity` instances, `TransactionGroup` batches, and Remote Operations. */
export type GridMutationProvider = Pick<IMetadataProvider, 'GetEntityObject' | 'CurrentUser'> & {
  CreateTransactionGroup?: () => Promise<TransactionGroupBase>;
  RouteOperation?: <TInput = unknown, TOutput = unknown>(
    operationKey: string,
    input: TInput,
    options?: RemoteOpInvokeOptions
  ) => Promise<RemoteOpResult<TOutput>>;
};

/** Standardized reason explaining why a grid field cannot be edited inline or in bulk. */
export type FieldReadonlyReason =
  | 'entity-disallows-update'
  | 'user-lacks-update-permission'
  | 'unknown-field'
  | 'primary-key'
  | 'encrypted-field'
  | 'auto-increment'
  | 'virtual-field'
  | 'field-disallows-update'
  | 'field-readonly'
  | 'fls-read-denied'
  | 'fls-update-denied';

/**
 * Precomputed per-`(EntityInfo, UserInfo)` field edit eligibility cache.
 * Calls `GetEffectiveDeniedReadFields(user)` and `GetDeniedUpdateFields(user)` once per session
 * rather than re-evaluating FLS inside every cell render.
 */
export interface EntityFieldEditEligibilityCache {
  readonly entityId: string; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly entityName: string; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly userId: string; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly canUpdateEntity: boolean; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly entityAllowsUpdateAPI: boolean; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly hasUpdateRLS: boolean; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly deniedReadFields: ReadonlySet<string>; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly deniedUpdateFields: ReadonlySet<string>; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly editableFields: ReadonlySet<string>; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
  readonly readonlyReasons: ReadonlyMap<string, FieldReadonlyReason>; // case-violation-ok-legacy-back-compat: public interface shared with entity-viewer grid session callers
}

/** Input parameters for atomically saving a multi-field patch on a single record. */
export interface SaveInlineRecordPatchParams {
  /** Metadata for the target entity. */
  EntityInfo: EntityInfo;
  /** Unmutated original record snapshot used to hydrate the entity before applying `Patch`. */
  Record: ViewingRecord;
  /** Map of field names to new values to apply atomically in a single `BaseEntity.Save()`. */
  Patch: Readonly<Record<string, unknown>>;
  /** Data provider used to create the entity instance (defaults to `Metadata.Provider`). */
  Provider?: GridMutationProvider | null;
  /** Authenticated user for entity & field-level permission checks (defaults to `Provider.CurrentUser`). */
  ContextUser?: UserInfo | null;
  /** Optional precomputed eligibility cache for `(EntityInfo, ContextUser)`. */
  EligibilityCache?: EntityFieldEditEligibilityCache | null;
  /** When `true`, hydrates via `InnerLoad(CompositeKey)` instead of `LoadFromData(Record)`. */
  UseFreshLoad?: boolean;
}

/** Structured outcome returned by {@link SaveInlineRecordPatch}. */
export interface SaveInlineRecordPatchResult {
  Success: boolean;
  Code: 'SAVED' | 'NO_CHANGE' | 'PERMISSION_DENIED' | 'CONCURRENCY_CONFLICT' | 'SAVE_FAILED';
  UpdatedRecord?: ViewingRecord;
  ErrorMessage?: string;
  FailedFieldName?: string;
  ConcurrencyConflict?: boolean;
  ConflictingFields?: string[];
}

/** Input parameters for saving a single inline grid cell edit. */
export interface InlineCellSaveParams {
  entityInfo: EntityInfo; // case-violation-ok-legacy-back-compat: public input object literal shape
  user: UserInfo; // case-violation-ok-legacy-back-compat: public input object literal shape
  provider?: GridMutationProvider | null; // case-violation-ok-legacy-back-compat: public input object literal shape
  eligibilityCache?: EntityFieldEditEligibilityCache | null; // case-violation-ok-legacy-back-compat: public input object literal shape
  rowSnapshot: ViewingRecord; // case-violation-ok-legacy-back-compat: public input object literal shape
  fieldName: string; // case-violation-ok-legacy-back-compat: public input object literal shape
  newValue: ViewingFieldValue; // case-violation-ok-legacy-back-compat: public input object literal shape
  originalValue: ViewingFieldValue; // case-violation-ok-legacy-back-compat: public input object literal shape
}

/** Structured outcome returned by {@link SaveInlineCellEdit}. */
export interface InlineCellSaveResult {
  success: boolean; // case-violation-ok-legacy-back-compat: public result object literal shape
  code: 'SAVED' | 'NO_CHANGE' | 'PERMISSION_DENIED' | 'CONCURRENCY_CONFLICT' | 'SAVE_FAILED'; // case-violation-ok-legacy-back-compat: public result object literal shape
  fieldName: string; // case-violation-ok-legacy-back-compat: public result object literal shape
  rollbackValue: ViewingFieldValue; // case-violation-ok-legacy-back-compat: public result object literal shape
  updatedRowData?: ViewingRecord; // case-violation-ok-legacy-back-compat: public result object literal shape
  conflictingFields?: string[]; // case-violation-ok-legacy-back-compat: public result object literal shape
  errorMessage?: string; // case-violation-ok-legacy-back-compat: public result object literal shape
}

/** Result from reloading the latest server row after a concurrency conflict. */
export interface ReloadLatestRowResult {
  success: boolean; // case-violation-ok-legacy-back-compat: public result object literal shape
  rowData?: ViewingRecord; // case-violation-ok-legacy-back-compat: public result object literal shape
  errorMessage?: string; // case-violation-ok-legacy-back-compat: public result object literal shape
}

/** Input parameters for bulk-updating a field across multiple selected rows. */
export interface BulkFieldEditParams {
  entityInfo: EntityInfo; // case-violation-ok-legacy-back-compat: public input object literal shape
  user: UserInfo; // case-violation-ok-legacy-back-compat: public input object literal shape
  provider?: GridMutationProvider | null; // case-violation-ok-legacy-back-compat: public input object literal shape
  eligibilityCache?: EntityFieldEditEligibilityCache | null; // case-violation-ok-legacy-back-compat: public input object literal shape
  rows: ReadonlyArray<ViewingRecord>; // case-violation-ok-legacy-back-compat: public input object literal shape
  fieldName: string; // case-violation-ok-legacy-back-compat: public input object literal shape
  newValue: ViewingFieldValue; // case-violation-ok-legacy-back-compat: public input object literal shape
  maxBatchSize?: number; // case-violation-ok-legacy-back-compat: public input object literal shape
  /** When true (default) and the provider supports RouteOperation, delegates to the server Entity.BulkUpdateField Remote Operation with automatic fallback on UNKNOWN_OPERATION. */
  preferRemoteOperation?: boolean; // case-violation-ok-legacy-back-compat: public input object literal shape
  /** Optional RO-3 progress callback when executed remotely. */
  onProgress?: (progress: RemoteOpProgress) => void; // case-violation-ok-legacy-back-compat: public input object literal shape
}

/** Structured outcome returned by {@link ExecuteBulkFieldEdit}. */
export interface BulkFieldEditResult {
  success: boolean; // case-violation-ok-legacy-back-compat: public result object literal shape
  totalAttempted: number; // case-violation-ok-legacy-back-compat: public result object literal shape
  updatedCount: number; // case-violation-ok-legacy-back-compat: public result object literal shape
  batchCount: number; // case-violation-ok-legacy-back-compat: public result object literal shape
  failedBatchIndices: number[]; // case-violation-ok-legacy-back-compat: public result object literal shape
  failedRecordKeys?: string[]; // case-violation-ok-legacy-back-compat: public result object literal shape
  executedRemotely?: boolean; // case-violation-ok-legacy-back-compat: public result object literal shape
  errorMessage?: string; // case-violation-ok-legacy-back-compat: public result object literal shape
}

function normalizeFieldKey(fieldName: string): string {
  return fieldName.trim().toLowerCase();
}

function resolveMutationProvider(explicitProvider?: GridMutationProvider | null): GridMutationProvider {
  return explicitProvider ?? Metadata.Provider;
}

function resolveFieldReason(
  field: EntityFieldInfo,
  entityAllowsUpdateAPI: boolean,
  canUpdateEntity: boolean,
  deniedReadFields: ReadonlySet<string>,
  deniedUpdateFields: ReadonlySet<string>
): FieldReadonlyReason | null {
  if (!entityAllowsUpdateAPI) {
    return 'entity-disallows-update';
  }
  if (!canUpdateEntity) {
    return 'user-lacks-update-permission';
  }
  if (field.IsPrimaryKey) {
    return 'primary-key';
  }
  if (field.Encrypt) {
    return 'encrypted-field';
  }
  if (field.AutoIncrement) {
    return 'auto-increment';
  }
  if (field.IsVirtual) {
    return 'virtual-field';
  }
  if (!field.AllowUpdateAPI) {
    return 'field-disallows-update';
  }
  if (field.ReadOnly) {
    return 'field-readonly';
  }

  const key = normalizeFieldKey(field.Name);
  if (deniedReadFields.has(key)) {
    return 'fls-read-denied';
  }
  if (deniedUpdateFields.has(key)) {
    return 'fls-update-denied';
  }

  return null;
}

/**
 * Builds an `O(1)` lookup cache for inline/bulk field editability for one `(EntityInfo, UserInfo)` pair.
 */
export function BuildEntityFieldEditEligibilityCache(
  entityInfo: EntityInfo,
  user: UserInfo
): EntityFieldEditEligibilityCache {
  const deniedReadFields = entityInfo.GetEffectiveDeniedReadFields(user);
  const deniedUpdateFields = entityInfo.GetDeniedUpdateFields(user);
  const permissions = entityInfo.GetUserPermisions(user);
  const canUpdateEntity = Boolean(permissions?.CanUpdate);
  const entityAllowsUpdateAPI = Boolean(entityInfo.AllowUpdateAPI);
  const hasUpdateRLS =
    !entityInfo.UserExemptFromRowLevelSecurity(user, EntityPermissionType.Update) &&
    entityInfo.GetUserRowLevelSecurityInfo(user, EntityPermissionType.Update).length > 0;

  const editableFields = new Set<string>();
  const readonlyReasons = new Map<string, FieldReadonlyReason>();

  for (const field of entityInfo.Fields) {
    const key = normalizeFieldKey(field.Name);
    const reason = resolveFieldReason(
      field,
      entityAllowsUpdateAPI,
      canUpdateEntity,
      deniedReadFields,
      deniedUpdateFields
    );
    if (reason === null) {
      editableFields.add(key);
    } else {
      readonlyReasons.set(key, reason);
    }
  }

  return {
    entityId: entityInfo.ID,
    entityName: entityInfo.Name,
    userId: user.ID,
    canUpdateEntity,
    entityAllowsUpdateAPI,
    hasUpdateRLS,
    deniedReadFields,
    deniedUpdateFields,
    editableFields,
    readonlyReasons,
  };
}

/**
 * Returns `true` when `cache` matches the supplied `entityInfo` and `user`, avoiding redundant rebuilds.
 */
export function IsEligibilityCacheValidFor(
  cache: EntityFieldEditEligibilityCache | null | undefined,
  entityInfo: EntityInfo,
  user: UserInfo
): cache is EntityFieldEditEligibilityCache {
  if (!cache) {
    return false;
  }
  return UUIDsEqual(cache.entityId, entityInfo.ID) && UUIDsEqual(cache.userId, user.ID);
}

/**
 * Evaluates in `O(1)` whether `fieldName` is editable for the cached `(entity, user)` session.
 */
export function CanInlineEditField(
  cache: EntityFieldEditEligibilityCache,
  fieldName: string
): { editable: boolean; reason: FieldReadonlyReason | null } {
  const key = normalizeFieldKey(fieldName);
  if (cache.editableFields.has(key)) {
    return { editable: true, reason: null };
  }
  return {
    editable: false,
    reason: cache.readonlyReasons.get(key) ?? 'unknown-field',
  };
}

/** Human-readable explanation for a blocked inline/bulk edit reason. */
export function DescribeFieldReadonlyReason(fieldName: string, reason: FieldReadonlyReason): string {
  switch (reason) {
    case 'entity-disallows-update':
      return `Updates are disabled on this entity.`;
    case 'user-lacks-update-permission':
      return `Your role does not have Update permission on this entity.`;
    case 'primary-key':
      return `Primary key field "${fieldName}" cannot be edited.`;
    case 'encrypted-field':
      return `Encrypted field "${fieldName}" cannot be edited inline.`;
    case 'auto-increment':
      return `Auto-increment field "${fieldName}" is read-only.`;
    case 'virtual-field':
      return `Computed or joined field "${fieldName}" is read-only.`;
    case 'field-disallows-update':
    case 'field-readonly':
      return `Field "${fieldName}" is read-only.`;
    case 'fls-read-denied':
    case 'fls-update-denied':
      return `Field-level security prevents modifying "${fieldName}".`;
    default:
      return `Field "${fieldName}" cannot be edited.`;
  }
}

/**
 * Atomically validates and persists a multi-field patch against a single record:
 * 1. Preflights entity update permission and EVERY field in `Patch` before touching the provider/DB.
 * 2. Validates primary key fields upfront so `Save()` can never run on an unkeyed (`IsSaved = false`) entity.
 * 3. Hydrates a single `BaseEntity` from the unmutated `Record` snapshot (or via `InnerLoad` when `UseFreshLoad` is true).
 * 4. Verifies record-level update permission and that every patched field exists on the entity.
 * 5. Applies all fields via `entity.GetFieldByName(f)!.Value` (never `.Set()`) and calls `entity.Save()` ONCE.
 *
 * Wraps the entire async workflow in `try/catch` so rejected provider/load/save promises always return
 * `{ Success: false, Code: 'SAVE_FAILED', ErrorMessage }` instead of throwing unhandled rejections.
 */
export async function SaveInlineRecordPatch(
  params: SaveInlineRecordPatchParams
): Promise<SaveInlineRecordPatchResult> {
  const entityName = params?.EntityInfo?.Name ?? 'entity';
  try {
    const { EntityInfo: entityInfo, Record: recordSnapshot, Patch: patch } = params;
    const patchEntries = Object.entries(patch ?? {});
    if (patchEntries.length === 0) {
      return {
        Success: true,
        Code: 'NO_CHANGE',
      };
    }

    const provider = resolveMutationProvider(params.Provider);
    if (!provider) {
      return {
        Success: false,
        Code: 'SAVE_FAILED',
        ErrorMessage: `No data provider is available to update "${entityInfo.Name}" records.`,
      };
    }

    const user = params.ContextUser ?? provider.CurrentUser;
    if (!user) {
      return {
        Success: false,
        Code: 'PERMISSION_DENIED',
        ErrorMessage: `ContextUser is required to update "${entityInfo.Name}" records.`,
      };
    }

    // Step 1: Preflight EVERY field in Patch atomically BEFORE loading or mutating anything
    const cache = IsEligibilityCacheValidFor(params.EligibilityCache, entityInfo, user)
      ? params.EligibilityCache
      : BuildEntityFieldEditEligibilityCache(entityInfo, user);

    for (const [fieldName] of patchEntries) {
      const check = CanInlineEditField(cache, fieldName);
      if (!check.editable) {
        const reason = check.reason ?? 'unknown-field';
        return {
          Success: false,
          Code: 'PERMISSION_DENIED',
          FailedFieldName: fieldName,
          ErrorMessage: DescribeFieldReadonlyReason(fieldName, reason),
        };
      }
    }

    // Step 2: Reject missing/empty primary key values upfront so Save() can NEVER run as Create
    const pkCheck = validatePrimaryKeyValuesForUpdate(entityInfo, recordSnapshot);
    if (!pkCheck.valid) {
      return {
        Success: false,
        Code: 'SAVE_FAILED',
        ErrorMessage: pkCheck.errorMessage,
      };
    }

    // Step 3: Hydrate a SINGLE BaseEntity from the unmutated original snapshot (or fresh InnerLoad)
    const entity = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, user);
    if (!entity) {
      return {
        Success: false,
        Code: 'SAVE_FAILED',
        ErrorMessage: `Failed to instantiate "${entityInfo.Name}" entity for update.`,
      };
    }

    const hydrated = await hydrateEntityForPatch(entity, entityInfo, recordSnapshot, Boolean(params.UseFreshLoad));
    if (!hydrated.success) {
      return {
        Success: false,
        Code: 'SAVE_FAILED',
        ErrorMessage: hydrated.errorMessage,
      };
    }

    if (!entity.CheckPermissions(EntityPermissionType.Update, false)) {
      return {
        Success: false,
        Code: 'PERMISSION_DENIED',
        ErrorMessage: `Update permission denied for this "${entityInfo.Name}" record.`,
      };
    }

    // Step 4: Resolve ALL target EntityField objects before mutating any field, then assign and Save() ONCE
    const resolvedTargets: Array<{
      fieldName: string;
      field: NonNullable<ReturnType<BaseEntity['GetFieldByName']>>;
      value: unknown;
    }> = [];
    for (const [fieldName, nextValue] of patchEntries) {
      const targetField = entity.GetFieldByName(fieldName);
      if (!targetField) {
        return {
          Success: false,
          Code: 'PERMISSION_DENIED',
          FailedFieldName: fieldName,
          ErrorMessage: `Field "${fieldName}" was not found on "${entityInfo.Name}".`,
        };
      }
      resolvedTargets.push({ fieldName, field: targetField, value: nextValue });
    }

    for (const target of resolvedTargets) {
      target.field.Value = target.value;
    }

    const saved = await entity.Save();
    if (saved) {
      return {
        Success: true,
        Code: 'SAVED',
        UpdatedRecord: entity.GetAll(),
      };
    }

    const conflict = entity.LatestResult?.ConcurrencyConflict;
    if (conflict && Array.isArray(conflict.ConflictingFields)) {
      return {
        Success: false,
        Code: 'CONCURRENCY_CONFLICT',
        ConcurrencyConflict: true,
        ConflictingFields: conflict.ConflictingFields,
        ErrorMessage:
          entity.LatestResult?.CompleteMessage ||
          `Concurrency conflict on: ${conflict.ConflictingFields.join(', ')}.`,
      };
    }

    return {
      Success: false,
      Code: 'SAVE_FAILED',
      ErrorMessage:
        entity.LatestResult?.CompleteMessage ||
        `Failed to save "${entityInfo.Name}" record patch.`,
    };
  } catch (error: unknown) {
    return {
      Success: false,
      Code: 'SAVE_FAILED',
      ErrorMessage: formatCaughtError(error, `Failed to save "${entityName}" record patch.`),
    };
  }
}

function formatCaughtError(error: unknown, fallbackMessage: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === 'string' && error.trim().length > 0) {
    return error.trim();
  }
  return fallbackMessage;
}

function validatePrimaryKeyValuesForUpdate(
  entityInfo: EntityInfo,
  recordSnapshot: ViewingRecord | null | undefined
): { valid: boolean; errorMessage?: string } {
  if (!recordSnapshot || typeof recordSnapshot !== 'object') {
    return {
      valid: false,
      errorMessage: `Cannot update "${entityInfo.Name}" record because record snapshot is missing.`,
    };
  }
  const primaryKeys = entityInfo.PrimaryKeys;
  if (!primaryKeys || primaryKeys.length === 0) {
    return {
      valid: false,
      errorMessage: `Cannot update "${entityInfo.Name}" record because entity metadata defines no primary key fields.`,
    };
  }
  const missingFields: string[] = [];
  for (const pkField of primaryKeys) {
    const rawValue = recordSnapshot[pkField.Name];
    if (
      rawValue === null ||
      rawValue === undefined ||
      (typeof rawValue === 'string' && rawValue.trim().length === 0)
    ) {
      missingFields.push(pkField.Name);
    }
  }
  if (missingFields.length > 0) {
    return {
      valid: false,
      errorMessage: `Cannot update "${entityInfo.Name}" record because primary key field(s) are missing or empty: ${missingFields.join(', ')}.`,
    };
  }
  const compositeKey = CompositeKey.FromEntityRecord(entityInfo, recordSnapshot);
  if (!compositeKey.HasValue) {
    return {
      valid: false,
      errorMessage: `Cannot update "${entityInfo.Name}" record because primary key fields are missing or empty.`,
    };
  }
  return { valid: true };
}

async function hydrateEntityForPatch(
  entity: BaseEntity,
  entityInfo: EntityInfo,
  recordSnapshot: ViewingRecord,
  useFreshLoad: boolean
): Promise<{ success: boolean; errorMessage?: string }> {
  if (useFreshLoad) {
    const compositeKey = CompositeKey.FromEntityRecord(entityInfo, recordSnapshot);
    if (!compositeKey.HasValue) {
      return {
        success: false,
        errorMessage: `Cannot load "${entityInfo.Name}" record because primary key fields are missing.`,
      };
    }
    const loaded = await entity.InnerLoad(compositeKey);
    return loaded
      ? { success: true }
      : {
          success: false,
          errorMessage: entity.LatestResult?.CompleteMessage || `Failed to load "${entityInfo.Name}" record.`,
        };
  }

  const loaded = await entity.LoadFromData({ ...recordSnapshot });
  return loaded
    ? { success: true }
    : {
        success: false,
        errorMessage: entity.LatestResult?.CompleteMessage || `Failed to hydrate "${entityInfo.Name}" record.`,
      };
}

/**
 * Persists a single inline cell edit by delegating to {@link SaveInlineRecordPatch}.
 */
export async function SaveInlineCellEdit(params: InlineCellSaveParams): Promise<InlineCellSaveResult> {
  const { entityInfo, user, rowSnapshot, fieldName, newValue, originalValue } = params;

  if (Object.is(newValue, originalValue)) {
    return {
      success: true,
      code: 'NO_CHANGE',
      fieldName,
      rollbackValue: originalValue,
    };
  }

  const patchResult = await SaveInlineRecordPatch({
    EntityInfo: entityInfo,
    Record: rowSnapshot,
    Patch: { [fieldName]: newValue },
    Provider: params.provider,
    ContextUser: user,
    EligibilityCache: params.eligibilityCache,
  });

  return {
    success: patchResult.Success,
    code: patchResult.Code,
    fieldName,
    rollbackValue: originalValue,
    ...(patchResult.UpdatedRecord ? { updatedRowData: patchResult.UpdatedRecord } : {}),
    ...(patchResult.ConflictingFields ? { conflictingFields: patchResult.ConflictingFields } : {}),
    ...(patchResult.ErrorMessage ? { errorMessage: patchResult.ErrorMessage } : {}),
  };
}

/**
 * Reloads the latest server record snapshot using `CompositeKey.FromEntityRecord`
 * after a concurrency conflict or RLS rejection.
 */
export async function ReloadLatestEntityRow(
  entityInfo: EntityInfo,
  provider: GridMutationProvider | null | undefined,
  rowSnapshot: ViewingRecord,
  user: UserInfo
): Promise<ReloadLatestRowResult> {
  const compositeKey = CompositeKey.FromEntityRecord(entityInfo, rowSnapshot);
  if (!compositeKey.HasValue) {
    return {
      success: false,
      errorMessage: `Cannot reload "${entityInfo.Name}" record because primary key fields are missing.`,
    };
  }

  const activeProvider = resolveMutationProvider(provider);
  const entity = await activeProvider.GetEntityObject<BaseEntity>(entityInfo.Name, user);
  const loaded = await entity.InnerLoad(compositeKey);
  if (!loaded) {
    return {
      success: false,
      errorMessage:
        entity.LatestResult?.CompleteMessage || `Failed to reload latest "${entityInfo.Name}" record.`,
    };
  }

  return {
    success: true,
    rowData: entity.GetAll(),
  };
}

function resolveBatchLimit(requested?: number): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
    return MAX_BULK_EDIT_RECORDS;
  }
  return Math.min(MAX_BULK_EDIT_RECORDS, Math.floor(requested));
}

async function submitBulkEditBatch(
  entityInfo: EntityInfo,
  user: UserInfo,
  provider: GridMutationProvider,
  batchRows: ReadonlyArray<ViewingRecord>,
  fieldName: string,
  newValue: ViewingFieldValue
): Promise<{ success: boolean; errorMessage?: string }> {
  if (typeof provider.CreateTransactionGroup !== 'function') {
    return {
      success: false,
      errorMessage: 'Active data provider does not support TransactionGroup bulk updates.',
    };
  }

  const tg: TransactionGroupBase = await provider.CreateTransactionGroup();
  let enrolledCount = 0;

  for (const row of batchRows) {
    const pkCheck = validatePrimaryKeyValuesForUpdate(entityInfo, row);
    if (!pkCheck.valid) {
      return {
        success: false,
        errorMessage: pkCheck.errorMessage,
      };
    }

    const entity = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, user);
    const hydrated = await hydrateEntityForPatch(entity, entityInfo, row, false);
    if (!hydrated.success) {
      return {
        success: false,
        errorMessage: hydrated.errorMessage || `Failed to hydrate record for bulk edit.`,
      };
    }

    if (!entity.CheckPermissions(EntityPermissionType.Update, false)) {
      return {
        success: false,
        errorMessage: `Update permission denied on one or more selected "${entityInfo.Name}" records.`,
      };
    }

    const field = entity.GetFieldByName(fieldName);
    if (!field) {
      return {
        success: false,
        errorMessage: `Field "${fieldName}" was not found on "${entityInfo.Name}".`,
      };
    }

    field.Value = newValue;
    if (!entity.Dirty) {
      continue;
    }

    entity.TransactionGroup = tg;
    const enrolled = await entity.Save();
    if (!enrolled) {
      return {
        success: false,
        errorMessage:
          entity.LatestResult?.CompleteMessage || `Failed to enqueue "${entityInfo.Name}" record for bulk edit.`,
      };
    }
    enrolledCount++;
  }

  if (enrolledCount === 0) {
    return { success: true };
  }

  const committed = await tg.Submit();
  if (!committed) {
    return {
      success: false,
      errorMessage: `TransactionGroup bulk update failed for "${fieldName}".`,
    };
  }

  return { success: true };
}

function extractBulkRecordKeys(
  entityInfo: EntityInfo,
  rows: ReadonlyArray<ViewingRecord>
): { valid: true; recordKeys: string[] } | { valid: false; errorMessage: string } {
  const seen = new Set<string>();
  const recordKeys: string[] = [];
  for (const row of rows) {
    const pkCheck = validatePrimaryKeyValuesForUpdate(entityInfo, row);
    if (!pkCheck.valid) {
      return { valid: false, errorMessage: pkCheck.errorMessage ?? `Missing primary key for "${entityInfo.Name}".` };
    }
    const ck = CompositeKey.FromEntityRecord(entityInfo, row);
    const serialized = ck.ToConcatenatedString();
    if (!serialized) {
      return {
        valid: false,
        errorMessage: `Cannot bulk-update "${entityInfo.Name}" because primary key values could not be serialized.`,
      };
    }
    const lower = serialized.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      recordKeys.push(serialized);
    }
  }
  return { valid: true, recordKeys };
}

/**
 * Executes a bulk update across `rows` for a single field.
 *
 * When the active provider supports Remote Operations (`RouteOperation`) and
 * `preferRemoteOperation !== false`, invokes the server-side `Entity.BulkUpdateField`
 * Remote Operation (one request with server-side FLS, RLS, `RecordChange` tracking,
 * chunked `TransactionGroup` commits, and RO-3 progress). If the server reports
 * `UNKNOWN_OPERATION` or `NOT_SUPPORTED`, falls back seamlessly to chunked client-side
 * `TransactionGroup` batches of at most `MAX_BULK_EDIT_RECORDS` (100) records.
 */
export async function ExecuteBulkFieldEdit(params: BulkFieldEditParams): Promise<BulkFieldEditResult> {
  const { entityInfo, user, rows, fieldName, newValue } = params;

  if (rows.length === 0) {
    return {
      success: true,
      totalAttempted: 0,
      updatedCount: 0,
      batchCount: 0,
      failedBatchIndices: [],
    };
  }

  const cache = IsEligibilityCacheValidFor(params.eligibilityCache, entityInfo, user)
    ? params.eligibilityCache
    : BuildEntityFieldEditEligibilityCache(entityInfo, user);

  const check = CanInlineEditField(cache, fieldName);
  if (!check.editable) {
    const reason = check.reason ?? 'unknown-field';
    return {
      success: false,
      totalAttempted: rows.length,
      updatedCount: 0,
      batchCount: 0,
      failedBatchIndices: [],
      errorMessage: DescribeFieldReadonlyReason(fieldName, reason),
    };
  }

  const provider = resolveMutationProvider(params.provider);
  const chunkSize = resolveBatchLimit(params.maxBatchSize);

  if (params.preferRemoteOperation !== false && typeof provider.RouteOperation === 'function') {
    const extracted = extractBulkRecordKeys(entityInfo, rows);
    if (!extracted.valid) {
      return {
        success: false,
        totalAttempted: rows.length,
        updatedCount: 0,
        batchCount: 0,
        failedBatchIndices: [],
        executedRemotely: true,
        errorMessage: extracted.errorMessage,
      };
    }

    const remoteInput: BulkUpdateEntityFieldInput = {
      EntityName: entityInfo.Name,
      RecordKeys: extracted.recordKeys,
      FieldName: fieldName,
      NewValue: newValue,
      BatchSize: chunkSize,
    };

    const remoteRes = await provider.RouteOperation<BulkUpdateEntityFieldInput, BulkUpdateEntityFieldOutput>(
      ENTITY_BULK_UPDATE_FIELD_KEY,
      remoteInput,
      {
        user,
        mode: 'attached',
        ...(params.onProgress ? { onProgress: params.onProgress } : {}),
      }
    );

    const canFallback =
      !remoteRes.Success &&
      (remoteRes.ResultCode === 'UNKNOWN_OPERATION' || remoteRes.ResultCode === 'NOT_SUPPORTED');

    if (!canFallback) {
      if (remoteRes.Output) {
        return {
          success: remoteRes.Success && remoteRes.Output.Success,
          totalAttempted: remoteRes.Output.TotalAttempted,
          updatedCount: remoteRes.Output.UpdatedCount,
          batchCount: remoteRes.Output.BatchCount,
          failedBatchIndices: [...remoteRes.Output.FailedBatchIndices],
          ...(remoteRes.Output.FailedRecordKeys?.length
            ? { failedRecordKeys: [...remoteRes.Output.FailedRecordKeys] }
            : {}),
          executedRemotely: true,
          errorMessage: remoteRes.Output.ErrorMessage ?? remoteRes.ErrorMessage,
        };
      }
      return {
        success: false,
        totalAttempted: extracted.recordKeys.length,
        updatedCount: 0,
        batchCount: 0,
        failedBatchIndices: [],
        executedRemotely: true,
        errorMessage: remoteRes.ErrorMessage || `Remote bulk update failed for "${fieldName}".`,
      };
    }
  }

  const failedBatchIndices: number[] = [];
  let updatedCount = 0;
  let batchIndex = 0;
  let firstError: string | undefined;

  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const batch = rows.slice(offset, offset + chunkSize);
    const outcome = await submitBulkEditBatch(entityInfo, user, provider, batch, fieldName, newValue);
    if (outcome.success) {
      updatedCount += batch.length;
    } else {
      failedBatchIndices.push(batchIndex);
      if (!firstError) {
        firstError = outcome.errorMessage;
      }
    }
    batchIndex++;
  }

  return {
    success: failedBatchIndices.length === 0,
    totalAttempted: rows.length,
    updatedCount,
    batchCount: batchIndex,
    failedBatchIndices,
    executedRemotely: false,
    errorMessage: firstError,
  };
}

/**
 * Object-oriented L0 facade over the inline and bulk grid edit session primitives.
 */
export class GridEditSessionCore {
  /** Maximum records per `TransactionGroup` batch. */
  public static readonly MaxBulkEditRecords = MAX_BULK_EDIT_RECORDS; // ResourceGuard: bounds per-TransactionGroup payload

  public static BuildEligibilityCache(
    entityInfo: EntityInfo,
    user: UserInfo
  ): EntityFieldEditEligibilityCache {
    return BuildEntityFieldEditEligibilityCache(entityInfo, user);
  }

  public static IsEligibilityCacheValidFor(
    cache: EntityFieldEditEligibilityCache | null | undefined,
    entityInfo: EntityInfo,
    user: UserInfo
  ): cache is EntityFieldEditEligibilityCache {
    return IsEligibilityCacheValidFor(cache, entityInfo, user);
  }

  public static CanInlineEditField(
    cache: EntityFieldEditEligibilityCache,
    fieldName: string
  ): { editable: boolean; reason: FieldReadonlyReason | null } {
    return CanInlineEditField(cache, fieldName);
  }

  public static DescribeReadonlyReason(fieldName: string, reason: FieldReadonlyReason): string {
    return DescribeFieldReadonlyReason(fieldName, reason);
  }

  public static SaveInlineCellEdit(params: InlineCellSaveParams): Promise<InlineCellSaveResult> {
    return SaveInlineCellEdit(params);
  }

  public static SaveInlineRecordPatch(
    params: SaveInlineRecordPatchParams
  ): Promise<SaveInlineRecordPatchResult> {
    return SaveInlineRecordPatch(params);
  }

  public static ReloadLatestRow(
    entityInfo: EntityInfo,
    provider: GridMutationProvider | null | undefined,
    rowSnapshot: ViewingRecord,
    user: UserInfo
  ): Promise<ReloadLatestRowResult> {
    return ReloadLatestEntityRow(entityInfo, provider, rowSnapshot, user);
  }

  public static ExecuteBulkFieldEdit(params: BulkFieldEditParams): Promise<BulkFieldEditResult> {
    return ExecuteBulkFieldEdit(params);
  }
}
