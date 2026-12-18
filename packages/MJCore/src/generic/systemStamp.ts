import type { BaseEntity } from './baseEntity';
import type { CompositeKey } from './compositeKey';
import { EntityPermissionType } from './entityInfo';
import type { IMetadataProvider } from './interfaces';
import { LogError } from './logging';
import type { UserInfo } from './securityInfo';
import { WellKnownUserSource } from './wellKnownUserSource';

/** What to stamp, and how. See {@link StampRecordAsSystem}. */
export interface SystemStampRequest<T extends BaseEntity> {
    EntityName: string;
    Key: CompositeKey;
    Provider: IMetadataProvider;
    /** The user whose action caused the stamp. Used only when the process has no system user (a browser). */
    Caller?: UserInfo;
    /**
     * Sets the bookkeeping fields on the freshly loaded record. The save runs with the system user's
     * rights, so set only values the server itself produced, never a value the caller supplied.
     */
    Apply: (record: T) => void;
}

/**
 * - `Stamped`: saved.
 * - `NotFound`: the record no longer exists, so there is nothing to stamp.
 * - `Refused`: the saving user may not update the entity. Permanent until roles change.
 * - `Failed`: the load or save failed; the reason is logged.
 */
export type SystemStampOutcome = 'Stamped' | 'NotFound' | 'Refused' | 'Failed';

/** `entity|user` pairs whose refusal is logged, so a permanent refusal on a hot path logs once per process. */
const loggedRefusals = new Set<string>();

/**
 * Saves the server's own bookkeeping on a record ("last used at", a hit count) as the MJ system user.
 * Not for a value that decides anything, such as a `Status` that gates access or routing: written
 * this way, it would let a caller change something their role does not allow.
 *
 * **Why not as the caller.** The stamp records that something happened; it is not an edit the caller
 * makes. The people whose actions cause it often may not update the entity (the stock `UI` role may
 * not update `MJ: Credentials`), so a save as the caller is refused on every
 * use: the column goes stale for exactly those users, and each refusal logs their name and email.
 * Granting them update rights instead would let them edit the whole record.
 *
 * Never throws, because a failed stamp must not fail the work that caused it. A missing right is
 * detected before any database call and logged once per entity and user, by user ID only.
 */
export async function StampRecordAsSystem<T extends BaseEntity>(request: SystemStampRequest<T>): Promise<SystemStampOutcome> {
    const { EntityName, Key, Provider } = request;
    try {
        const user = await WellKnownUserSource.Instance.GetSystemUserOr(Provider, request.Caller);
        if (!user) {
            logRefusalOnce(EntityName, undefined);
            return 'Refused';
        }
        const record = await Provider.GetEntityObject<T>(EntityName, user);
        if (!record.CheckPermissions(EntityPermissionType.Read, false) || !record.CheckPermissions(EntityPermissionType.Update, false)) {
            logRefusalOnce(EntityName, user.ID);
            return 'Refused';
        }
        if (!await record.InnerLoad(Key)) {
            return 'NotFound';
        }
        request.Apply(record);
        if (!await record.Save()) {
            LogError(`StampRecordAsSystem: saving ${EntityName} ${Key.ToString()} failed: ${record.LatestResult?.CompleteMessage ?? 'no result message'}`);
            return 'Failed';
        }
        return 'Stamped';
    } catch (e) {
        LogError(`StampRecordAsSystem: stamping ${EntityName} ${Key.ToString()} failed: ${e instanceof Error ? e.message : String(e)}`);
        return 'Failed';
    }
}

function logRefusalOnce(entityName: string, userID: string | undefined): void {
    const key = `${entityName}|${userID ?? ''}`.toLowerCase();
    if (loggedRefusals.has(key)) {
        return;
    }
    loggedRefusals.add(key);
    LogError(userID
        ? `StampRecordAsSystem: user ${userID} may not read and update ${entityName}, so usage stamps on it are not recorded. Give the MJ system user a role that can. Logged once per process.`
        : `StampRecordAsSystem: no system user and no caller, so usage stamps on ${entityName} are not recorded. Logged once per process.`);
}
