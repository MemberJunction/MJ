import {
    BaseEntity,
    EntityPermissionType,
    LogError,
    RunInEntityTransaction,
    RunView,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { AsMetadataProvider, RefusePermissionMutationWithMessage } from './permissionEntityGuards';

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
 * the record's own delete, so the group's commit or rollback covers all of them.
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
 * it. Returns false — with the reason recorded on the entity — when either part is refused.
 *
 * @param entity - The record being deleted.
 * @param recordId - The record's ID, which the permission rows reference.
 * @param config - Which permission rows reference the record.
 * @param deleteRecord - The record's own delete (`super.Delete(options)` from the subclass).
 */
export async function DeleteWithPermissionRows(
    entity: BaseEntity,
    recordId: string | null | undefined,
    config: PermissionRowsConfig,
    deleteRecord: () => Promise<boolean>,
): Promise<boolean> {
    if (!entity.IsSaved || !recordId || !callerMayDelete(entity)) {
        // Nothing to clean up, or the caller may not delete the record: the record's own delete
        // reports the outcome without any grant being touched.
        return deleteRecord();
    }
    const queued: BaseEntity[] = [];
    try {
        return await RunInEntityTransaction(entity.ProviderToUse, async () => {
            const rows = await loadPermissionRows(entity, config, recordId);
            await deletePermissionRows(entity, rows, queued);
            if (!(await deleteRecord())) {
                throw new RecordDeleteRefused();
            }
            return true;
        });
    } catch (err: unknown) {
        cancelQueuedDeletes(entity, queued);
        if (err instanceof RecordDeleteRefused) {
            return false; // the record's own delete already recorded its reason on the entity
        }
        if (!(err instanceof PermissionRowDeleteError)) {
            throw err;
        }
        const message = `The ${config.RecordLabel} was not deleted because its access grants could not be removed: ${err.message}`;
        LogError(message);
        return RefusePermissionMutationWithMessage(entity, 'delete', message);
    }
}
