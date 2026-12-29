import type { UserInfo } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';

/**
 * Normalizes an e-mail address for user-cache lookup keys.
 * Returns an empty string when the input is null, undefined, or whitespace-only.
 */
export function UserEmailKey(email: string | null | undefined): string {
    return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/**
 * Normalizes a user ID for user-cache lookup keys using {@link NormalizeUUID}.
 * Returns an empty string when the input is null, undefined, or whitespace-only.
 */
export function UserIDKey(id: string | null | undefined): string {
    return typeof id === 'string' ? NormalizeUUID(id) : '';
}

/**
 * Hint index over `UserCache`'s live `UserInfo[]` array, mapping normalized e-mail addresses and
 * normalized user IDs to array slots, plus tracking cached users whose e-mail is blank.
 *
 * Callers re-check every slot returned against the live array and fall back to a scan whenever the
 * array was mutated behind the index's back, so a stale entry can cost a scan but never returns a
 * wrong answer or hides a cached user.
 */
export class UserCacheIndex {
    private static readonly emptyStringList: readonly string[] = [];

    private _indexedUsers: readonly UserInfo[] | null = null;
    private _indexedLength: number = 0;
    private _indexedVersion: number = -1;
    private _byEmail = new Map<string, number[]>();
    private _byID = new Map<string, number>();
    private _blankEmailBySlot = new Map<number, string>();
    private _blankEmailUserIDsCache: readonly string[] | null = null;

    /**
     * Brings the index in line with `users` at `version`:
     * - same array reference, same version, same length: reuse without scanning;
     * - same array reference, same version, array grew: index only the appended tail;
     * - anything else (new array, bumped version, or shrunk array): rebuild from slot 0.
     */
    public Sync(users: readonly UserInfo[], version: number): void {
        if (this._indexedUsers === users && this._indexedVersion === version && this._indexedLength === users.length) {
            return;
        }
        const grown = this._indexedUsers === users && this._indexedVersion === version && users.length > this._indexedLength;
        const start = grown ? this._indexedLength : 0;
        if (!grown) {
            this.resetMaps();
        }
        for (let i = start; i < users.length; i++) {
            this.indexSlot(users[i], i);
        }
        this._indexedUsers = users;
        this._indexedLength = users.length;
        this._indexedVersion = version;
    }

    /**
     * Returns true when this index was built from `users` at `version` and `users` has not shrunk.
     */
    public IsCurrentFor(users: readonly UserInfo[], version: number): boolean {
        return this._indexedUsers === users && this._indexedVersion === version && users.length >= this._indexedLength;
    }

    /** Ascending slot indices whose user held `emailKey` when last indexed, or `undefined`. */
    public EmailSlots(emailKey: string): readonly number[] | undefined {
        return emailKey ? this._byEmail.get(emailKey) : undefined;
    }

    /** First slot index whose user held `idKey` when last indexed, or `undefined`. */
    public IDSlot(idKey: string): number | undefined {
        return idKey ? this._byID.get(idKey) : undefined;
    }

    /** IDs of cached users whose e-mail is blank or missing, in indexed order. */
    public get BlankEmailUserIDs(): readonly string[] {
        if (this._blankEmailBySlot.size === 0) {
            return UserCacheIndex.emptyStringList;
        }
        if (!this._blankEmailUserIDsCache) {
            this._blankEmailUserIDsCache = [...this._blankEmailBySlot.values()];
        }
        return this._blankEmailUserIDsCache;
    }

    /**
     * Corrects one slot after `users[slot]` was replaced by the same user (same ID).
     * Returns `false` when the change cannot be accounted for incrementally so the caller can bump
     * its version and rebuild on the next lookup.
     */
    public NoteReplaced(users: readonly UserInfo[], slot: number, previous: UserInfo | null | undefined): boolean {
        if (this._indexedUsers !== users || users.length < this._indexedLength) {
            return false;
        }
        if (!Number.isInteger(slot) || slot < 0 || slot >= users.length) {
            return false;
        }
        if (slot >= this._indexedLength) {
            // Appended since the last Sync; the next Sync will tail-index it as it now stands.
            return true;
        }
        const user = users[slot];
        const idKey = UserIDKey(user?.ID);
        const firstSlot = idKey ? this._byID.get(idKey) : undefined;
        if (!idKey || idKey !== UserIDKey(previous?.ID) || firstSlot === undefined || firstSlot > slot) {
            return false;
        }
        const was = UserEmailKey(previous?.Email);
        const is = UserEmailKey(user?.Email);
        if (was === is) {
            return true;
        }
        if (was && !this.removeEmailSlot(was, slot)) {
            return false;
        }
        if (is && !this.insertEmailSlot(is, slot)) {
            return false;
        }
        this.updateBlankEmailSlot(slot, is, user?.ID);
        return true;
    }

    private resetMaps(): void {
        this._byEmail = new Map<string, number[]>();
        this._byID = new Map<string, number>();
        this._blankEmailBySlot = new Map<number, string>();
        this._blankEmailUserIDsCache = null;
    }

    private indexSlot(user: UserInfo | undefined, slot: number): void {
        const emailKey = UserEmailKey(user?.Email);
        if (emailKey) {
            const slots = this._byEmail.get(emailKey);
            if (slots) {
                slots.push(slot);
            } else {
                this._byEmail.set(emailKey, [slot]);
            }
        } else if (typeof user?.ID === 'string' && user.ID.length > 0) {
            this._blankEmailBySlot.set(slot, user.ID);
            this._blankEmailUserIDsCache = null;
        }
        const idKey = UserIDKey(user?.ID);
        if (idKey && !this._byID.has(idKey)) {
            this._byID.set(idKey, slot);
        }
    }

    private removeEmailSlot(emailKey: string, slot: number): boolean {
        const slots = this._byEmail.get(emailKey);
        const at = slots ? slots.indexOf(slot) : -1;
        if (!slots || at < 0) {
            return false;
        }
        if (slots.length === 1) {
            this._byEmail.delete(emailKey);
        } else {
            slots.splice(at, 1);
        }
        return true;
    }

    private insertEmailSlot(emailKey: string, slot: number): boolean {
        const slots = this._byEmail.get(emailKey);
        if (!slots) {
            this._byEmail.set(emailKey, [slot]);
            return true;
        }
        // Lookups answer in array order, so keep slot lists ascending.
        let at = slots.length;
        while (at > 0 && slots[at - 1] > slot) {
            at--;
        }
        if (at > 0 && slots[at - 1] === slot) {
            return false;
        }
        slots.splice(at, 0, slot);
        return true;
    }

    private updateBlankEmailSlot(slot: number, emailKey: string, userID: string | null | undefined): void {
        if (!emailKey && typeof userID === 'string' && userID.length > 0) {
            this._blankEmailBySlot.set(slot, userID);
        } else {
            this._blankEmailBySlot.delete(slot);
        }
        this._blankEmailUserIDsCache = null;
    }
}
