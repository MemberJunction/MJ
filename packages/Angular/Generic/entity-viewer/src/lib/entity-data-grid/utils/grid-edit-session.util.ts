import {
  BaseEntity,
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionType,
  IMetadataProvider,
  Metadata,
  TransactionGroupBase,
  UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * Maximum number of records submitted inside a single `TransactionGroup` bulk edit batch.
 * Keeps individual API payloads and SQL row locks bounded while chunking larger selections.
 */
export const MAX_BULK_EDIT_RECORDS = 100;

/** Provider interface capable of creating `BaseEntity` instances and `TransactionGroup` batches. */
export type GridMutationProvider = Pick<IMetadataProvider, 'GetEntityObject' | 'CurrentUser'> & {
  CreateTransactionGroup?: () => Promise<TransactionGroupBase>;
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
 * Calls `GetDeniedReadFields(user)` and `GetDeniedUpdateFields(user)` once per session
 * rather than re-evaluating FLS inside every cell render.
 */
export interface EntityFieldEditEligibilityCache {
  readonly entityId: string;
  readonly entityName: string;
  readonly userId: string;
  readonly canUpdateEntity: boolean;
  readonly entityAllowsUpdateAPI: boolean;
  readonly hasUpdateRLS: boolean;
  readonly deniedReadFields: ReadonlySet<string>;
  readonly deniedUpdateFields: ReadonlySet<string>;
  readonly editableFields: ReadonlySet<string>;
  readonly readonlyReasons: ReadonlyMap<string, FieldReadonlyReason>;
}

/** Input parameters for saving a single inline grid cell edit. */
export interface InlineCellSaveParams {
  entityInfo: EntityInfo;
  user: UserInfo;
  provider?: GridMutationProvider | null;
  eligibilityCache?: EntityFieldEditEligibilityCache | null;
  rowSnapshot: Record<string, unknown>;
  fieldName: string;
  newValue: unknown;
  originalValue: unknown;
}

/** Structured outcome returned by {@link SaveInlineCellEdit}. */
export interface InlineCellSaveResult {
  success: boolean;
  code: 'SAVED' | 'NO_CHANGE' | 'PERMISSION_DENIED' | 'CONCURRENCY_CONFLICT' | 'SAVE_FAILED';
  fieldName: string;
  rollbackValue: unknown;
  updatedRowData?: Record<string, unknown>;
  conflictingFields?: string[];
  errorMessage?: string;
}

/** Result from reloading the latest server row after a concurrency conflict. */
export interface ReloadLatestRowResult {
  success: boolean;
  rowData?: Record<string, unknown>;
  errorMessage?: string;
}

/** Input parameters for bulk-updating a field across multiple selected rows. */
export interface BulkFieldEditParams {
  entityInfo: EntityInfo;
  user: UserInfo;
  provider?: GridMutationProvider | null;
  eligibilityCache?: EntityFieldEditEligibilityCache | null;
  rows: ReadonlyArray<Record<string, unknown>>;
  fieldName: string;
  newValue: unknown;
  maxBatchSize?: number;
}

/** Structured outcome returned by {@link ExecuteBulkFieldEdit}. */
export interface BulkFieldEditResult {
  success: boolean;
  totalAttempted: number;
  updatedCount: number;
  batchCount: number;
  failedBatchIndices: number[];
  errorMessage?: string;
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
  const deniedReadFields = entityInfo.GetDeniedReadFields(user);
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
 * Persists a single inline cell edit via `LoadFromData(rowSnapshot)` -> `GetFieldByName(f)!.Value` -> `Save()`.
 *
 * Enforces entity/field FLS + AllowUpdateAPI + PK/Encrypt/ReadOnly/RLS guards and surfaces
 * `LatestResult.ConcurrencyConflict` details for rollback + "Reload Latest" recovery.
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

  const cache = IsEligibilityCacheValidFor(params.eligibilityCache, entityInfo, user)
    ? params.eligibilityCache
    : BuildEntityFieldEditEligibilityCache(entityInfo, user);

  const check = CanInlineEditField(cache, fieldName);
  if (!check.editable) {
    const reason = check.reason ?? 'unknown-field';
    return {
      success: false,
      code: 'PERMISSION_DENIED',
      fieldName,
      rollbackValue: originalValue,
      errorMessage: DescribeFieldReadonlyReason(fieldName, reason),
    };
  }

  const provider = resolveMutationProvider(params.provider);
  const entity = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, user);
  const loaded = await entity.LoadFromData(rowSnapshot);
  if (!loaded) {
    return {
      success: false,
      code: 'SAVE_FAILED',
      fieldName,
      rollbackValue: originalValue,
      errorMessage: entity.LatestResult?.CompleteMessage || `Failed to hydrate "${entityInfo.Name}" record.`,
    };
  }

  if (!entity.CheckPermissions(EntityPermissionType.Update, false)) {
    return {
      success: false,
      code: 'PERMISSION_DENIED',
      fieldName,
      rollbackValue: originalValue,
      errorMessage: `Update permission denied for this "${entityInfo.Name}" record.`,
    };
  }

  const targetField = entity.GetFieldByName(fieldName);
  if (!targetField) {
    return {
      success: false,
      code: 'PERMISSION_DENIED',
      fieldName,
      rollbackValue: originalValue,
      errorMessage: `Field "${fieldName}" was not found on "${entityInfo.Name}".`,
    };
  }

  targetField.Value = newValue;
  const saved = await entity.Save();

  if (saved) {
    return {
      success: true,
      code: 'SAVED',
      fieldName,
      rollbackValue: originalValue,
      updatedRowData: entity.GetAll(),
    };
  }

  const conflict = entity.LatestResult?.ConcurrencyConflict;
  if (conflict && Array.isArray(conflict.ConflictingFields)) {
    return {
      success: false,
      code: 'CONCURRENCY_CONFLICT',
      fieldName,
      rollbackValue: originalValue,
      conflictingFields: conflict.ConflictingFields,
      errorMessage:
        entity.LatestResult?.CompleteMessage ||
        `Concurrency conflict on: ${conflict.ConflictingFields.join(', ')}.`,
    };
  }

  return {
    success: false,
    code: 'SAVE_FAILED',
    fieldName,
    rollbackValue: originalValue,
    errorMessage: entity.LatestResult?.CompleteMessage || `Failed to save "${fieldName}".`,
  };
}

/**
 * Reloads the latest server record snapshot using `CompositeKey.FromEntityRecord`
 * after a concurrency conflict or RLS rejection.
 */
export async function ReloadLatestEntityRow(
  entityInfo: EntityInfo,
  provider: GridMutationProvider | null | undefined,
  rowSnapshot: Record<string, unknown>,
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
  batchRows: ReadonlyArray<Record<string, unknown>>,
  fieldName: string,
  newValue: unknown
): Promise<{ success: boolean; errorMessage?: string }> {
  if (typeof provider.CreateTransactionGroup !== 'function') {
    return {
      success: false,
      errorMessage: 'Active data provider does not support TransactionGroup bulk updates.',
    };
  }

  const tg: TransactionGroupBase = await provider.CreateTransactionGroup();
  for (const row of batchRows) {
    const entity = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, user);
    const hydrated = await entity.LoadFromData(row);
    if (!hydrated) {
      return {
        success: false,
        errorMessage: entity.LatestResult?.CompleteMessage || `Failed to hydrate record for bulk edit.`,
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
    entity.TransactionGroup = tg;
    await entity.Save();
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

/**
 * Executes a bulk update across `rows` for a single field via `provider.CreateTransactionGroup()`,
 * chunked into batches of at most `MAX_BULK_EDIT_RECORDS` (100) records per transaction group.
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
    errorMessage: firstError,
  };
}
