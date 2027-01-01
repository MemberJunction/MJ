/**
 * @fileoverview Server-side `BaseRemotableOperation` implementation for `Entity.BulkUpdateField`.
 *
 * Updates a single permitted field across N records of an entity in chunked server-side
 * `TransactionGroup` batches while enforcing:
 * - Authenticated, non-guest, non-magic-link, non-scope-limited principal checks
 * - `RequiredScope = 'entity:update'` + fail-closed `GetScopeResourceIds`
 * - `GrantsServerWriteAuthority = false` (generic CRUD never bypasses `ServerOperationOnly`)
 * - Entity update permissions + full Field-Level Security (`GetEffectiveDeniedReadFields` & `GetDeniedUpdateFields`)
 * - Row-Level Security + live concurrency baselines via server-side `BaseEntity.InnerLoad(CompositeKey)`
 * - Built-in MemberJunction `RecordChange` history via `BaseEntity.Save()` + `TransactionGroup.Submit()`
 * - RO-3 attached progress updates via `context.emitProgress(...)`
 *
 * @module @memberjunction/server
 */

import {
    BaseEntity,
    BaseRemotableOperation,
    CompositeKey,
    EntityInfo,
    EntityPermissionType,
    type IMetadataProvider,
    LogError,
    type RemoteOpServerContext,
    TransactionGroupBase,
    UserInfo,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import {
    BuildEntityFieldEditEligibilityCache,
    BulkEditAuthPolicy,
    BulkUpdateEntityFieldOperation,
    CanInlineEditField,
    DescribeFieldReadonlyReason,
    ENTITY_BULK_UPDATE_FIELD_KEY,
    MAX_BULK_EDIT_RECORDS,
    MAX_REMOTE_BULK_UPDATE_RECORDS,
    type BulkUpdateEntityFieldInput,
    type BulkUpdateEntityFieldOutput,
} from '@memberjunction/viewing-core';

type TransactionCapableProvider = IMetadataProvider & {
    CreateTransactionGroup?: () => Promise<TransactionGroupBase>;
};

function resolveServerBatchSize(requested?: number): number {
    if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
        return MAX_BULK_EDIT_RECORDS;
    }
    return Math.min(MAX_BULK_EDIT_RECORDS, Math.max(1, Math.floor(requested)));
}

function parseCompositeKeyForEntity(entityInfo: EntityInfo, rawKey: string): CompositeKey | null {
    const trimmed = rawKey.trim();
    if (!trimmed) return null;

    const ck = new CompositeKey();
    if (trimmed.includes('|')) {
        ck.LoadFromConcatenatedString(trimmed);
    } else if (entityInfo.PrimaryKeys.length === 1) {
        const singlePk = entityInfo.FirstPrimaryKey; // first-pk-ok: guarded by entityInfo.PrimaryKeys.length === 1 above
        if (!singlePk) return null;
        ck.LoadFromSingleKeyValuePair(singlePk.Name, trimmed);
    } else {
        return null;
    }

    if (!ck.HasValue) return null;

    // Ensure every primary key column declared by metadata is populated.
    for (const pk of entityInfo.PrimaryKeys) {
        const kv = ck.KeyValuePairs.find((p) => p.FieldName.toLowerCase() === pk.Name.toLowerCase());
        if (!kv || kv.Value === null || kv.Value === undefined || String(kv.Value).trim().length === 0) {
            return null;
        }
    }

    return ck;
}

/**
 * Server-side Remote Operation implementing `Entity.BulkUpdateField`.
 */
@RegisterClass(BaseRemotableOperation, ENTITY_BULK_UPDATE_FIELD_KEY)
export class EntityBulkUpdateFieldServerOperation extends BulkUpdateEntityFieldOperation {
    public override async GetScopeResourceIds(input: BulkUpdateEntityFieldInput): Promise<string[]> {
        const entityName = typeof input?.EntityName === 'string' ? input.EntityName.trim() : '';
        return entityName.length > 0 ? [entityName] : [];
    }

    protected override async Authorize(
        input: BulkUpdateEntityFieldInput,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!user || !user.ID || user.IsActive === false) return false;
        if (IsScopeLimitedPrincipal(user)) return false;
        if (!input || typeof input.EntityName !== 'string' || input.EntityName.trim().length === 0) return false;
        if (typeof input.FieldName !== 'string' || input.FieldName.trim().length === 0) return false;
        if (!Array.isArray(input.RecordKeys) || input.RecordKeys.length === 0) return false;
        if (input.RecordKeys.length > MAX_REMOTE_BULK_UPDATE_RECORDS) return false;
        const provider = context?.provider;
        if (!provider) return false;
        const authCheck = BulkEditAuthPolicy.CheckRuleSetAuthorization(
            { Rules: [{ TargetField: input.FieldName, Source: { Kind: 'static', Value: input.NewValue } }] },
            input.RecordKeys.length,
            user,
            provider,
        );
        return authCheck.Authorized;
    }

    protected override async InternalExecute(
        input: BulkUpdateEntityFieldInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<BulkUpdateEntityFieldOutput> {
        const entityName = input.EntityName.trim();
        const fieldName = input.FieldName.trim();

        const entityInfo = provider.EntityByName(entityName);
        if (!entityInfo) {
            return {
                Success: false,
                TotalAttempted: input.RecordKeys.length,
                UpdatedCount: 0,
                BatchCount: 0,
                FailedBatchIndices: [],
                FailedRecordKeys: [...input.RecordKeys],
                ErrorMessage: `Entity "${entityName}" was not found in metadata.`,
            };
        }

        // Enforce entity update permission + full FLS (read & update) + immutable field guards.
        const eligibility = BuildEntityFieldEditEligibilityCache(entityInfo, user);
        const fieldCheck = CanInlineEditField(eligibility, fieldName);
        if (!fieldCheck.editable) {
            const reason = fieldCheck.reason ?? 'unknown-field';
            return {
                Success: false,
                TotalAttempted: input.RecordKeys.length,
                UpdatedCount: 0,
                BatchCount: 0,
                FailedBatchIndices: [],
                FailedRecordKeys: [...input.RecordKeys],
                ErrorMessage: DescribeFieldReadonlyReason(fieldName, reason),
            };
        }

        const dedupedKeys: string[] = [];
        const seenLower = new Set<string>();
        for (const rawKey of input.RecordKeys) {
            if (typeof rawKey !== 'string') continue;
            const trimmed = rawKey.trim();
            if (!trimmed) continue;
            const lower = trimmed.toLowerCase();
            if (!seenLower.has(lower)) {
                seenLower.add(lower);
                dedupedKeys.push(trimmed);
            }
        }

        if (dedupedKeys.length === 0) {
            return {
                Success: false,
                TotalAttempted: 0,
                UpdatedCount: 0,
                BatchCount: 0,
                FailedBatchIndices: [],
                FailedRecordKeys: [],
                ErrorMessage: 'At least one valid record key is required for bulk update.',
            };
        }

        const txProvider = provider as TransactionCapableProvider;
        const canCreateTransactionGroup = typeof txProvider.CreateTransactionGroup === 'function';
        const batchSize = resolveServerBatchSize(input.BatchSize);
        const totalBatches = Math.ceil(dedupedKeys.length / batchSize);

        let updatedCount = 0;
        let processedCount = 0;
        const failedBatchIndices: number[] = [];
        const failedRecordKeys: string[] = [];
        let firstError: string | undefined;

        for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
            const start = batchIndex * batchSize;
            const batchKeys = dedupedKeys.slice(start, start + batchSize);
            const tg = canCreateTransactionGroup ? await txProvider.CreateTransactionGroup!() : null;
            const enrolledKeys: string[] = [];
            let noOpMatchingInBatch = 0;

            for (const rawKey of batchKeys) {
                const compositeKey = parseCompositeKeyForEntity(entityInfo, rawKey);
                if (!compositeKey) {
                    failedRecordKeys.push(rawKey);
                    firstError ??= `Invalid primary key "${rawKey}" for "${entityInfo.Name}".`;
                    continue;
                }

                const entity = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, user);
                const loaded = await entity.InnerLoad(compositeKey);
                if (!loaded) {
                    failedRecordKeys.push(rawKey);
                    firstError ??=
                        entity.LatestResult?.CompleteMessage ||
                        `Failed to load "${entityInfo.Name}" record "${rawKey}" (not found or denied by RLS).`;
                    continue;
                }

                if (!entity.CheckPermissions(EntityPermissionType.Update, false)) {
                    failedRecordKeys.push(rawKey);
                    firstError ??= `Update permission denied on "${entityInfo.Name}" record "${rawKey}".`;
                    continue;
                }

                const field = entity.GetFieldByName(fieldName);
                if (!field) {
                    failedRecordKeys.push(rawKey);
                    firstError ??= `Field "${fieldName}" was not found on "${entityInfo.Name}".`;
                    continue;
                }

                field.Value = input.NewValue;
                if (!entity.Dirty) {
                    noOpMatchingInBatch++;
                    continue;
                }

                if (tg) {
                    entity.TransactionGroup = tg;
                }
                const savedOrEnrolled = await entity.Save();
                if (!savedOrEnrolled) {
                    failedRecordKeys.push(rawKey);
                    firstError ??=
                        entity.LatestResult?.CompleteMessage ||
                        `Failed to update "${entityInfo.Name}" record "${rawKey}".`;
                    continue;
                }
                enrolledKeys.push(rawKey);
            }

            if (tg && enrolledKeys.length > 0) {
                const committed = await tg.Submit();
                if (committed) {
                    updatedCount += enrolledKeys.length + noOpMatchingInBatch;
                } else {
                    failedBatchIndices.push(batchIndex);
                    failedRecordKeys.push(...enrolledKeys);
                    updatedCount += noOpMatchingInBatch;
                    firstError ??= `TransactionGroup bulk update failed for "${entityInfo.Name}.${fieldName}" (batch ${batchIndex + 1}).`;
                    LogError(`${ENTITY_BULK_UPDATE_FIELD_KEY} batch ${batchIndex + 1} failed for ${entityInfo.Name}.${fieldName}`);
                }
            } else {
                updatedCount += enrolledKeys.length + noOpMatchingInBatch;
            }

            processedCount += batchKeys.length;
            context.emitProgress({
                OperationKey: ENTITY_BULK_UPDATE_FIELD_KEY,
                Handle: context.handle,
                Status: 'Running',
                Processed: processedCount,
                Total: dedupedKeys.length,
                Message: `Updated ${updatedCount} of ${dedupedKeys.length} ${entityInfo.Name} record(s)…`,
                Payload: {
                    EntityName: entityInfo.Name,
                    FieldName: fieldName,
                    BatchIndex: batchIndex,
                    TotalBatches: totalBatches,
                    UpdatedCount: updatedCount,
                },
            });
        }

        const success = failedBatchIndices.length === 0 && failedRecordKeys.length === 0;
        return {
            Success: success,
            TotalAttempted: dedupedKeys.length,
            UpdatedCount: updatedCount,
            BatchCount: totalBatches,
            FailedBatchIndices: failedBatchIndices,
            FailedRecordKeys: failedRecordKeys,
            ...(firstError ? { ErrorMessage: firstError } : {}),
        };
    }
}

/** Ensures `Entity.BulkUpdateField` `@RegisterClass` decorator is evaluated on server startup. */
export function LoadEntityBulkUpdateFieldOperation(): void {
    void EntityBulkUpdateFieldServerOperation;
}
