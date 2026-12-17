import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DatabaseProviderBase, UserInfo } from '@memberjunction/core';
import { UserCache } from '../UserCache.js';

/**
 * MJ-125: keyed user lookups (`UsersByEmail`, `UserByEmail`, `UserByID`, `GetSystemUser`,
 * `NoteUserReplaced`, `NoteUsersChanged`, `BlankEmailUserIDs`) backed by `UserCacheIndex` over the
 * live array.
 *
 * When the index matches the array's reference, length, and version, a miss is trusted and returns
 * nothing without scanning. Mutators that overwrite slots or splice must call `NoteUserReplaced` or
 * `NoteUsersChanged` (appending via `push` is detected via length); a stale indexed slot triggers a
 * scan and rebuild, and `FindUser` still falls back to the database on a miss. On `next`,
 * `UsersByEmail` returns ID-sorted results.
 */
function makeUser(id: string, email: string): UserInfo {
    return new UserInfo(null, { ID: id, Email: email, Name: email, UserRoles: [] });
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const E = '55555555-5555-4555-8555-555555555555';

const cache = UserCache.Instance;
const scanByEmail = (email: string): UserInfo[] =>
    cache.Users
        .filter((u) => u.Email?.trim().toLowerCase() === email.trim().toLowerCase())
        .sort((a, b) => a.ID.localeCompare(b.ID));
const scanByID = (id: string): UserInfo | undefined =>
    cache.Users.find((u) => u.ID.trim().toLowerCase() === id.trim().toLowerCase());

/** Refreshes `cache` from a mutable in-memory table so `FindUser` can query it as the database authority. */
async function refreshWithFakeDb(initial: UserInfo[] = cache.Users): Promise<UserInfo[]> {
    const dbRows = initial.map((u) => makeUser(u.ID, u.Email));
    const provider = {
        MJCoreSchemaName: '__mj',
        Entities: [],
        TransactionDepth: 0,
        LocalStorageProvider: {
            SharedAcrossProcesses: false,
            IsPubSubEnabled: false,
            SetItem: async (): Promise<void> => undefined,
        },
        EntityByName: (): undefined => undefined,
        QuoteIdentifier: (name: string): string => `[${name}]`,
        QuoteSchemaAndView: (schema: string, view: string): string => `[${schema}].[${view}]`,
        ExecuteSQL: async (sql: string): Promise<Array<Record<string, unknown>>> => {
            if (sql.includes('UNION ALL')) {
                return [
                    { Scope: 'users', RowCount: dbRows.length, MaxUpdatedAt: null },
                    { Scope: 'roles', RowCount: 0, MaxUpdatedAt: null },
                ];
            }
            if (sql.includes('vwUserRoles')) {
                return [];
            }
            const where = sql.split(' WHERE ')[1];
            if (!where) {
                return dbRows.map((u) => ({ ID: u.ID, Email: u.Email, Name: u.Name, UserRoles: [] }));
            }
            const quoted = [...where.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'").toLowerCase());
            const byEmail = where.includes('Email');
            return dbRows
                .filter((u) => quoted.includes((byEmail ? u.Email : u.ID).trim().toLowerCase()))
                .map((u) => ({ ID: u.ID, Email: u.Email, Name: u.Name, UserRoles: [] }));
        },
    } as unknown as DatabaseProviderBase; // test double: only the DatabaseProviderBase members UserCache reads
    await cache.Refresh(provider);
    return dbRows;
}

let original: UserInfo[] = [];
beforeEach(() => {
    original = cache.Users;
    cache.SetUsers([makeUser(A, 'ada@example.org'), makeUser(B, 'Grace@Example.org'), makeUser(C, ' linus@example.org ')]);
});
afterEach(() => {
    cache.Dispose();
    cache.SetUsers(original);
    vi.restoreAllMocks();
});

describe('UserCache.UsersByEmail (MJ-125)', () => {
    it('matches the scan: case-insensitive, trimmed on both sides', () => {
        for (const email of ['ada@example.org', 'ADA@EXAMPLE.ORG', '  grace@example.org ', 'linus@example.org']) {
            expect(cache.UsersByEmail(email)).toEqual(scanByEmail(email));
            expect(cache.UsersByEmail(email)).toHaveLength(1);
        }
    });

    it('returns nothing for an unknown, empty or missing e-mail', () => {
        expect(cache.UsersByEmail('nobody@example.org')).toEqual([]);
        expect(cache.UsersByEmail('   ')).toEqual([]);
        expect(cache.UsersByEmail(null)).toEqual([]);
        expect(cache.UsersByEmail(undefined)).toEqual([]);
    });

    it('UsersByEmail and UserByID accept null and undefined', () => {
        expect(cache.UsersByEmail(null)).toEqual([]);
        expect(cache.UsersByEmail(undefined)).toEqual([]);
        expect(cache.UserByID(null)).toBeUndefined();
        expect(cache.UserByID(undefined)).toBeUndefined();
    });

    it('returns every user sharing an e-mail, ID-sorted, as a mutable copy', () => {
        cache.SetUsers([makeUser(D, 'ADA@example.org'), makeUser(A, 'ada@example.org')]);
        const hits = cache.UsersByEmail('ada@example.org');
        expect(hits.map((u) => u.ID)).toEqual([A, D]);
        expect(hits).toEqual(scanByEmail('ada@example.org'));

        // Mutating the returned array must not affect subsequent lookups
        hits.reverse();
        expect(cache.UsersByEmail('ada@example.org').map((u) => u.ID)).toEqual([A, D]);
    });

    it('sees a user pushed onto the live array after the index was built', () => {
        expect(cache.UsersByEmail('new@example.org')).toEqual([]); // builds the index
        cache.Users.push(makeUser(D, 'new@example.org'));
        expect(cache.UsersByEmail('new@example.org').map((u) => u.ID)).toEqual([D]);
    });

    it('follows an in-place replacement that changes the e-mail, with NoteUsersChanged', () => {
        expect(cache.UsersByEmail('ada@example.org')).toHaveLength(1); // builds the index
        cache.Users[0] = makeUser(A, 'ada.renamed@example.org');
        cache.NoteUsersChanged();
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]);
        expect(cache.UsersByEmail('ada.renamed@example.org').map((u) => u.ID)).toEqual([A]);
    });

    it('an unreported in-place replacement that changes the e-mail: trusted miss skips scan, stale old key triggers rebuild, and FindUser reads the DB', async () => {
        const dbRows = await refreshWithFakeDb();
        expect(cache.UsersByEmail('ada@example.org')).toHaveLength(1); // builds the index
        dbRows[0] = makeUser(A, 'ada.renamed@example.org');
        cache.Users[0] = makeUser(A, 'ada.renamed@example.org'); // same length, no notice
        expect(cache.UsersByEmail('ada.renamed@example.org')).toEqual([]); // trusted miss: unreported write is not indexed
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]); // stale slot is re-checked, never returned, and triggers rebuild
        expect(cache.UsersByEmail('ada.renamed@example.org').map((u) => u.ID)).toEqual([A]);

        // Before any stale-slot lookup rebuilds the index, FindUser still reads the database as the authority.
        dbRows[0] = makeUser(A, 'ada.db@example.org');
        cache.Users[0] = makeUser(A, 'ada.db@example.org');
        expect(cache.UsersByEmail('ada.db@example.org')).toEqual([]);
        expect((await cache.FindUser({ Email: 'ada.db@example.org' }))?.ID).toBe(A);
    });

    it('when a writer replaces a user in place and checks the old address first without NoteUsersChanged, it finds nothing then rebuilds, and FindUser still reads the DB', async () => {
        const dbRows = await refreshWithFakeDb();
        expect(cache.UsersByEmail('ada@example.org')).toHaveLength(1); // builds the index
        cache.Users[0] = makeUser(A, 'ada.renamed@example.org'); // same length, no notice
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]); // stale slot is re-checked, never returned
        expect(cache.UsersByEmail('ada.renamed@example.org').map((u) => u.ID)).toEqual([A]);

        dbRows[0] = makeUser(A, 'ada.authority@example.org');
        cache.Users[0] = makeUser(A, 'ada.authority@example.org');
        expect((await cache.FindUser({ Email: 'ada.authority@example.org' }))?.ID).toBe(A);
    });

    it('when slots move without a length change and without NoteUsersChanged, a stale-slot lookup rebuilds and FindUser still reads the DB', async () => {
        const dbRows = await refreshWithFakeDb();
        expect(cache.UsersByEmail('grace@example.org')).toHaveLength(1); // builds the index
        dbRows.splice(0, 1);
        dbRows.push(makeUser(D, 'dora@example.org'));
        cache.Users.splice(0, 1); // removes Ada: Grace and Linus move down one slot
        cache.Users.push(makeUser(D, 'dora@example.org')); // length is back to 3
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]); // stale slot 0 detects shift and marks for rebuild
        for (const email of ['ada@example.org', 'grace@example.org', 'linus@example.org', 'dora@example.org']) {
            expect(cache.UsersByEmail(email)).toEqual(scanByEmail(email));
        }

        // Before any stale-slot lookup triggers a rebuild, FindUser still resolves the new user from the DB.
        dbRows.splice(0, 1);
        dbRows.push(makeUser(E, 'eve@example.org'));
        cache.Users.splice(0, 1);
        cache.Users.push(makeUser(E, 'eve@example.org'));
        expect(cache.UsersByEmail('eve@example.org')).toEqual([]);
        expect((await cache.FindUser({ Email: 'eve@example.org' }))?.ID).toBe(E);
    });

    it('follows moved slots without a length change when NoteUsersChanged is called', () => {
        expect(cache.UsersByEmail('grace@example.org')).toHaveLength(1); // builds the index
        cache.Users.splice(0, 1);
        cache.Users.push(makeUser(D, 'dora@example.org')); // same length, slots moved
        cache.NoteUsersChanged();
        expect(cache.UsersByEmail('dora@example.org').map((u) => u.ID)).toEqual([D]);
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]);
        expect(cache.UsersByEmail('grace@example.org').map((u) => u.ID)).toEqual([B]);
    });

    it('returns the replacement object, not the one that was cached when the index was built', () => {
        expect(cache.UsersByEmail('ada@example.org')).toHaveLength(1);
        const fresh = makeUser(A, 'ada@example.org');
        cache.Users[0] = fresh; // same e-mail, new object (a per-user reload after a role change)
        expect(cache.UsersByEmail('ada@example.org')[0]).toBe(fresh);
    });

    it('rebuilds when the array is replaced', () => {
        expect(cache.UsersByEmail('ada@example.org')).toHaveLength(1);
        cache.SetUsers([makeUser(D, 'dora@example.org')]);
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]);
        expect(cache.UsersByEmail('dora@example.org').map((u) => u.ID)).toEqual([D]);
    });

    it('does not scan the array on a repeat hit', () => {
        expect(cache.UsersByEmail('grace@example.org')).toHaveLength(1); // builds the index
        const filter = vi.spyOn(cache.Users, 'filter');
        expect(cache.UsersByEmail('grace@example.org')).toHaveLength(1);
        expect(filter).not.toHaveBeenCalled();
    });

    it('UserByEmail and BlankEmailUserIDs answer as before', () => {
        const blank1 = makeUser(C, '   ');
        const blank2 = makeUser(D, '');
        const dupLater = makeUser(B, 'dup@example.org');
        const dupEarlier = makeUser(A, 'DUP@Example.org');
        cache.SetUsers([dupLater, blank1, dupEarlier, blank2]);

        expect(cache.UserByEmail('dup@example.org')).toBe(dupEarlier);
        expect(cache.UserByEmail('  DUP@example.org ')).toBe(dupEarlier);
        expect(cache.UserByEmail('nobody@example.org')).toBeUndefined();
        expect(cache.UserByEmail('')).toBeUndefined();
        expect(cache.BlankEmailUserIDs).toEqual([C, D]);
    });
});

describe('UserCache.UserByID (MJ-125)', () => {
    it('matches the scan, case-insensitively', () => {
        expect(cache.UserByID(B)).toBe(scanByID(B));
        expect(cache.UserByID(B.toUpperCase())).toBe(scanByID(B));
        expect(cache.UserByID(` ${C} `)).toBe(scanByID(C));
    });

    it('returns undefined for an unknown, empty or missing ID', () => {
        expect(cache.UserByID(D)).toBeUndefined();
        expect(cache.UserByID('')).toBeUndefined();
        expect(cache.UserByID(null)).toBeUndefined();
        expect(cache.UserByID(undefined)).toBeUndefined();
    });

    it('returns the first of two entries with the same ID, as find does', () => {
        const duplicate = makeUser(A, 'ada.second@example.org');
        cache.Users.push(duplicate);
        expect(cache.UserByID(A)).toBe(cache.Users[0]);
    });

    it('after an unannounced in-place replacement and removal, a stale ID lookup rebuilds and FindUser still reads the DB', async () => {
        const dbRows = await refreshWithFakeDb();
        expect(cache.UserByID(A)).toBe(cache.Users[0]); // builds the index
        const fresh = makeUser(A, 'ada@example.org');
        cache.Users[0] = fresh;
        expect(cache.UserByID(A)).toBe(fresh);
        dbRows.splice(0, 1);
        dbRows.push(makeUser(D, 'dora@example.org'));
        cache.Users.splice(0, 1); // Ada removed; Grace now sits in slot 0
        cache.Users.push(makeUser(D, 'dora@example.org'));
        expect(cache.UserByID(A)).toBeUndefined(); // stale slot 0 detects removal and triggers rebuild
        expect(cache.UserByID(B)).toBe(scanByID(B));
        expect(cache.UserByID(D)).toBe(scanByID(D));

        // Before a stale slot triggers rebuild, FindUser still resolves the new user from the DB.
        dbRows.splice(0, 1);
        dbRows.push(makeUser(E, 'eve@example.org'));
        cache.Users.splice(0, 1);
        cache.Users.push(makeUser(E, 'eve@example.org'));
        expect(cache.UserByID(E)).toBeUndefined();
        expect((await cache.FindUser({ Email: 'eve@example.org' }))?.ID).toBe(E);
    });
});

describe('UserCache.GetSystemUser (MJ-125)', () => {
    const scanForSystemUser = (): UserInfo | undefined =>
        cache.Users.find((u) => u.ID.toLowerCase() === cache.SYSTEM_USER_ID.toLowerCase());

    it('returns the user the scan returns, wherever it sits and however its ID is cased', () => {
        expect(cache.GetSystemUser()).toBeUndefined(); // not cached yet
        const system = makeUser(cache.SYSTEM_USER_ID.toUpperCase(), 'system@example.org');
        cache.Users.push(system); // last in the array
        expect(scanForSystemUser()).toBe(system);
        expect(cache.GetSystemUser()).toBe(system);
    });

    it('does not scan the array once the index is built', () => {
        const system = makeUser(cache.SYSTEM_USER_ID, 'system@example.org');
        cache.Users.push(system);
        expect(cache.UserByID(cache.SYSTEM_USER_ID)).toBe(system); // builds the index
        const find = vi.spyOn(cache.Users, 'find');
        expect(cache.GetSystemUser()).toBe(system);
        expect(find).not.toHaveBeenCalled();
    });

    it('follows the system user through an in-place replacement and a replaced array', () => {
        cache.Users.push(makeUser(cache.SYSTEM_USER_ID, 'system@example.org'));
        expect(cache.GetSystemUser()).toBe(scanForSystemUser()); // builds the index
        const reloaded = makeUser(cache.SYSTEM_USER_ID, 'system@example.org');
        cache.Users[cache.Users.length - 1] = reloaded; // a per-user reload, not reported
        expect(cache.GetSystemUser()).toBe(reloaded);
        const moved = makeUser(cache.SYSTEM_USER_ID, 'system@example.org');
        cache.SetUsers([moved, makeUser(A, 'ada@example.org')]);
        expect(cache.GetSystemUser()).toBe(moved);
        cache.SetUsers([makeUser(A, 'ada@example.org')]);
        expect(cache.GetSystemUser()).toBeUndefined();
    });
});

/**
 * `NoteUsersChanged` makes the next lookup rebuild the index: a pass over every cached user.
 * `NoteUserReplaced` corrects one slot instead. Building the index reads every cached user's e-mail,
 * so these specs count those reads: a count far below the number of cached users is "the index was
 * not rebuilt".
 */
describe('UserCache.NoteUserReplaced (MJ-125)', () => {
    const CROWD = 200;
    const crowdID = (i: number): string => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    let emailReads = 0;

    function counted(id: string, email: string): UserInfo {
        const u = new UserInfo(null, { ID: id, Name: email, UserRoles: [] });
        Object.defineProperty(u, 'Email', {
            enumerable: true,
            configurable: true,
            get: (): string => {
                emailReads += 1;
                return email;
            },
        });
        return u;
    }

    function crowdWithCountedEmails(count: number): UserInfo[] {
        return Array.from({ length: count }, (_, i) => counted(crowdID(i), `user${i}@example.org`));
    }

    /** Replaces the entry in `slot` and reports it, as a per-user reload does. */
    function replace(slot: number, id: string, email: string): UserInfo {
        const previous = cache.Users[slot];
        const fresh = counted(id, email);
        cache.Users[slot] = fresh;
        cache.NoteUserReplaced(slot, previous);
        return fresh;
    }

    const expectLookupsMatchScans = (emails: string[], ids: string[]): void => {
        for (const email of emails) expect(cache.UsersByEmail(email)).toEqual(scanByEmail(email));
        for (const id of ids) expect(cache.UserByID(id)).toBe(scanByID(id));
    };

    beforeEach(() => {
        cache.SetUsers(crowdWithCountedEmails(CROWD));
        expect(cache.UsersByEmail('user0@example.org')).toHaveLength(1); // builds the index
        emailReads = 0;
    });

    it('a repeat hit does not scan (reads only the target user)', () => {
        expect(cache.UsersByEmail('user42@example.org')).toEqual([cache.Users[42]]);
        expect(emailReads).toBeLessThan(10);
    });

    it('a user appended after the index was built is found without a rebuild', () => {
        const appended = counted(D, 'dora@example.org');
        cache.Users.push(appended);
        expect(cache.UsersByEmail('dora@example.org')).toEqual([appended]);
        expect(cache.UserByID(D)).toBe(appended);
        expect(emailReads).toBeLessThan(10); // only the new tail entry was read, not all 200
    });

    it('AddOrUpdateUser of a known user does not rebuild the index', () => {
        const LARGE_CROWD = 1000;
        cache.SetUsers(crowdWithCountedEmails(LARGE_CROWD));
        expect(cache.UsersByEmail('user0@example.org')).toHaveLength(1); // builds the index
        emailReads = 0;

        const updated = counted(crowdID(500), 'updated500@example.org');
        cache.AddOrUpdateUser(updated);

        expect(cache.UsersByEmail('updated500@example.org')).toEqual([updated]);
        expect(cache.UsersByEmail('user499@example.org')).toEqual([cache.Users[499]]);
        expect(cache.UserByID(crowdID(500))).toBe(updated);
        expect(emailReads).toBeLessThan(10); // a rebuild reads all 1,000
        expect(cache.UsersByEmail('user500@example.org')).toEqual([]); // the old address stops matching
    });

    it('moves a changed e-mail to its new key without reading the other cached users', () => {
        const fresh = replace(7, crowdID(7), 'renamed@example.org');
        expect(cache.UsersByEmail('renamed@example.org')).toEqual([fresh]);
        expect(cache.UserByID(crowdID(7))).toBe(fresh);
        expect(cache.UsersByEmail('user8@example.org')).toEqual([cache.Users[8]]);
        expect(emailReads).toBeLessThan(10); // a rebuild reads all 200
        expect(cache.UsersByEmail('user7@example.org')).toEqual([]); // the old address stops matching
    });

    it('trusts the miss after NoteUserReplaced removes the old key without scanning, until NoteUsersChanged is called', () => {
        replace(7, crowdID(7), 'renamed@example.org'); // no slot holds user7@ now
        cache.Users[8] = counted(crowdID(8), 'user7@example.org'); // replaced in place, same length, not reported
        emailReads = 0;
        expect(cache.UsersByEmail('user7@example.org')).toEqual([]); // trusted miss: zero reads
        expect(emailReads).toBe(0);
        cache.NoteUsersChanged();
        expect(cache.UsersByEmail('user7@example.org').map((u) => u.ID)).toEqual([crowdID(8)]);
    });

    it('leaves the index alone when the e-mail did not change, and lookups return the replacement', () => {
        const fresh = replace(4, crowdID(4), ' USER4@example.org');
        expect(cache.UsersByEmail('user4@example.org')).toEqual([fresh]);
        expect(cache.UserByID(crowdID(4))).toBe(fresh);
        expect(emailReads).toBeLessThan(10);
    });

    it('keeps ID order among users that end up sharing an e-mail', () => {
        replace(9, crowdID(9), 'shared@example.org');
        replace(2, crowdID(2), 'shared@example.org');
        replace(5, crowdID(5), ' Shared@Example.org');
        expect(emailReads).toBeLessThan(20);
        expect(cache.UsersByEmail('shared@example.org').map((u) => u.ID)).toEqual([crowdID(2), crowdID(5), crowdID(9)]);
        expectLookupsMatchScans(
            ['shared@example.org', 'user2@example.org', 'user5@example.org', 'user9@example.org'],
            [crowdID(2), crowdID(5), crowdID(9)],
        );
    });

    it('takes only the replaced slot out of an e-mail another user still has', () => {
        cache.Users.push(counted(D, 'user3@example.org')); // shares slot 3's address
        expect(cache.UsersByEmail('user3@example.org')).toHaveLength(2); // indexes the new entry
        emailReads = 0;
        replace(3, crowdID(3), 'solo@example.org');
        expect(cache.UsersByEmail('user3@example.org').map((u) => u.ID)).toEqual([D]);
        expect(cache.UsersByEmail('solo@example.org').map((u) => u.ID)).toEqual([crowdID(3)]);
        expect(emailReads).toBeLessThan(10);
    });

    it('handles an entry that was appended after the index was built', () => {
        cache.Users.push(counted(D, 'dora@example.org')); // not indexed yet
        const fresh = replace(CROWD, D, 'dora.renamed@example.org');
        expect(cache.UsersByEmail('dora.renamed@example.org')).toEqual([fresh]);
        expect(cache.UserByID(D)).toBe(fresh);
        expect(cache.UsersByEmail('dora@example.org')).toEqual([]);
    });

    it('gives an e-mail to a user that had none, and takes it away again', () => {
        const blank = replace(6, crowdID(6), '   ');
        expect(cache.UserByID(crowdID(6))).toBe(blank);
        expect(cache.BlankEmailUserIDs).toEqual([crowdID(6)]);
        const named = replace(6, crowdID(6), 'six@example.org');
        expect(cache.UsersByEmail('six@example.org')).toEqual([named]);
        expect(cache.BlankEmailUserIDs).toEqual([]);
        expect(emailReads).toBeLessThan(20);
        expect(cache.UsersByEmail('user6@example.org')).toEqual([]);
    });

    it('stays correct when the slot now holds a different user', () => {
        replace(1, D, 'dora@example.org');
        expectLookupsMatchScans(['dora@example.org', 'user1@example.org', 'user2@example.org'], [D, crowdID(1), crowdID(2)]);
        expect(cache.UserByID(crowdID(1))).toBeUndefined();
    });

    it('stays correct when the caller does not say what was there, or names a slot outside the array', () => {
        cache.Users[1] = counted(crowdID(1), 'first@example.org');
        cache.NoteUserReplaced(1, undefined);
        expectLookupsMatchScans(['first@example.org', 'user1@example.org'], [crowdID(1)]);
        const previous = cache.Users[2];
        cache.Users[2] = counted(crowdID(2), 'second@example.org');
        cache.NoteUserReplaced(CROWD + 50, previous);
        expectLookupsMatchScans(['second@example.org', 'user2@example.org'], [crowdID(2)]);
    });

    it('stays correct after an earlier replacement nobody reported', () => {
        cache.Users[1] = counted(crowdID(1), 'unreported@example.org'); // the index still files slot 1 under user1@
        replace(1, crowdID(1), 'reported@example.org');
        expectLookupsMatchScans(['reported@example.org', 'unreported@example.org', 'user1@example.org'], [crowdID(1)]);
        expect(cache.UsersByEmail('reported@example.org')).toHaveLength(1);
    });

    it('stays correct for the later of two entries with the same ID', () => {
        cache.Users.push(counted(crowdID(3), 'user3@example.org')); // a second copy of slot 3's user
        expect(cache.UsersByEmail('user3@example.org')).toHaveLength(2);
        replace(CROWD, crowdID(3), 'copy@example.org');
        expect(cache.UserByID(crowdID(3))).toBe(cache.Users[3]); // still the first, as find answers
        expectLookupsMatchScans(['copy@example.org', 'user3@example.org'], [crowdID(3)]);
    });
});
