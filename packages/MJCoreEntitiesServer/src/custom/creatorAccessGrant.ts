import {
    BaseEntity,
    IMetadataProvider,
    IsAnonymousPrincipal,
    LogError,
    RunInEntityTransaction,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    AsMetadataProvider,
    RecordCallerSafeWriteFailure,
    RecordStateCapture,
    RefusePermissionMutationWithMessage,
} from './permissionEntityGuards';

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
 *
 * `Save()` never throws. When the record's own save is refused, its own reason stays on the entity.
 * A failure that surfaces outside the record's own save — on PostgreSQL a foreign key checked only
 * at commit, most often — is recorded in the same caller-safe form the record's own save would have
 * used, and the record is put back as unsaved. Concurrent calls on one new entity share one create.
 */

/** Builds the unsaved creator grant for a record, on the given provider, as the system user. */
export type CreatorGrantBuilder = (provider: IMetadataProvider, systemUser: UserInfo, creator: UserInfo) => Promise<BaseEntity>;

/** Thrown inside the transaction when the creator grant cannot be written. */
class CreatorGrantError extends Error {}

/** Thrown inside the transaction when the record's own save is refused, so the transaction rolls back. */
class RecordSaveRefused extends Error {}

/** The create in flight for each entity, so concurrent calls share it as `BaseEntity.Save()` does. */
const createsInFlight = new WeakMap<BaseEntity, Promise<boolean>>();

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
 * it. Returns false — with the reason recorded on the entity — when the record or the grant cannot
 * be written or the transaction cannot be committed; never throws.
 *
 * @param entity - The record being saved.
 * @param recordLabel - How the record is named in a failure message, e.g. "MCP server connection".
 * @param saveRecord - The record's own save (`super.Save(options)` from the subclass).
 * @param buildGrant - Builds the unsaved grant row.
 * @param captureState - Captures the record's in-memory state for a rollback after its save ran.
 */
export function SaveWithCreatorAccessGrant(
    entity: BaseEntity,
    recordLabel: string,
    saveRecord: () => Promise<boolean>,
    buildGrant: CreatorGrantBuilder,
    captureState: RecordStateCapture,
): Promise<boolean> {
    const inFlight = createsInFlight.get(entity);
    if (inFlight) {
        return followInFlightCreate(inFlight, saveRecord);
    }
    const creator = entity.ContextCurrentUser;
    if (entity.IsSaved || !CreatorGetsAccessGrant(creator)) {
        return saveRecord();
    }
    const run = createWithCreatorGrant(entity, creator, recordLabel, saveRecord, buildGrant, captureState).finally(() => {
        createsInFlight.delete(entity);
    });
    createsInFlight.set(entity, run);
    return run;
}

/**
 * A save that arrives while the create is in flight gets the create's failure, or — once the
 * create succeeded — a save of whatever was edited since, which is a no-op when nothing was.
 */
async function followInFlightCreate(inFlight: Promise<boolean>, saveRecord: () => Promise<boolean>): Promise<boolean> {
    return (await inFlight) ? saveRecord() : false;
}

/** One create of the record and its creator grant; see {@link SaveWithCreatorAccessGrant}. */
async function createWithCreatorGrant(
    entity: BaseEntity,
    creator: UserInfo,
    recordLabel: string,
    saveRecord: () => Promise<boolean>,
    buildGrant: CreatorGrantBuilder,
    captureState: RecordStateCapture,
): Promise<boolean> {
    const restoreState = captureState();
    try {
        return await RunInEntityTransaction(entity.ProviderToUse, async () => {
            const grant = await buildCreatorGrant(entity, creator, buildGrant);
            if (!(await saveRecord())) {
                throw new RecordSaveRefused();
            }
            await saveCreatorGrant(grant);
            return true;
        });
    } catch (err: unknown) {
        return recordCreateFailure(entity, recordLabel, err, restoreState);
    }
}

/** Records why the create failed on the entity and returns false. */
function recordCreateFailure(entity: BaseEntity, recordLabel: string, err: unknown, restoreState: () => void): boolean {
    if (err instanceof RecordSaveRefused) {
        return false; // the record's own save already recorded its reason on the entity
    }
    // Read before the group is detached below.
    const atomic = writesAreAtomic(entity);
    // Inside a transaction group the record's own write is only queued: take it back out so the
    // group does not commit a record whose creator grant was refused.
    entity.TransactionGroup?.CancelPendingTransaction(entity);
    if (atomic) {
        // The record's save may have run and marked it saved before the transaction rolled back.
        restoreState();
    }
    const detail = err instanceof Error ? err.message : String(err);
    if (err instanceof CreatorGrantError) {
        const message = creatorGrantFailureMessage(atomic, recordLabel, detail);
        LogError(message);
        return RefusePermissionMutationWithMessage(entity, 'create', message);
    }
    LogError(`The ${recordLabel} was not created: ${detail}`);
    return RecordCallerSafeWriteFailure(entity, 'create', err);
}

/**
 * The failure message for a creator grant that could not be written. Where the provider has no
 * local transaction (and no group carries the save) the record itself may already be stored, and
 * the message says so rather than claiming it was not created.
 */
function creatorGrantFailureMessage(atomic: boolean, recordLabel: string, reason: string): string {
    return atomic
        ? `The ${recordLabel} was not created because the access grant for its creator could not be saved: ${reason}`
        : `The ${recordLabel} was saved, but the access grant for its creator could not be saved, so only Owners can reach it until it is granted: ${reason}`;
}

/** True when a failure undoes the record's own write: a transaction group or an entity transaction carries it. */
function writesAreAtomic(entity: BaseEntity): boolean {
    return !!entity.TransactionGroup || entity.ProviderToUse?.SupportsEntityTransactions === true;
}
