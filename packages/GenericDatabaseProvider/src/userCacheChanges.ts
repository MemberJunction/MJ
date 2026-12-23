import type { BaseEntityEvent } from '@memberjunction/core';
// Types only: a runtime import of core-entities would load every entity class into this package's
// tests, some of which mock `@memberjunction/core` with a `BaseEntity` that is not a class.
import type { MJUserEntityType, MJUserRoleEntityType } from '@memberjunction/core-entities';
import { UserIDKey } from './userCacheIndex.js';

/**
 * Channel on which a process names the users it changed, so its peers reload those users instead of
 * every user. The payload is {@link UsersChangedMessage} as JSON — the format the 6.2.2 deployment patch
 * publishes, so a fleet running both during a rollout understands each other.
 */
export const USER_CACHE_CHANGED_CHANNEL = 'mj-user-cache-users-changed';

/** What a process publishes on {@link USER_CACHE_CHANGED_CHANNEL}. */
export interface UsersChangedMessage {
    /** `MJGlobal.Instance.ProcessUUID` of the publisher, so it can ignore its own message. */
    Source: string;
    /** The changed users' IDs. */
    UserIDs: string[];
}

/** A user ID that may be interpolated into an `IN (...)` list (after escaping). */
const USER_ID_SHAPE = /^[0-9A-Fa-f-]{1,64}$/;

/** Whether `id` has the shape of a user ID. */
export function IsUserIDShape(id: string): boolean {
    return USER_ID_SHAPE.test(id);
}

const USER_ROLES_ENTITY = 'mj: user roles';

/** A row of either entity, as far as this module reads it. */
type UserChangeValues = Partial<MJUserEntityType> | Partial<MJUserRoleEntityType>;

/**
 * The users a save or delete of `MJ: Users` / `MJ: User Roles` names, or `null` when they cannot
 * all be named — the event carries no readable values, no usable ID, or a role row moved from one
 * user to another (the event carries only the new owner).
 */
export function ChangedUserIDsFromEvent(event: BaseEntityEvent, entityName: string): string[] | null {
    const isRole = entityName.trim().toLowerCase() === USER_ROLES_ENTITY;
    if (isRole && roleMovedBetweenUsers(event)) {
        return null;
    }
    const ids = new Set<string>();
    for (const values of [currentValues(event), oldValues(event)]) {
        const id = values ? userIDOf(values, isRole) : '';
        if (id && IsUserIDShape(id)) {
            ids.add(id);
        }
    }
    return ids.size > 0 ? [...ids] : null;
}

function roleMovedBetweenUsers(event: BaseEntityEvent): boolean {
    return event.type === 'save'
        && event.saveSubType !== 'create'
        && (event.ChangedFieldNames ?? []).some((name) => name.trim().toLowerCase() === 'userid');
}

/** The entity's values, read only when the entity can hand them over. */
function currentValues(event: BaseEntityEvent): UserChangeValues | null {
    const entity = event.baseEntity;
    if (!entity || typeof entity.GetAll !== 'function') {
        return null;
    }
    try {
        return entity.GetAll() as UserChangeValues;
    } catch {
        return null;
    }
}

/** A delete's `OldValues` (`BaseEntity.Delete` raises `{ OldValues }` as the payload). */
function oldValues(event: BaseEntityEvent): UserChangeValues | null {
    const payload = event.payload;
    if (!payload || typeof payload !== 'object' || !('OldValues' in payload)) {
        return null;
    }
    const old = (payload as { OldValues: UserChangeValues | null | undefined }).OldValues;
    return old && typeof old === 'object' ? old : null;
}

function userIDOf(values: UserChangeValues, isRole: boolean): string {
    const id = isRole ? (values as Partial<MJUserRoleEntityType>).UserID : (values as Partial<MJUserEntityType>).ID;
    return typeof id === 'string' ? UserIDKey(id) : '';
}

/**
 * Reads a message from {@link USER_CACHE_CHANGED_CHANNEL}.
 * @returns the normalized user IDs it names; `'own'` for this process's own message; `null` when it
 *          names no usable user (unreadable, empty, or an ID of the wrong shape), which means
 *          "reload everything".
 */
export function ParseUsersChangedMessage(raw: string, ownProcessUUID: string): string[] | null | 'own' {
    let parsed: Partial<UsersChangedMessage> | null;
    try {
        parsed = JSON.parse(raw) as Partial<UsersChangedMessage> | null;
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object') {
        return null;
    }
    if (parsed.Source === ownProcessUUID) {
        return 'own';
    }
    const ids = parsed.UserIDs;
    if (!Array.isArray(ids) || ids.length === 0) {
        return null;
    }
    const normalized = ids.map((id) => (typeof id === 'string' ? UserIDKey(id) : ''));
    return normalized.every((id) => id && IsUserIDShape(id)) ? [...new Set(normalized)] : null;
}

/** The JSON a process publishes on {@link USER_CACHE_CHANGED_CHANNEL}. */
export function FormatUsersChangedMessage(processUUID: string, userIDs: readonly string[]): string {
    const message: UsersChangedMessage = { Source: processUUID, UserIDs: [...userIDs] };
    return JSON.stringify(message);
}

/** What one run of the user cache's reload timer does. */
export interface PendingUserChangeBatch {
    /** The users to reload; `null` reloads every user; `undefined` reloads nobody. */
    Reload: string[] | null | undefined;
    /** This process's own changes to announce: user IDs, `null` for "everything", `undefined` for nothing. */
    Announce: string[] | null | undefined;
    /** Why every user is reloaded, when {@link Reload} is `null`. */
    Reason: string | undefined;
    /** Whether a stamp notice asked for the database delta check. */
    CheckDatabase: boolean;
}

/**
 * The changes collected while the user cache's reload timer waits. Local events, peer messages and
 * stamp notices all land here, so whatever arrives inside one debounce window is handled by one run.
 */
export class PendingUserChanges {
    private _reload = new Set<string>();
    private _announce = new Set<string>();
    private _reloadAll = false;
    private _announceAll = false;
    private _reason: string | undefined = undefined;
    private _checkDatabase = false;

    /**
     * Adds a change: user IDs, or `null` for "every user" (with `reason`, for the log).
     * @param local - true when THIS process made the change. Only those are announced: a peer's
     *        change is applied here and never passed on, because the peer already told everyone.
     */
    public Note(ids: readonly string[] | null, local: boolean, reason?: string): void {
        if (!ids) {
            this._reloadAll = true;
            this._reason ??= reason ?? 'unspecified';
            this._announceAll ||= local;
            return;
        }
        for (const raw of ids) {
            const id = UserIDKey(raw);
            if (!id) {
                continue;
            }
            this._reload.add(id);
            if (local) {
                this._announce.add(id);
            }
        }
    }

    /** A stamp notice arrived: the run checks the database for what changed. */
    public NoteDatabaseCheck(): void {
        this._checkDatabase = true;
    }

    /** Takes everything pending and starts empty again. */
    public Take(maxPartial: number): PendingUserChangeBatch {
        const ids = [...this._reload];
        const own = [...this._announce];
        const tooMany = ids.length > maxPartial;
        const reloadAll = this._reloadAll || tooMany;
        const batch: PendingUserChangeBatch = {
            Reload: reloadAll ? null : ids.length > 0 ? ids : undefined,
            Announce: this._announceAll || own.length > maxPartial ? null : own.length > 0 ? own : undefined,
            Reason: !reloadAll ? undefined : this._reloadAll ? this._reason : `${ids.length} users changed at once`,
            CheckDatabase: this._checkDatabase,
        };
        this.clear();
        return batch;
    }

    private clear(): void {
        this._reload = new Set<string>();
        this._announce = new Set<string>();
        this._reloadAll = false;
        this._announceAll = false;
        this._reason = undefined;
        this._checkDatabase = false;
    }
}
