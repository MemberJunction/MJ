import {
    BaseEntity,
    IMetadataProvider,
    IsAnonymousPrincipal,
    LogError,
    RunInEntityTransaction,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { AsMetadataProvider, RefusePermissionMutationWithMessage } from './permissionEntityGuards';

/**
 * Creating a record that has no owner column (an MCP server connection, a file storage account)
 * also writes a grant giving its creator full access; without it the creator could not see the
 * record they just made, because records with no grant are visible only to Owners. The two writes
 * succeed or fail together:
 *
 * - With no transaction group, both run in one entity transaction on the record's provider, so a
 *   failed grant rolls the record back and `Save()` returns false with the reason.
 * - Inside the caller's transaction group, the grant is queued in the same group, so the group's
 *   commit or rollback covers both.
 *
 * The system user and anonymous callers get no grant: the system user already reaches every
 * record, and an anonymous principal is never a grantee.
 */

/** Builds the unsaved creator grant for a record, on the given provider, as the system user. */
export type CreatorGrantBuilder = (provider: IMetadataProvider, systemUser: UserInfo, creator: UserInfo) => Promise<BaseEntity>;

/** Thrown inside the transaction when the creator grant cannot be written. */
class CreatorGrantError extends Error {}

/** True when a create by `creator` should also write a creator grant. */
export function CreatorGetsAccessGrant(creator: UserInfo | null | undefined): creator is UserInfo {
    return !!creator && !WellKnownUserSource.Instance.IsSystemUser(creator) && !IsAnonymousPrincipal(creator);
}

/** Builds the creator grant, or throws with the reason it cannot be built. */
async function buildCreatorGrant(entity: BaseEntity, creator: UserInfo, buildGrant: CreatorGrantBuilder): Promise<BaseEntity> {
    const md = AsMetadataProvider(entity.ProviderToUse);
    if (!md) {
        throw new CreatorGrantError('no metadata provider is available to write it');
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
    if (!systemUser) {
        throw new CreatorGrantError('the system user could not be resolved to write it');
    }
    const grant = await buildGrant(md, systemUser, creator);
    if (entity.TransactionGroup) {
        grant.TransactionGroup = entity.TransactionGroup;
    }
    return grant;
}

/** Saves the creator grant, throwing with the reason when it is refused. */
async function saveCreatorGrant(grant: BaseEntity): Promise<void> {
    if (!(await grant.Save())) {
        throw new CreatorGrantError(grant.LatestResult?.CompleteMessage || 'the grant was refused');
    }
}

/**
 * Runs the record's own save and, on a create by a real user, writes the creator grant alongside
 * it. Returns false — with the reason recorded on the entity — when the grant cannot be written.
 *
 * @param entity - The record being saved.
 * @param recordLabel - How the record is named in a failure message, e.g. "MCP server connection".
 * @param saveRecord - The record's own save (`super.Save(options)` from the subclass).
 * @param buildGrant - Builds the unsaved grant row.
 */
export async function SaveWithCreatorAccessGrant(
    entity: BaseEntity,
    recordLabel: string,
    saveRecord: () => Promise<boolean>,
    buildGrant: CreatorGrantBuilder,
): Promise<boolean> {
    const creator = entity.ContextCurrentUser;
    if (entity.IsSaved || !CreatorGetsAccessGrant(creator)) {
        return saveRecord();
    }
    try {
        return await RunInEntityTransaction(entity.ProviderToUse, async () => {
            const grant = await buildCreatorGrant(entity, creator, buildGrant);
            if (!(await saveRecord())) {
                return false;
            }
            await saveCreatorGrant(grant);
            return true;
        });
    } catch (err: unknown) {
        // Inside a transaction group the record's own write is only queued: take it back out so
        // the group does not commit a record whose creator grant was refused.
        entity.TransactionGroup?.CancelPendingTransaction(entity);
        const message = creatorGrantFailureMessage(entity, recordLabel, err instanceof Error ? err.message : String(err));
        LogError(message);
        return RefusePermissionMutationWithMessage(entity, 'create', message);
    }
}

/**
 * The failure message for a creator grant that could not be written. Where the provider has no
 * local transaction (and no group carries the save) the record itself may already be stored, and
 * the message says so rather than claiming it was not created.
 */
function creatorGrantFailureMessage(entity: BaseEntity, recordLabel: string, reason: string): string {
    const atomic = !!entity.TransactionGroup || entity.ProviderToUse?.SupportsEntityTransactions === true;
    return atomic
        ? `The ${recordLabel} was not created because the access grant for its creator could not be saved: ${reason}`
        : `The ${recordLabel} was saved, but the access grant for its creator could not be saved, so only Owners can reach it until it is granted: ${reason}`;
}
