import {
    BaseEntity,
    EntityPermissionType,
    LogError,
    RunInEntityTransaction,
    RunView,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import {
    AsMetadataProvider,
    RecordCallerSafeWriteFailure,
    RecordStateCapture,
    RefusePermissionMutationWithMessage,
} from './permissionEntityGuards';

/**
 * Deleting a record whose permission rows reference it without a cascading foreign key (an AI
 * skill, a file storage account) removes those rows in the same transaction as the record. Almost
 * every such record carries at least one grant, so without this the record could not be deleted
 * at all.
 *
 * Whoever may delete the record may delete its grants: the rows are loaded and deleted as the
 * system user, so the rules that limit who may change a grant do not block this internal cleanup.
 * The caller's own right to delete the record is checked before any grant is touched, and a
 * refused record delete rolls the grant deletes back.
 *
 * Inside the caller's transaction group, the grant deletes are queued in the same group ahead of
 * the record's own delete, so the group's commit or rollback covers all of them. A grant the caller
 * already queued for delete in that group is not queued a second time.
 *
 * `Delete()` never throws: a failure that surfaces outside the record's own delete — on PostgreSQL
 * a foreign key checked only at commit, most often — is recorded on the entity in the same
 * caller-safe form the record's own delete would have used, and the record's in-memory state is
 * put back as it was before the delete. Concurrent calls on one entity share one delete.
 */

/** Describes the permission rows that reference a record. */
export interface PermissionRowsConfig {
    /** The permission entity, e.g. `MJ: AI Skill Permissions`. */
    PermissionEntityName: string;
    /** The column on the permission entity naming the record, e.g. `SkillID`. */
    ParentIDColumn: string;
    /** How the record is named in a failure message, e.g. "AI skill". */
    RecordLabel: string;
}

/** Thrown inside the transaction when a grant cannot be removed. */
class PermissionRowDeleteError extends Error {}

/** Thrown inside the transaction when the record's own delete is refused, so the grant deletes roll back. */
class RecordDeleteRefused extends Error {}

/** The delete in flight for each entity, so concurrent calls share it as `BaseEntity.Delete()` does. */
const deletesInFlight = new WeakMap<BaseEntity, Promise<boolean>>();

/** Loads every permission row on the record as entity objects owned by the system user. */
async function loadPermissionRows(entity: BaseEntity, config: PermissionRowsConfig, recordId: string): Promise<BaseEntity[]> {
    const md = AsMetadataProvider(entity.ProviderToUse);
    if (!md) {
        throw new PermissionRowDeleteError('no metadata provider is available to read them');
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
    if (!systemUser) {
        throw new PermissionRowDeleteError('the system user could not be resolved to read them');
    }
    const result = await RunView.FromMetadataProvider(md).RunView<BaseEntity>(
        {
            EntityName: config.PermissionEntityName,
            ExtraFilter: `${config.ParentIDColumn} = '${EscapeSQLString(recordId)}'`,
            IgnoreMaxRows: true,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (!result.Success) {
        throw new PermissionRowDeleteError(result.ErrorMessage || 'they could not be read');
    }
    return result.Results ?? [];
}

/** Deletes (or, inside a transaction group, queues the delete of) each grant, throwing on the first refusal. */
async function deletePermissionRows(entity: BaseEntity, rows: BaseEntity[], queued: BaseEntity[]): Promise<void> {
    for (const row of rows) {
        if (entity.TransactionGroup) {
            row.TransactionGroup = entity.TransactionGroup;
        }
        if (!(await row.Delete())) {
            throw new PermissionRowDeleteError(row.LatestResult?.CompleteMessage || 'a grant could not be deleted');
        }
        queued.push(row);
    }
}

/** Drops the grants whose delete is already queued in the entity's transaction group. */
function withoutQueuedDeletes(entity: BaseEntity, config: PermissionRowsConfig, rows: BaseEntity[]): BaseEntity[] {
    const group = entity.TransactionGroup;
    if (!group) {
        return rows;
    }
    const queuedKeys = group
        .GetAllPendingItemsSnapshot()
        .filter((item) => item.OperationType === 'Delete' && item.BaseEntity.EntityInfo?.Name === config.PermissionEntityName)
        .map((item) => item.BaseEntity.PrimaryKey);
    return rows.filter((row) => !queuedKeys.some((key) => key.Equals(row.PrimaryKey)));
}

/** Takes queued grant deletes back out of the caller's transaction group after a failure. */
function cancelQueuedDeletes(entity: BaseEntity, queued: BaseEntity[]): void {
    const group = entity.TransactionGroup;
    if (!group) {
        return;
    }
    for (const row of queued) {
        group.CancelPendingTransaction(row);
    }
}

/** True when the entity's user holds delete permission on the record's entity. */
function callerMayDelete(entity: BaseEntity): boolean {
    try {
        return entity.CheckPermissions(EntityPermissionType.Delete, false);
    } catch {
        return false; // no user is set; the record's own delete reports that
    }
}

/**
 * Runs the record's own delete together with the deletion of every permission row that references
 * it. Returns false — with the reason recorded on the entity — when either part is refused or the
 * transaction cannot be committed; never throws.
 *
 * @param entity - The record being deleted.
 * @param recordId - The record's ID, which the permission rows reference.
 * @param config - Which permission rows reference the record.
 * @param deleteRecord - The record's own delete (`super.Delete(options)` from the subclass).
 * @param captureState - Captures the record's in-memory state for a rollback after its delete ran.
 */
export function DeleteWithPermissionRows(
    entity: BaseEntity,
    recordId: string | null | undefined,
    config: PermissionRowsConfig,
    deleteRecord: () => Promise<boolean>,
    captureState: RecordStateCapture,
): Promise<boolean> {
    const inFlight = deletesInFlight.get(entity);
    if (inFlight) {
        return inFlight;
    }
    const run = deleteRecordAndGrants(entity, recordId, config, deleteRecord, captureState).finally(() => {
        deletesInFlight.delete(entity);
    });
    deletesInFlight.set(entity, run);
    return run;
}

/** One delete of the record and its grants; see {@link DeleteWithPermissionRows}. */
async function deleteRecordAndGrants(
    entity: BaseEntity,
    recordId: string | null | undefined,
    config: PermissionRowsConfig,
    deleteRecord: () => Promise<boolean>,
    captureState: RecordStateCapture,
): Promise<boolean> {
    if (!entity.IsSaved || !recordId || !callerMayDelete(entity)) {
        // Nothing to clean up, or the caller may not delete the record: the record's own delete
        // reports the outcome without any grant being touched.
        return deleteRecord();
    }
    const queued: BaseEntity[] = [];
    const restoreState = captureState();
    try {
        return await RunInEntityTransaction(entity.ProviderToUse, async () => {
            const rows = await loadPermissionRows(entity, config, recordId);
            await deletePermissionRows(entity, withoutQueuedDeletes(entity, config, rows), queued);
            if (!(await deleteRecord())) {
                throw new RecordDeleteRefused();
            }
            return true;
        });
    } catch (err: unknown) {
        cancelQueuedDeletes(entity, queued);
        return recordDeleteFailure(entity, config, err, restoreState);
    }
}

/** Records why the delete failed on the entity and returns false. */
function recordDeleteFailure(entity: BaseEntity, config: PermissionRowsConfig, err: unknown, restoreState: () => void): boolean {
    if (err instanceof RecordDeleteRefused) {
        return false; // the record's own delete already recorded its reason on the entity
    }
    // The record's delete may have run and reset the record before the transaction failed.
    restoreState();
    const detail = err instanceof Error ? err.message : String(err);
    if (err instanceof PermissionRowDeleteError) {
        const message = `The ${config.RecordLabel} was not deleted because its access grants could not be removed: ${detail}`;
        LogError(message);
        return RefusePermissionMutationWithMessage(entity, 'delete', message);
    }
    LogError(`The ${config.RecordLabel} was not deleted: ${detail}`);
    return RecordCallerSafeWriteFailure(entity, 'delete', err);
}
