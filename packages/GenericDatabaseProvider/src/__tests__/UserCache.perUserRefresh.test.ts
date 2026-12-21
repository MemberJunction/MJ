import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, LocalCacheManager, RLSSessionContext, UserInfo, type CacheChangedEvent } from '@memberjunction/core';
import { MJEventType, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '../UserCache.js';
import { SystemUserID } from '../systemUser.js';

/**
 * MJ-126: per-user reload, peer messages that carry user IDs, own changes announced once.
 *
 * Ported from AGU's `userCachePerUserRefresh.test.ts` (harness included). Where this release deliberately
 * differs from the AGU 6.2.2 patch, the cases follow the plan:
 * - a stamp notice runs the exact delta check (`RefreshIfChangedInDatabase`), not a full reload;
 * - the staleness check reads the rows changed since its watermark (minus a lookback) instead of adopting a
 *   stamp when local counts and the newest timestamp match;
 * - a publish counts as delivered only when more processes than this one's own subscription received it;
 * - `UserCache.AlsoWriteStamp` (default true) writes the stamp in addition to a delivered message.
 *
 * Everything runs against an in-memory stand-in for the two views, and counts the unfiltered reads: "no full
 * reload" below always means "no `SELECT *` without a `WHERE` reached the database".
 */
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const E_UPPER = 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE';
const MEMBER_ROLE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STAFF_ROLE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADMIN_ROLE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CHANNEL = 'mj-user-cache-users-changed';
const STAMP_KEY = '__MJ_UserCache_Stamp__';
/** Rows are written a minute apart, so the 15 s staleness lookback reaches only the newest row of a burst. */
const TICK_MS = 60_000;

interface UserRow { ID: string; Email: string; Name: string; Type: string; IsActive: boolean; __mj_UpdatedAt: Date }
interface RoleRow { ID: string; UserID: string; RoleID: string; Role: string; __mj_UpdatedAt: Date }
interface RoleDefinitionRow { ID: string; Name: string; __mj_UpdatedAt: Date }
type Row = Record<string, string | number | boolean | Date | null | string[] | Record<string, string>>;

/** The two views, and every statement run against them. */
class FakeDatabase {
    Users = new Map<string, UserRow>();
    Roles: RoleRow[] = [];
    /** `vwRoles`: the role definitions. Admin is held by nobody, so this count never equals the user-role count. */
    RoleDefinitions = new Map<string, RoleDefinitionRow>();
    Statements: string[] = [];
    FailFilteredUserReads = 0;
    FailFullUserReads = 0;
    FailStampReads = 0;
    /** Unfiltered user reads that resolve to nothing, as a provider whose read failed without throwing does. */
    EmptyFullUserReads = 0;
    /** Runs once, right after the next stamp read: a write that commits between the stamp and the delta read. */
    AfterNextStampRead: (() => void) | null = null;
    /** While set, an unfiltered user read returns what the table held when it was issued, but only once this settles. */
    HoldFullUserRead: Promise<void> | null = null;
    /** While set, an unfiltered `vwUserRoles` read returns what the table held when it was issued, but only once this settles. */
    HoldFullRoleRead: Promise<void> | null = null;
    /** One-shot: the next filtered `vwUserRoles` read is taken when issued and delivered once this settles. */
    HoldNextFilteredRoleRead: Promise<void> | null = null;
    /** Set when a read is being held by {@link HoldNextFilteredRoleRead}. */
    FilteredRoleReadHeld = false;
    private clock = Date.UTC(2026, 11, 1);
    private roleSeq = 0;

    constructor() {
        const seeded = new Date(this.clock);
        for (const [id, name] of [[MEMBER_ROLE, 'Member'], [STAFF_ROLE, 'Staff'], [ADMIN_ROLE, 'Admin']] as const) {
            this.RoleDefinitions.set(id, { ID: id, Name: name, __mj_UpdatedAt: seeded });
        }
    }

    Tick(): Date { this.clock += TICK_MS; return new Date(this.clock); }
    PutUser(id: string, email: string, isActive = true): void {
        this.PutUserAt(id, email, isActive, this.Tick());
    }
    PutUserAt(id: string, email: string, isActive: boolean, at: Date): void {
        this.Users.set(id.toLowerCase(), { ID: id, Email: email, Name: email, Type: 'User', IsActive: isActive, __mj_UpdatedAt: at });
    }
    DeleteUser(id: string): void { this.Users.delete(id.toLowerCase()); }
    Grant(userID: string, roleID: string, role: string): void {
        this.roleSeq += 1;
        this.Roles.push({ ID: `00000000-0000-4000-8000-${String(this.roleSeq).padStart(12, '0')}`, UserID: userID, RoleID: roleID, Role: role, __mj_UpdatedAt: this.Tick() });
    }
    Revoke(userID: string, roleID: string): void {
        this.Roles = this.Roles.filter((r) => !(r.UserID === userID && r.RoleID === roleID));
    }
    /** Renames a role at `at`: `vwRoles` gets the new time; `vwUserRoles` shows the new label with its rows' times unchanged (a join). */
    RenameRoleAt(roleID: string, name: string, at: Date): void {
        this.RoleDefinitions.set(roleID, { ID: roleID, Name: name, __mj_UpdatedAt: at });
        for (const row of this.Roles) if (row.RoleID === roleID) row.Role = name;
    }
    RenameRole(roleID: string, name: string): void { this.RenameRoleAt(roleID, name, this.Tick()); }
    /** Deletes a role and every assignment of it. */
    DeleteRole(roleID: string): void {
        this.RoleDefinitions.delete(roleID);
        this.Roles = this.Roles.filter((r) => r.RoleID !== roleID);
    }
    get Newest(): Date | null {
        const all: ReadonlyArray<{ __mj_UpdatedAt: Date }> = [...this.Users.values(), ...this.Roles];
        return all.reduce<Date | null>((m, r) => (m === null || r.__mj_UpdatedAt > m ? r.__mj_UpdatedAt : m), null);
    }
    get FullUserReads(): number { return this.Statements.filter((s) => /^SELECT \* FROM .*vwUsers\]?$/.test(s)).length; }
    get FullRoleReads(): number { return this.Statements.filter((s) => /^SELECT \* FROM .*vwUserRoles\]?$/.test(s)).length; }
    get FilteredUserReads(): string[] { return this.Statements.filter((s) => /^SELECT \* FROM .*vwUsers\]? WHERE /.test(s)); }
    get DeltaReads(): string[] { return this.Statements.filter((s) => s.includes('>=')); }

    Execute(sql: string): Row[] | undefined {
        this.Statements.push(sql);
        if (sql.includes('>=')) return this.changedSince(sql);
        if (sql.includes('UNION ALL')) {
            const rows = this.stamp();
            const after = this.AfterNextStampRead;
            this.AfterNextStampRead = null;
            after?.();
            return rows;
        }
        const quoted = [...sql.matchAll(/'([^']*)'/g)].map((m) => m[1].toLowerCase());
        if (sql.includes('vwUserRoles')) {
            const rows = sql.includes(' WHERE ') ? this.Roles.filter((r) => quoted.includes(r.UserID.toLowerCase())) : this.Roles;
            return rows.map((r) => ({ ...r }));
        }
        if (!sql.includes(' WHERE ')) {
            if (this.FailFullUserReads > 0) { this.FailFullUserReads -= 1; throw new Error('full read failed'); }
            if (this.EmptyFullUserReads > 0) { this.EmptyFullUserReads -= 1; return undefined; }
            return [...this.Users.values()].map((u) => ({ ...u }));
        }
        if (this.FailFilteredUserReads > 0) { this.FailFilteredUserReads -= 1; throw new Error('read failed'); }
        const byEmail = sql.includes('Email');
        return [...this.Users.values()].filter((u) => quoted.includes((byEmail ? u.Email : u.ID).toLowerCase())).map((u) => ({ ...u }));
    }

    private stamp(): Row[] {
        if (this.FailStampReads > 0) { this.FailStampReads -= 1; throw new Error('stamp read failed'); }
        const newest = (rows: ReadonlyArray<{ __mj_UpdatedAt: Date }>): Date | null => rows.reduce<Date | null>((m, r) => (m === null || r.__mj_UpdatedAt > m ? r.__mj_UpdatedAt : m), null);
        return [
            { Scope: 'users', RowCount: this.Users.size, MaxUpdatedAt: newest([...this.Users.values()]) },
            { Scope: 'roles', RowCount: this.Roles.length, MaxUpdatedAt: newest(this.Roles) },
            { Scope: 'roledefs', RowCount: this.RoleDefinitions.size, MaxUpdatedAt: newest([...this.RoleDefinitions.values()]) },
        ];
    }

    /** The delta read: every user and role row stamped at or after the literal in the statement. */
    private changedSince(sql: string): Row[] {
        const literal = /'(\d{4}-[^']*)'/.exec(sql)?.[1] ?? '';
        const since = new Date(literal);
        if (Number.isNaN(since.getTime())) throw new Error(`bad watermark literal: ${literal}`);
        return [
            ...[...this.Users.values()].filter((u) => u.__mj_UpdatedAt >= since).map((u) => ({ Scope: 'users', ID: u.ID })),
            ...this.Roles.filter((r) => r.__mj_UpdatedAt >= since).map((r) => ({ Scope: 'roles', ID: r.UserID })),
            ...(sql.includes('vwRoles') ? [...this.RoleDefinitions.values()].filter((r) => r.__mj_UpdatedAt > since).map((r) => ({ Scope: 'roledefs', ID: r.ID })) : []),
        ];
    }
}

type PublishMode = 'ok' | 'throw' | 'hang' | 'zero';

/** The shared store as `UserCache` uses it: the stamp write, and the message channel. */
class FakeSharedStore {
    SharedAcrossProcesses = true;
    IsPubSubEnabled = true;
    Published: Array<{ Channel: string; Payload: string; StatementsBefore: number }> = [];
    StampWrites = 0;
    PublishMode: PublishMode = 'ok';
    /** Other processes subscribed to the channel; PUBLISH counts them plus this process's own subscriber. */
    PeerSubscribers = 1;
    FailSubscribe = 0;
    SubscribeCalls = 0;
    Handlers = new Map<string, (message: string) => void | Promise<void>>();
    async SetItem(key: string): Promise<void> { if (key === STAMP_KEY) this.StampWrites += 1; }
    async PublishMessageAndWait(channel: string, payload: string): Promise<number> {
        if (this.PublishMode === 'throw') throw new Error('bus down');
        if (this.PublishMode === 'hang') return new Promise<number>(() => undefined);
        if (this.PublishMode === 'zero') return 0; // Redis unreachable: RedisLocalStorageProvider answers 0 without throwing
        this.Published.push({ Channel: channel, Payload: payload, StatementsBefore: db.Statements.length });
        return this.Handlers.size + this.PeerSubscribers;
    }
    async SubscribeToChannel(channel: string, handler: (message: string) => void | Promise<void>): Promise<() => void> {
        this.SubscribeCalls += 1;
        if (this.FailSubscribe > 0) { this.FailSubscribe -= 1; throw new Error('Redis is unreachable'); }
        this.Handlers.set(channel, handler);
        return () => { this.Handlers.delete(channel); };
    }
    Deliver(payload: Row): void { this.DeliverRaw(JSON.stringify(payload)); }
    DeliverRaw(message: string): void { void this.Handlers.get(CHANNEL)?.(message); }
}

let db: FakeDatabase;
let store: FakeSharedStore;
/** Every statement with the user it was run as, and the user RLSSessionContext.RunWithUser had stamped then. */
let sqlCalls: Array<{ Sql: string; ContextUser: UserInfo | undefined; Ambient: UserInfo | null | undefined }> = [];
/** The users of the RunWithUser calls in progress, innermost last (filled only by the RLS case's spy). */
const ambientUsers: Array<UserInfo | null> = [];
const cache = UserCache.Instance;
type RefreshProvider = Parameters<UserCache['Refresh']>[0];

function fakeProvider(options?: { untrusted?: boolean }): RefreshProvider {
    const provider = {
        MJCoreSchemaName: '__mj',
        Entities: [],
        TransactionDepth: 0,
        LocalStorageProvider: store,
        EntityByName: (name: string): { SchemaName: string; BaseView: string; TrustServerCacheCompletely: boolean } | undefined =>
            options?.untrusted && name === 'MJ: Users'
                ? { SchemaName: '__mj', BaseView: 'vwUsers', TrustServerCacheCompletely: false }
                : undefined,
        QuoteIdentifier: (name: string): string => `[${name}]`,
        QuoteSchemaAndView: (schema: string, view: string): string => `[${schema}].[${view}]`,
        ExecuteSQL: async (sql: string, _params?: unknown[], _options?: object, contextUser?: UserInfo): Promise<Row[] | undefined> => {
            sqlCalls.push({ Sql: sql, ContextUser: contextUser, Ambient: ambientUsers.at(-1) });
            const rows = db.Execute(sql); // the snapshot is taken now
            if (db.HoldFullUserRead !== null && /vwUsers\]?$/.test(sql)) await db.HoldFullUserRead; // and delivered later, as a long read is
            if (db.HoldFullRoleRead !== null && /vwUserRoles\]?$/.test(sql)) await db.HoldFullRoleRead;
            const roleHold = db.HoldNextFilteredRoleRead;
            if (roleHold !== null && /vwUserRoles\]? WHERE /.test(sql)) {
                db.HoldNextFilteredRoleRead = null;
                db.FilteredRoleReadHeld = true;
                await roleHold;
            }
            return rows;
        },
    };
    return provider as unknown as RefreshProvider; // test double: the members UserCache reads (LoadUsers, viewFor, readDatabaseStamp, readChangedSince, publishStamp)
}

const roleNames = (u: UserInfo | undefined): string[] => (u?.UserRoles ?? []).map((r) => r.Role).sort();
const emails = (): string[] => cache.Users.map((u) => u.Email);
const publishedIDs = (i = 0): string[] => (JSON.parse(store.Published[i].Payload) as { UserIDs: string[] }).UserIDs;

/**
 * A writer with a commit hook, as `GenericDatabaseProvider`: work registered with a token inside the
 * transaction runs after the outermost commit and is dropped on rollback.
 */
class CommitHookWriter {
    TransactionDepth = 1;
    private tasks: Array<() => Promise<void>> = [];
    CapturePostCommitToken(): { Epoch: number | null; FrameIds: number[] } | undefined {
        return this.TransactionDepth > 0 ? { Epoch: 1, FrameIds: [1] } : undefined;
    }
    RunAfterCommit(task: () => Promise<void>): void { this.tasks.push(task); }
    get Queued(): number { return this.tasks.length; }
    async Commit(): Promise<void> {
        this.TransactionDepth = 0;
        for (const task of this.tasks.splice(0)) await task();
    }
    Rollback(): void {
        this.TransactionDepth = 0;
        this.tasks = [];
    }
}

/** Raises the event `BaseEntity.RaiseEvent` raises for a save or delete. */
function raise(entityName: string, type: 'save' | 'delete', fields: Row, extra: { OldValues?: Row; SaveSubType?: 'create' | 'update'; ChangedFieldNames?: string[]; Writer?: { TransactionDepth: number } | CommitHookWriter } = {}): void {
    const baseEntity = { EntityInfo: { Name: entityName }, GetAll: (): Row => ({ ...fields }), ProviderToUse: extra.Writer };
    MJGlobal.Instance.RaiseEvent({
        component: baseEntity as unknown as BaseEntity, // test double: the members handleEntityEvent reads
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: { type, baseEntity, payload: extra.OldValues ? { OldValues: extra.OldValues } : null, saveSubType: extra.SaveSubType, ChangedFieldNames: extra.ChangedFieldNames },
    });
}

function stampNotice(): void {
    const event: CacheChangedEvent = { CacheKey: STAMP_KEY, Category: 'default', Action: 'set', Timestamp: Date.now(), SourceServerId: 'another-process' };
    LocalCacheManager.Instance.DispatchCacheChange(event);
}

async function until(done: () => boolean, label: string): Promise<void> {
    for (let i = 0; i < 400; i++) {
        if (done()) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`timed out waiting for: ${label}`);
}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

const crowdID = (i: number): string => `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`;
/**
 * Adds `n` users, reloads, and from then on counts every read of a cached user's e-mail and ID. Building the keyed index
 * (MJ-125) reads each cached user's e-mail and ID once, so a count far below the number of cached users means a write or
 * lookup did not make the index rebuild or scan the array.
 */
async function crowdWithCountedEmails(n: number): Promise<{ Count: number; IDReads: number }> {
    for (let i = 0; i < n; i++) db.PutUser(crowdID(i), `user${i}@example.org`);
    await cache.RefreshNow();
    const reads = { Count: 0, IDReads: 0 };
    const live = cache.Users;
    for (let i = 0; i < live.length; i++) {
        live[i] = new Proxy(live[i], {
            get: (target, property): unknown => {
                if (property === 'Email') reads.Count += 1;
                if (property === 'ID') reads.IDReads += 1;
                return Reflect.get(target, property, target);
            },
        });
    }
    cache.NoteUsersChanged();
    expect(cache.UserByID(A)).toBe(live[0]); // builds the index over the counted entries
    reads.Count = 0;
    reads.IDReads = 0;
    db.Statements = [];
    return reads;
}

const original = {
    ChangeDebounceMs: UserCache.ChangeDebounceMs,
    PeerNoticeJitterMs: UserCache.PeerNoticeJitterMs,
    AlsoWriteStamp: UserCache.AlsoWriteStamp,
    UsersChangedPublishTimeoutMs: UserCache.UsersChangedPublishTimeoutMs,
};
let originalUsers: UserInfo[] = [];

beforeEach(async () => {
    UserCache.ChangeDebounceMs = 5;
    UserCache.PeerNoticeJitterMs = 0;
    UserCache.AlsoWriteStamp = false; // a fleet where every instance runs this release; the legacy stamp has its own cases
    UserCache.UsersChangedPublishTimeoutMs = original.UsersChangedPublishTimeoutMs;
    originalUsers = cache.Users;
    db = new FakeDatabase();
    store = new FakeSharedStore();
    sqlCalls = [];
    db.PutUser(A, 'ada@example.org');
    db.PutUser(B, 'grace@example.org');
    db.PutUser(C, 'linus@example.org');
    db.Grant(A, MEMBER_ROLE, 'Member');
    db.Grant(B, MEMBER_ROLE, 'Member');
    await cache.Refresh(fakeProvider());
    await until(() => store.Handlers.has(CHANNEL), 'channel subscription');
    db.Statements = [];
});
afterEach(async () => {
    await settle();
    cache.Dispose();
    cache.SetUsers(originalUsers);
});
afterAll(() => {
    UserCache.ChangeDebounceMs = original.ChangeDebounceMs;
    UserCache.PeerNoticeJitterMs = original.PeerNoticeJitterMs;
    UserCache.AlsoWriteStamp = original.AlsoWriteStamp;
    UserCache.UsersChangedPublishTimeoutMs = original.UsersChangedPublishTimeoutMs;
});

it('compacts a full-size snapshot after removing B, without spreading it', () => {
    const a = cache.Users[0];
    const b = cache.Users[1];
    const target = Array<UserInfo>(341_000).fill(a);
    target.push(b, a);
    cache['applyReconciledUsers'](target, [B], new Map(), cache['_readOrder'].BeginRead());
    expect(target).toHaveLength(341_001);
    expect(target.at(-1)).toBe(a);
    expect(target.includes(b)).toBe(false);
});

describe('UserCache trusted index misses (MJ-125)', () => {
    it('keeps a primed absent email lookup independent of the user count', async () => {
        const reads = await crowdWithCountedEmails(60);
        expect(cache.UsersByEmail('missing@example.org')).toEqual([]);
        expect(reads.Count).toBe(0);
    });

    it('an absent ID costs no reads', async () => {
        const reads = await crowdWithCountedEmails(60);
        expect(cache.UserByID('00000000-0000-4000-8000-0000000000ff')).toBeUndefined();
        expect(reads.IDReads).toBe(0);
    });

    it('adding a new user via AddOrUpdateUser reads no other user', async () => {
        const reads = await crowdWithCountedEmails(60);
        const added = new UserInfo(null, { ID: D, Email: 'new@example.org', Name: 'new@example.org', UserRoles: [] });
        cache.AddOrUpdateUser(added);
        expect(reads.IDReads).toBe(0);
        expect(reads.Count).toBe(0);
    });
});

describe('UserCache.RefreshUsers (MJ-126)', () => {
    it('replaces a changed user in the same slot of the same array, with the roles the database has now', async () => {
        const live = cache.Users;
        db.Grant(A, STAFF_ROLE, 'Staff');
        await cache.RefreshUsers([A]);
        expect(cache.Users).toBe(live);
        expect(emails()).toEqual(['ada@example.org', 'grace@example.org', 'linus@example.org']);
        expect(roleNames(cache.UserByID(A))).toEqual(['Member', 'Staff']);
        expect(db.FullUserReads).toBe(0);
        expect(db.FullRoleReads).toBe(0);
    });

    it('drops a revoked role and shows a deactivated user as inactive', async () => {
        db.Revoke(B, MEMBER_ROLE);
        db.PutUser(B, 'grace@example.org', false);
        await cache.RefreshUsers([B]);
        expect(roleNames(cache.UserByID(B))).toEqual([]);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
        expect(cache.UsersByEmail('grace@example.org')[0]?.IsActive).toBe(false);
        expect(db.FullUserReads).toBe(0);
    });

    it('adds a user this process had not loaded, and several users in one read', async () => {
        db.PutUser(D, 'new@example.org');
        db.Grant(D, MEMBER_ROLE, 'Member');
        db.Grant(C, STAFF_ROLE, 'Staff');
        expect(cache.UsersByEmail('new@example.org')).toEqual([]); // builds the keyed index before the push
        await cache.RefreshUsers([D, C]);
        expect(cache.UsersByEmail('new@example.org').map((u) => u.ID)).toEqual([D]);
        expect(roleNames(cache.UserByID(D))).toEqual(['Member']);
        expect(roleNames(cache.UserByID(C))).toEqual(['Staff']);
        expect(db.FilteredUserReads).toHaveLength(1);
        expect(db.FullUserReads).toBe(0);
    });

    it('removes a user the database no longer has', async () => {
        db.DeleteUser(B);
        db.Revoke(B, MEMBER_ROLE);
        await cache.RefreshUsers([B]);
        expect(cache.UserByID(B)).toBeUndefined();
        expect(cache.UsersByEmail('grace@example.org')).toEqual([]);
        expect(cache.UsersByEmail('linus@example.org').map((u) => u.ID)).toEqual([C]); // slots moved; the index followed
        expect(emails()).toEqual(['ada@example.org', 'linus@example.org']);
    });

    it('follows an e-mail change: the old address stops matching, the new one matches', async () => {
        expect(cache.UsersByEmail('ada@example.org')).toHaveLength(1);
        db.PutUser(A, 'ada.renamed@example.org');
        await cache.RefreshUsers([A]);
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]);
        expect(cache.UsersByEmail('ada.renamed@example.org').map((u) => u.ID)).toEqual([A]);
    });

    it('drops a second cached copy of the same user (MJServer pushes a user it just created)', async () => {
        cache.Users.push({ ...cache.UserByID(A) } as UserInfo); // a stale copy, as two requests for one new user leave behind
        db.Grant(A, STAFF_ROLE, 'Staff');
        await cache.RefreshUsers([A]);
        expect(cache.Users.filter((u) => u.ID === A)).toHaveLength(1);
        expect(cache.UsersByEmail('ada@example.org')).toHaveLength(1);
        expect(roleNames(cache.UsersByEmail('ada@example.org')[0])).toEqual(['Member', 'Staff']);
    });

    it('reloads everything when an ID is not an ID, the list is empty, or it names more than 200 users', async () => {
        await cache.RefreshUsers(["x' OR 1=1 --"]);
        expect(db.FullUserReads).toBe(1);
        expect(db.FilteredUserReads).toHaveLength(0);
        await cache.RefreshUsers([]);
        expect(db.FullUserReads).toBe(2);
        const many = Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
        await cache.RefreshUsers(many);
        expect(db.FullUserReads).toBe(3);
    });

    it('reloads everything when the per-user read fails, so the change is never left unapplied', async () => {
        db.PutUser(B, 'grace@example.org', false);
        db.FailFilteredUserReads = 1;
        await cache.RefreshUsers([B]);
        expect(db.FullUserReads).toBe(1);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
    });

    it("reloads everything through the caller's function when it was given one, in each of those cases", async () => {
        let reloads = 0;
        const reloadAll = async (): Promise<void> => { reloads += 1; };
        await cache.RefreshUsers(["x' OR 1=1 --"], reloadAll);
        await cache.RefreshUsers([], reloadAll);
        await cache.RefreshUsers(Array.from({ length: 201 }, (_, i) => crowdID(i)), reloadAll);
        db.FailFilteredUserReads = 1;
        await cache.RefreshUsers([B], reloadAll);
        expect(reloads).toBe(4);
        expect(db.FullUserReads).toBe(0); // RefreshNow was not called: a host that queues RefreshNow would wait behind itself
        db.Grant(C, STAFF_ROLE, 'Staff');
        await cache.RefreshUsers([C], reloadAll); // a list it can use: the caller's reload is not needed
        expect(reloads).toBe(4);
        expect(roleNames(cache.UserByID(C))).toEqual(['Staff']);
    });

    it('an e-mail change re-keys that one user: the other cached users are not read again', async () => {
        const reads = await crowdWithCountedEmails(60);
        db.PutUser(A, 'ada.renamed@example.org');
        await cache.RefreshUsers([A]);
        expect(cache.UsersByEmail('ada.renamed@example.org').map((u) => u.ID)).toEqual([A]);
        expect(cache.UserByID(crowdID(5))?.ID).toBe(crowdID(5));
        expect(reads.Count).toBeLessThan(20); // a rebuild of the index reads all 63
        expect(reads.IDReads).toBeLessThan(20); // heldMoreThanOnce does not scan all 63
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]);
    });

    it('a duplicate entry that kept the previous email is still found and removed after an email change', async () => {
        cache.Users.push(new UserInfo(null, { ID: A, Email: 'ada@example.org', Name: 'ada@example.org', UserRoles: [] }));
        expect(cache.UsersByEmail('ada@example.org')).toHaveLength(2);
        db.PutUser(A, 'ada.renamed@example.org');
        await cache.RefreshUsers([A]);
        expect(cache.Users.filter((u) => UUIDsEqual(u.ID, A))).toHaveLength(1);
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]);
        expect(cache.UsersByEmail('ada.renamed@example.org').map((u) => u.ID)).toEqual([A]);

        // Blank-email transitions (non-blank -> blank and blank -> non-blank) also find duplicates via BlankEmailUserIDs.
        cache.Users.push(new UserInfo(null, { ID: B, Email: 'grace@example.org', Name: 'grace@example.org', UserRoles: [] }));
        db.PutUser(B, '');
        await cache.RefreshUsers([B]);
        expect(cache.Users.filter((u) => UUIDsEqual(u.ID, B))).toHaveLength(1);
        expect(cache.UsersByEmail('grace@example.org')).toEqual([]);
        expect(cache.BlankEmailUserIDs.filter((id) => UUIDsEqual(id, B))).toHaveLength(1);

        db.PutUser(C, '');
        await cache.RefreshUsers([C]);
        cache.Users.push(new UserInfo(null, { ID: C, Email: '', Name: 'linus', UserRoles: [] }));
        db.PutUser(C, 'linus.renamed@example.org');
        await cache.RefreshUsers([C]);
        expect(cache.Users.filter((u) => UUIDsEqual(u.ID, C))).toHaveLength(1);
        expect(cache.BlankEmailUserIDs.filter((id) => UUIDsEqual(id, C))).toHaveLength(0);
        expect(cache.UsersByEmail('linus.renamed@example.org').map((u) => u.ID)).toEqual([C]);
    });

    it('FindUser re-keys a cached user the database has under a new e-mail, without reading the other cached users', async () => {
        const reads = await crowdWithCountedEmails(60);
        db.PutUser(A, 'ada.renamed@example.org'); // changed with no event (another application, raw SQL)
        const found = await cache.FindUser({ Email: 'ada.renamed@example.org' });
        expect(found?.ID).toBe(A);
        expect(cache.Users[0]).toBe(found); // same slot
        expect(cache.Users).toHaveLength(63);
        const afterMiss = reads.Count; // the lookup that missed was answered by the scan, which reads every e-mail once
        expect(cache.UsersByEmail('ada.renamed@example.org')).toEqual([found]);
        expect(cache.UserByID(crowdID(5))?.ID).toBe(crowdID(5));
        expect(reads.Count - afterMiss).toBeLessThan(20);
        expect(cache.UsersByEmail('ada@example.org')).toEqual([]);
    });

    it('a batch that removes users moves the slots once: the index is rebuilt after the batch, not inside it', async () => {
        const reads = await crowdWithCountedEmails(60);
        const removed = [crowdID(10), crowdID(20), crowdID(30)];
        for (const id of removed) db.DeleteUser(id);
        db.Grant(A, STAFF_ROLE, 'Staff');
        db.PutUser(D, 'new@example.org');
        const expected = emails().filter((e) => !['user10@example.org', 'user20@example.org', 'user30@example.org'].includes(e)).concat('new@example.org');
        reads.Count = 0;
        await cache.RefreshUsers([...removed, A, D]);
        expect(reads.Count).toBeLessThan(20); // each removal used to cost a rebuild (all 63) at the next lookup of the batch
        expect(emails()).toEqual(expected); // survivors keep their order; the new user is last
        reads.Count = 0;
        for (const id of removed) expect(cache.UserByID(id)).toBeUndefined();
        expect(roleNames(cache.UserByID(A))).toEqual(['Member', 'Staff']);
        expect(cache.UsersByEmail('user31@example.org').map((u) => u.ID)).toEqual([crowdID(31)]);
        expect(cache.UsersByEmail('new@example.org').map((u) => u.ID)).toEqual([D]);
        expect(reads.Count).toBeLessThan(2 * 63); // one rebuild
    });

    it('drops stale copies of two users and removes a third in one batch, keeping each first slot', async () => {
        cache.Users.push({ ...cache.UserByID(A) } as UserInfo, { ...cache.UserByID(B) } as UserInfo, { ...cache.UserByID(A) } as UserInfo);
        db.DeleteUser(C);
        db.Grant(A, STAFF_ROLE, 'Staff');
        db.PutUser(B, 'grace.renamed@example.org');
        db.PutUser(D, 'new@example.org');
        await cache.RefreshUsers([D, A, C, B]);
        expect(cache.Users.map((u) => u.ID)).toEqual([A, B, D]);
        expect(emails()).toEqual(['ada@example.org', 'grace.renamed@example.org', 'new@example.org']);
        expect(roleNames(cache.UsersByEmail('ada@example.org')[0])).toEqual(['Member', 'Staff']);
        expect(cache.UsersByEmail('grace@example.org')).toEqual([]);
        expect(cache.UsersByEmail('grace.renamed@example.org').map((u) => u.ID)).toEqual([B]);
        expect(cache.UserByID(C)).toBeUndefined();
        expect(cache.UserByID(D)?.Email).toBe('new@example.org');
    });
});

describe('UserCache change events (MJ-126)', () => {
    it('a saved user reloads that user alone and sends its ID to the other processes', async () => {
        db.PutUser(D, 'new@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.Published.length === 1, 'publish');
        expect(cache.UserByID(D)?.Email).toBe('new@example.org');
        expect(db.FullUserReads).toBe(0);
        expect(store.Published[0].Channel).toBe(CHANNEL);
        expect(JSON.parse(store.Published[0].Payload)).toEqual({ Source: MJGlobal.Instance.ProcessUUID, UserIDs: [D] });
        expect(store.StampWrites).toBe(0);
    });

    it('a burst of changes becomes one read naming each user once', async () => {
        db.Grant(C, MEMBER_ROLE, 'Member');
        db.Grant(A, STAFF_ROLE, 'Staff');
        raise('MJ: User Roles', 'save', { UserID: C }, { SaveSubType: 'create' });
        raise('MJ: User Roles', 'save', { UserID: A.toUpperCase() }, { SaveSubType: 'create' });
        raise('MJ: Users', 'save', { ID: A }, { SaveSubType: 'update' });
        await until(() => store.Published.length === 1, 'publish');
        expect(db.FilteredUserReads).toHaveLength(1);
        expect(publishedIDs().sort()).toEqual([A, C]);
        expect(roleNames(cache.UserByID(C))).toEqual(['Member']);
        expect(roleNames(cache.UserByID(A))).toEqual(['Member', 'Staff']);
        expect(db.FullUserReads).toBe(0);
    });

    it('a deleted role reloads the user it belonged to (the ID comes from the deleted row)', async () => {
        db.Revoke(A, MEMBER_ROLE);
        raise('MJ: User Roles', 'delete', {}, { OldValues: { UserID: A } });
        await until(() => store.Published.length === 1, 'publish');
        expect(roleNames(cache.UserByID(A))).toEqual([]);
        expect(db.FullUserReads).toBe(0);
    });

    it('a deleted user is removed', async () => {
        db.DeleteUser(C);
        raise('MJ: Users', 'delete', {}, { OldValues: { ID: C } });
        await until(() => store.Published.length === 1, 'publish');
        expect(cache.UserByID(C)).toBeUndefined();
        expect(db.FullUserReads).toBe(0);
    });

    it('a role row moved to another user reloads everything and sends the reload-everything notice', async () => {
        db.Revoke(A, MEMBER_ROLE);
        db.Grant(C, MEMBER_ROLE, 'Member');
        raise('MJ: User Roles', 'save', { UserID: C }, { SaveSubType: 'update', ChangedFieldNames: ['UserID'] });
        await until(() => store.StampWrites === 1, 'stamp');
        expect(db.FullUserReads).toBe(1);
        expect(store.Published).toHaveLength(0);
        expect(roleNames(cache.UserByID(A))).toEqual([]);
        expect(roleNames(cache.UserByID(C))).toEqual(['Member']);
    });

    it('an event that names no user reloads everything', async () => {
        raise('MJ: Users', 'save', {}, { SaveSubType: 'update' });
        await until(() => store.StampWrites === 1, 'stamp');
        expect(db.FullUserReads).toBe(1);
    });

    it('falls back to the reload-everything notice when the message bus rejects the IDs', async () => {
        store.PublishMode = 'throw';
        db.PutUser(A, 'ada@example.org', false);
        raise('MJ: Users', 'save', { ID: A }, { SaveSubType: 'update' });
        await until(() => store.StampWrites === 1, 'stamp');
        expect(cache.UserByID(A)?.IsActive).toBe(false);
    });
});

describe('UserCache peer messages (MJ-126)', () => {
    it("reloads the users another process names, and does not announce someone else's change", async () => {
        db.PutUser(B, 'grace@example.org', false);
        db.PutUser(D, 'new@example.org');
        store.Deliver({ Source: 'another-process', UserIDs: [B, D] });
        await until(() => cache.UserByID(D) !== undefined, 'peer reload');
        expect(cache.UserByID(B)?.IsActive).toBe(false);
        expect(db.FullUserReads).toBe(0);
        await settle();
        expect(store.Published).toHaveLength(0);
        expect(store.StampWrites).toBe(0);
    });

    it("announces only its own change when a peer's arrives in the same window (no re-broadcast)", async () => {
        db.PutUser(B, 'grace@example.org', false); // the peer's change
        db.PutUser(D, 'new@example.org'); // this process's change
        store.Deliver({ Source: 'another-process', UserIDs: [B] });
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.Published.length === 1, 'publish');
        expect(cache.UserByID(B)?.IsActive).toBe(false); // both applied here
        expect(cache.UserByID(D)?.Email).toBe('new@example.org');
        expect(publishedIDs()).toEqual([D]); // only its own goes out
        await settle();
        expect(store.Published).toHaveLength(1);
        expect(store.StampWrites).toBe(0);
    });

    it("a peer's stamp notice does not turn this process's own change into a reload-everything one", async () => {
        db.PutUser(D, 'new@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        stampNotice();
        await until(() => store.Published.length === 1, 'publish');
        expect(db.FullUserReads).toBe(0); // the notice ran the delta check, which named D
        expect(publishedIDs()).toEqual([D]);
        await settle();
        expect(store.StampWrites).toBe(0); // and did not answer the notice with another one
    });

    it('ignores its own message', async () => {
        db.PutUser(B, 'grace@example.org', false);
        store.Deliver({ Source: MJGlobal.Instance.ProcessUUID, UserIDs: [B] });
        await settle();
        expect(db.Statements).toHaveLength(0);
        expect(cache.UserByID(B)?.IsActive).toBe(true);
    });

    it('reloads everything for a message it cannot read', async () => {
        db.PutUser(B, 'grace@example.org', false);
        store.DeliverRaw('not json');
        await until(() => db.FullUserReads === 1, 'full reload');
        await until(() => cache.UserByID(B)?.IsActive === false, 'applied');
        store.Deliver({ Source: 'another-process', UserIDs: ['not-an-id; DROP'] });
        await until(() => db.FullUserReads === 2, 'second full reload');
    });

    it('a message in the AGU 6.2.2 patch format reloads the users it names', async () => {
        db.PutUser(B, 'grace@example.org', false);
        // Byte for byte what the AGU patch publishes: JSON.stringify({ Source, UserIDs }) with lower-cased IDs.
        store.DeliverRaw(`{"Source":"agu-6.2.2-process","UserIDs":["${B.toLowerCase()}"]}`);
        await until(() => cache.UserByID(B)?.IsActive === false, 'peer reload');
        expect(db.FullUserReads).toBe(0);
        expect(db.FilteredUserReads).toHaveLength(1);
    });

    it('an upper-case ID from an event or a message reloads the lower-case cached user, and the reverse', async () => {
        // Upper-case in, lower-case cached (SQL Server event, PostgreSQL-cased cache).
        db.PutUser(B, 'grace@example.org', false);
        store.Deliver({ Source: 'another-process', UserIDs: [B.toUpperCase()] });
        await until(() => cache.UserByID(B)?.IsActive === false, 'message reload');
        db.PutUser(C, 'linus@example.org', false);
        raise('MJ: Users', 'save', { ID: C.toUpperCase() }, { SaveSubType: 'update' });
        await until(() => cache.UserByID(C)?.IsActive === false, 'event reload');
        // Lower-case in, upper-case cached.
        db.PutUser(E_UPPER, 'eve@example.org');
        await cache.RefreshUsers([E_UPPER]);
        db.PutUser(E_UPPER, 'eve@example.org', false);
        store.Deliver({ Source: 'another-process', UserIDs: [E_UPPER.toLowerCase()] });
        await until(() => cache.UserByID(E_UPPER)?.IsActive === false, 'reverse reload');
        expect(cache.Users.filter((u) => UUIDsEqual(u.ID, E_UPPER))).toHaveLength(1);
        expect(cache.Users.filter((u) => UUIDsEqual(u.ID, B))).toHaveLength(1);
        expect(db.FullUserReads).toBe(0);
    });

    it('a stamp notice runs the delta check, not a full reload (a peer without this release)', async () => {
        db.PutUser(C, 'linus@example.org', false);
        stampNotice();
        await until(() => cache.UserByID(C)?.IsActive === false, 'applied');
        expect(db.DeltaReads).toHaveLength(1);
        expect(db.FullUserReads).toBe(0);
    });

    it('a stamp notice and a local event inside one debounce window: one run, and the local change is still announced', async () => {
        db.PutUser(D, 'new@example.org');
        db.PutUser(B, 'grace@example.org', false); // a peer's change, announced only by the stamp
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        stampNotice();
        await until(() => store.Published.length === 1, 'publish');
        expect(publishedIDs()).toEqual([D]);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
        expect(db.DeltaReads).toHaveLength(1);
        // One run: the delta check of the stamp notice ran before the announcement of the local change.
        const deltaAt = db.Statements.findIndex((s) => s.includes('>='));
        expect(deltaAt).toBeGreaterThanOrEqual(0);
        expect(deltaAt).toBeLessThan(store.Published[0].StatementsBefore);
        await settle();
        expect(store.Published).toHaveLength(1);
        expect(db.DeltaReads).toHaveLength(1);
        expect(db.FullUserReads).toBe(0);
    });
});

describe('UserCache publish delivery (MJ-126)', () => {
    it('a publish that times out falls back to the stamp notice', async () => {
        UserCache.UsersChangedPublishTimeoutMs = 20;
        store.PublishMode = 'hang';
        db.PutUser(D, 'new@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.StampWrites === 1, 'stamp after timeout');
        expect(cache.UserByID(D)?.Email).toBe('new@example.org');
    });

    it('a publish while Redis is unreachable (0 receivers) writes the stamp through SetItem', async () => {
        store.PublishMode = 'zero';
        db.PutUser(D, 'new@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.StampWrites === 1, 'stamp');
    });

    it("a publish whose only receiver is this process's own subscription writes the stamp", async () => {
        store.PeerSubscribers = 0;
        db.PutUser(D, 'new@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.StampWrites === 1, 'stamp');
        expect(store.Published).toHaveLength(1);
    });

    it('with AlsoWriteStamp (default) a delivered message is followed by the stamp; with it false, not', async () => {
        expect(original.AlsoWriteStamp).toBe(true); // the line's default
        UserCache.AlsoWriteStamp = true;
        db.PutUser(D, 'new@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.StampWrites === 1, 'legacy stamp');
        expect(store.Published).toHaveLength(1);

        UserCache.AlsoWriteStamp = false;
        db.PutUser(C, 'linus@example.org', false);
        raise('MJ: Users', 'save', { ID: C }, { SaveSubType: 'update' });
        await until(() => store.Published.length === 2, 'second publish');
        await settle();
        expect(store.StampWrites).toBe(1);
    });

    it('a subscribe that failed once is retried by the next staleness tick', async () => {
        cache.Dispose();
        store.Handlers.clear();
        store.FailSubscribe = 1;
        await cache.Refresh(fakeProvider());
        await settle();
        expect(store.Handlers.has(CHANNEL)).toBe(false);
        await cache.RefreshIfChangedInDatabase();
        await until(() => store.Handlers.has(CHANNEL), 'resubscribed');
    });

    it('a failed RefreshUsers is retried on a timer, and its announcement goes out after the retry succeeds', async () => {
        db.PutUser(D, 'new@example.org');
        db.FailFilteredUserReads = 1;
        db.FailFullUserReads = 1; // RefreshUsers falls back to a full reload, which fails too
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.Published.length === 1, 'announced after the retry');
        expect(publishedIDs()).toEqual([D]);
        expect(cache.UserByID(D)?.Email).toBe('new@example.org');
    });
});

describe('UserCache reloads that overlap (MJ-126, F-017)', () => {
    /** Holds the next per-user roles read (its rows are those of the moment it was issued); returns its release. */
    const holdNextPerUserRead = (): (() => void) => {
        let release: () => void = () => undefined;
        db.HoldNextFilteredRoleRead = new Promise<void>((resolve) => { release = resolve; });
        return release;
    };
    /**
     * Gives a competing reload the chance to finish while the older read is held: it settles at once
     * when reloads are not ordered, and waits behind the held read when they are.
     */
    const finishedOrWaited = (competing: Promise<unknown>): Promise<unknown> =>
        Promise.race([competing, new Promise((resolve) => setTimeout(resolve, 200))]);

    it('an older per-user read that finishes last does not overwrite a newer one: a revoked role stays revoked', async () => {
        db.Grant(A, STAFF_ROLE, 'Staff');
        const release = holdNextPerUserRead();
        const first = cache.RefreshUsers([A]); // reads A with Staff, then waits
        await until(() => db.FilteredRoleReadHeld, 'first read held');
        db.Revoke(A, STAFF_ROLE);
        const second = cache.RefreshUsers([A]); // reads A without Staff
        await finishedOrWaited(second); // unserialized, the newer read applies here, before the older one
        release();
        await Promise.all([first, second]);
        expect(roleNames(cache.UserByID(A))).toEqual(['Member']);
        expect(db.FullUserReads).toBe(0);
    });

    it('a full reload does not start while a per-user read is in flight, so the older read cannot land after it', async () => {
        db.Grant(A, STAFF_ROLE, 'Staff');
        const release = holdNextPerUserRead();
        const perUser = cache.RefreshUsers([A]);
        await until(() => db.FilteredRoleReadHeld, 'per-user read held');
        db.Revoke(A, STAFF_ROLE);
        const full = cache.RefreshNow();
        await finishedOrWaited(full);
        release();
        await Promise.all([perUser, full]);
        expect(roleNames(cache.UserByID(A))).toEqual(['Member']);
    });

    it('a change event\'s reload and a staleness-tick reload of the same user apply in order', async () => {
        db.Grant(A, STAFF_ROLE, 'Staff');
        const release = holdNextPerUserRead();
        raise('MJ: User Roles', 'save', { UserID: A }, { SaveSubType: 'create' });
        await until(() => db.FilteredRoleReadHeld, 'event reload held');
        db.PutUser(A, 'ada@example.org', false); // deactivated after the event's read was taken
        const tick = cache.RefreshIfChangedInDatabase();
        await finishedOrWaited(tick);
        release();
        await tick;
        await until(() => store.Published.length === 1, 'event batch finished');
        expect(cache.UserByID(A)?.IsActive).toBe(false);
        expect(roleNames(cache.UserByID(A))).toEqual(['Member', 'Staff']);
        expect(db.FullUserReads).toBe(0);
    });

    it('keeps the change that raced an older lookup', async () => {
        db.PutUser(D, 'new@example.org');
        const release = holdNextPerUserRead();
        const find = cache.FindUser({ Email: 'new@example.org' });
        await until(() => db.FilteredRoleReadHeld, 'lookup held');
        db.PutUser(D, 'changed@example.org');
        const refresh = cache.RefreshUsers([D]);
        await finishedOrWaited(refresh);
        release();
        await Promise.all([find, refresh]);
        expect(cache.UserByID(D)?.Email).toBe('changed@example.org');
    });

    it('a lookup that started after a held refresh read wins over it', async () => {
        db.PutUser(D, 'new@example.org');
        const release = holdNextPerUserRead();
        const refresh = cache.RefreshUsers([D]); // reads D at new@, then waits
        await until(() => db.FilteredRoleReadHeld, 'refresh read held');
        db.PutUser(D, 'changed@example.org');
        const found = await cache.FindUser({ Email: 'changed@example.org' }, { IgnoreRecentMiss: true });
        expect(found?.Email).toBe('changed@example.org');
        release();
        await refresh;
        expect(cache.UserByID(D)?.Email).toBe('changed@example.org');
    });

    it('a reconcile re-read is not overwritten by an older lookup', async () => {
        db.PutUser(D, 'new@example.org');
        let finish: () => void = () => undefined;
        db.HoldFullUserRead = new Promise<void>((resolve) => { finish = resolve; });
        const reload = cache.RefreshNow();
        await until(() => db.FullUserReads === 1, 'full read issued');
        const release = holdNextPerUserRead();
        const olderFind = cache.FindUser({ Email: 'new@example.org' }); // reads D at new@, then waits
        await until(() => db.FilteredRoleReadHeld, 'older lookup held');
        expect((await cache.FindUser({ ID: D }))?.Email).toBe('new@example.org'); // applied during the full read
        db.PutUser(D, 'changed@example.org');
        db.HoldFullUserRead = null;
        finish();
        await reload; // the swap re-reads D, which the lookup changed meanwhile
        expect(cache.UserByID(D)?.Email).toBe('changed@example.org');
        release();
        expect(await olderFind).toBeUndefined();
        expect(cache.UserByID(D)?.Email).toBe('changed@example.org');
    });

    it('Refresh and RefreshNow called together run one full read', async () => {
        db.Statements = [];
        await Promise.all([cache.Refresh(fakeProvider()), cache.RefreshNow()]);
        expect(db.FullUserReads).toBe(1);
    });

    it('a full reload drops the per-user read order it supersedes, so it stays bounded', async () => {
        db.PutUser(D, 'new@example.org');
        await cache.RefreshUsers([D, B]);
        expect(cache['_readOrder'].TrackedUserCount).toBeGreaterThan(0);
        await cache.RefreshNow();
        expect(cache['_readOrder'].TrackedUserCount).toBe(0);
        expect(cache.UserByID(D)?.Email).toBe('new@example.org');
    });

    it('a lookup that raced a deletion returns nothing and caches nothing', async () => {
        db.PutUser(D, 'new@example.org');
        const release = holdNextPerUserRead();
        const find = cache.FindUser({ Email: 'new@example.org' });
        await until(() => db.FilteredRoleReadHeld, 'lookup held');
        db.DeleteUser(D);
        const refresh = cache.RefreshUsers([D]);
        await finishedOrWaited(refresh);
        release();
        expect(await find).toBeUndefined();
        await refresh;
        expect(cache.UserByID(D)).toBeUndefined();
    });
});

describe('UserCache staleness check after per-user reloads (MJ-126)', () => {
    it('reloads the changed users only, and the next check is the stamp query alone', async () => {
        db.PutUser(D, 'new@example.org');
        db.Grant(D, MEMBER_ROLE, 'Member');
        await cache.RefreshUsers([D]);
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(db.FullUserReads).toBe(0);
        db.Statements = [];
        expect(await cache.RefreshIfChangedInDatabase()).toBe(false);
        expect(db.Statements).toHaveLength(1);
    });

    it('reloads the user that changed without this process hearing of it', async () => {
        db.PutUser(B, 'grace@example.org', false); // same counts, newer timestamp
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(db.FullUserReads).toBe(0);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
    });

    it('reloads everything when a role was deleted behind its back (counts differ)', async () => {
        db.Revoke(A, MEMBER_ROLE);
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(roleNames(cache.UserByID(A))).toEqual([]);
    });

    it('a lost peer deactivation of X, then a local save of Y: the next staleness tick reloads X', async () => {
        db.PutUser(B, 'grace@example.org', false); // the peer's deactivation; its notice is lost
        db.PutUser(D, 'new@example.org'); // then this process saves D
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.Published.length === 1, 'local publish');
        expect(cache.UserByID(B)?.IsActive).toBe(true); // nothing told this process about B
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
        expect(db.FullUserReads).toBe(0);
    });

    it('a user created between the stamp read and the delta read is a per-user reload, not a full one (F-022)', async () => {
        db.PutUser(B, 'grace@example.org', false); // the change the stamp reports
        db.AfterNextStampRead = (): void => { db.PutUser(D, 'new@example.org'); }; // commits after the stamp was read
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(db.FullUserReads).toBe(0);
        expect(cache.UserByID(D)?.Email).toBe('new@example.org');
        expect(cache.UserByID(B)?.IsActive).toBe(false);
    });

    it('a user appended by a concurrent per-user reload during the delta check does not force a full reload (F-022)', async () => {
        db.PutUser(B, 'grace@example.org', false);
        let concurrent: Promise<void> = Promise.resolve();
        db.AfterNextStampRead = (): void => {
            db.PutUser(D, 'new@example.org');
            concurrent = cache.RefreshUsers([D]); // a peer's message applied while the check is between its awaits
        };
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        await concurrent;
        expect(db.FullUserReads).toBe(0);
        expect(cache.UserByID(D)?.Email).toBe('new@example.org');
    });

    it('a role deleted on X and a role inserted on Y in one interval: the counts disagree, so the tick reloads everything', async () => {
        db.Revoke(A, MEMBER_ROLE);
        db.Grant(C, STAFF_ROLE, 'Staff'); // the role count is unchanged
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(db.FullUserReads).toBe(1);
        expect(roleNames(cache.UserByID(A))).toEqual([]);
        expect(roleNames(cache.UserByID(C))).toEqual(['Staff']);
    });

    it('the newest row at the watermark was a create; a later update elsewhere is a per-user reload, not a full one', async () => {
        db.PutUser(D, 'new@example.org'); // the create sits at the watermark
        await cache.RefreshNow();
        db.Statements = [];
        db.PutUser(C, 'linus@example.org', false);
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(cache.UserByID(C)?.IsActive).toBe(false);
        expect(db.FullUserReads).toBe(0);
    });

    it('a deactivation committed during a full reload\'s read, with its notice lost: the next tick reloads X', async () => {
        let finish: () => void = () => undefined;
        db.HoldFullUserRead = new Promise<void>((resolve) => { finish = resolve; });
        const reload = cache.RefreshNow();
        await settle(); // the read is issued: its snapshot has B active
        db.PutUser(B, 'grace@example.org', false);
        db.HoldFullUserRead = null;
        finish();
        await reload;
        expect(cache.UserByID(B)?.IsActive).toBe(true); // the read began before the change
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
    });

    it('a deactivation committed with a timestamp up to StalenessLookbackMs older than the watermark, with its notice lost: the next tick reloads X', async () => {
        expect(UserCache.StalenessLookbackMs).toBe(UserCache.MaxTransactionWaits * UserCache.TransactionWaitMs);
        const watermark = db.Newest as Date;
        // Stamped inside a transaction before the last tick's watermark, committed after it.
        // C, not B: B's role row sits exactly at the watermark, so B is re-read with no lookback at all.
        db.PutUserAt(C, 'linus@example.org', false, new Date(watermark.getTime() - UserCache.StalenessLookbackMs + 1000));
        db.PutUser(D, 'new@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => store.Published.length === 1, 'local publish');
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(cache.UserByID(C)?.IsActive).toBe(false);
        expect(db.FullUserReads).toBe(0);
    });

    it("a null _lastStamp, or a blank MaxUpdatedAt, makes the tick run RefreshNow and emit no >= '' predicate", async () => {
        cache.Dispose();
        db.FailStampReads = 1; // the first stamp read fails: no watermark
        await cache.Refresh(fakeProvider());
        db.Statements = [];
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(db.FullUserReads).toBe(1);
        expect(db.DeltaReads).toHaveLength(0);

        cache.Dispose();
        db = new FakeDatabase(); // empty views: MaxUpdatedAt is ''
        await cache.Refresh(fakeProvider());
        db.PutUser(D, 'new@example.org');
        db.Statements = [];
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(db.FullUserReads).toBe(1);
        expect(db.DeltaReads).toHaveLength(0);
        expect(db.Statements.some((s) => s.includes(">= ''"))).toBe(false);
    });
});

describe('UserCache reads run as the System user (MJ-126 on next)', () => {
    it('the delta and per-user reads run as the system user inside RLSSessionContext', async () => {
        const runWithUser = vi.spyOn(RLSSessionContext.Instance, 'RunWithUser').mockImplementation(<T,>(user: UserInfo | null, fn: () => T): T => {
            ambientUsers.push(user);
            const result = fn();
            void Promise.resolve(result).finally(() => { ambientUsers.splice(ambientUsers.lastIndexOf(user), 1); });
            return result;
        });
        try {
            db.PutUser(D, 'new@example.org');
            sqlCalls = [];
            expect(await cache.RefreshIfChangedInDatabase(true)).toBe(true);
            const delta = sqlCalls.filter((c) => c.Sql.includes('>='));
            const perUser = sqlCalls.filter((c) => /^SELECT \* FROM .*vwUsers\]? WHERE /.test(c.Sql));
            expect(delta).toHaveLength(1);
            expect(perUser).toHaveLength(1);
            expect(db.FullUserReads).toBe(0);
            for (const call of [...delta, ...perUser]) {
                expect(UUIDsEqual(call.ContextUser?.ID, SystemUserID)).toBe(true);
                expect(call.Ambient).toBe(call.ContextUser); // stamped by RunWithUser around the very statement
            }
            expect(runWithUser.mock.calls.some(([user]) => UUIDsEqual(user?.ID, SystemUserID))).toBe(true);
            expect(cache.UserByID(D)?.Email).toBe('new@example.org');
        } finally {
            runWithUser.mockRestore();
        }
    });

    it('RefreshIfChangedInDatabase(true) checks even where nothing shares the cache (the MCP server beside MJAPI)', async () => {
        store.SharedAcrossProcesses = false;
        db.PutUser(B, 'grace@example.org', false);
        expect(await cache.RefreshIfChangedInDatabase()).toBe(false); // nothing warrants the query
        expect(db.Statements).toHaveLength(0);
        expect(await cache.RefreshIfChangedInDatabase(true)).toBe(true);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
        expect(db.FullUserReads).toBe(0);
    });
});

describe('A full reload whose read returns nothing (F-023)', () => {
    it('is retried, and the change is announced only after a reload that read the users', async () => {
        db.PutUser(B, 'grace@example.org', false);
        db.EmptyFullUserReads = 1;
        raise('MJ: Users', 'save', { Name: 'no id' }); // names no user: every user is reloaded, and the stamp announces it
        await until(() => store.StampWrites === 1, 'announcement after the retried reload');
        expect(db.FullUserReads).toBe(2); // the empty read, then the retry; announced only after the second
        expect(cache.UserByID(B)?.IsActive).toBe(false);
    });

    it('RefreshNow rejects, as it does when the read throws', async () => {
        db.EmptyFullUserReads = 1;
        await expect(cache.RefreshNow()).rejects.toThrow(/returned nothing/);
        expect(emails()).toEqual(['ada@example.org', 'grace@example.org', 'linus@example.org']); // left as it was
    });
});

describe('A full reload does not undo what happened while it was reading (MJ-126)', () => {
    /** Starts a full reload whose user read is held open; returns the reload and the function that lets the read finish. */
    function startHeldReload(): { Reload: Promise<void>; Finish: () => void } {
        let finish: () => void = () => undefined;
        db.HoldFullUserRead = new Promise<void>((resolve) => { finish = resolve; });
        const reload = cache.RefreshNow();
        return { Reload: reload, Finish: () => { db.HoldFullUserRead = null; finish(); } };
    }

    it('keeps a user FindUser loaded during the read (created after the read began)', async () => {
        const held = startHeldReload();
        await settle(); // the read is issued: its snapshot has no D
        db.PutUser(D, 'new@example.org');
        db.Grant(D, MEMBER_ROLE, 'Member');
        expect((await cache.FindUser({ Email: 'new@example.org' }))?.ID).toBe(D); // a request authenticates as D
        held.Finish();
        await held.Reload;
        expect(cache.UsersByEmail('new@example.org').map((u) => u.ID)).toEqual([D]);
        expect(roleNames(cache.UserByID(D))).toEqual(['Member']);
        expect(emails()).toEqual(['ada@example.org', 'grace@example.org', 'linus@example.org', 'new@example.org']);
    });

    it('keeps a user pushed straight onto the array during the read, as the database has them', async () => {
        const held = startHeldReload();
        await settle();
        db.PutUser(D, 'new@example.org');
        db.Grant(D, MEMBER_ROLE, 'Member');
        cache.Users.push({ ID: D, Email: 'new@example.org', Name: 'new@example.org', UserRoles: [] } as unknown as UserInfo); // MJServer's push after createNewUser: no real roles
        held.Finish();
        await held.Reload;
        expect(roleNames(cache.UserByID(D))).toEqual(['Member']);
        expect(cache.Users.filter((u) => u.ID === D)).toHaveLength(1);
    });

    it('does not keep a pushed user the database does not have (a creation that rolled back)', async () => {
        const held = startHeldReload();
        await settle();
        cache.Users.push({ ID: D, Email: 'ghost@example.org', Name: 'ghost@example.org', UserRoles: [] } as unknown as UserInfo);
        held.Finish();
        await held.Reload;
        expect(cache.UserByID(D)).toBeUndefined();
        expect(emails()).toEqual(['ada@example.org', 'grace@example.org', 'linus@example.org']);
    });

    it('applies a change made to an existing user during the read (deactivated after the read began)', async () => {
        const held = startHeldReload();
        await settle(); // snapshot: B active
        db.PutUser(B, 'grace@example.org', false);
        const slot = cache.Users.findIndex((u) => u.ID === B);
        cache.Users[slot] = { ...cache.Users[slot], IsActive: false } as UserInfo; // a per-user reload applied it to the live array
        held.Finish();
        await held.Reload;
        expect(cache.UserByID(B)?.IsActive).toBe(false);
    });

    it('does not bring back a user removed during the read', async () => {
        const held = startHeldReload();
        await settle(); // snapshot: C present
        db.DeleteUser(C);
        cache.Users.splice(cache.Users.findIndex((u) => u.ID === C), 1);
        held.Finish();
        await held.Reload;
        expect(cache.UserByID(C)).toBeUndefined();
        expect(emails()).toEqual(['ada@example.org', 'grace@example.org']);
    });

    it('a reload during which nothing changed issues no extra read', async () => {
        await cache.RefreshNow();
        expect(db.FilteredUserReads).toHaveLength(0);
        expect(emails()).toEqual(['ada@example.org', 'grace@example.org', 'linus@example.org']);
    });

    it('keeps D if the reconciliation query returns no result', async () => {
        const held = startHeldReload();
        await until(() => db.FullUserReads > 0, 'full read held');
        db.PutUser(D, 'd@example.org');
        await cache.FindUser({ Email: 'd@example.org' });
        const execute = db.Execute.bind(db);
        vi.spyOn(db, 'Execute').mockImplementation(sql =>
            sql.includes('vwUsers') && sql.includes('WHERE') ? undefined : execute(sql));
        held.Finish();
        await expect(held.Reload).rejects.toThrow();
        expect(cache.UserByID(D)?.Email).toBe('d@example.org');
    });

    it('drops D when the reconciliation query succeeds with no rows', async () => {
        const held = startHeldReload();
        await until(() => db.FullUserReads > 0, 'full read held');
        db.PutUser(D, 'd@example.org');
        await cache.FindUser({ Email: 'd@example.org' });
        const execute = db.Execute.bind(db);
        vi.spyOn(db, 'Execute').mockImplementation(sql =>
            sql.includes('vwUsers') && sql.includes('WHERE') ? [] : execute(sql));
        db.DeleteUser(D);
        held.Finish();
        await expect(held.Reload).resolves.toBeUndefined();
        expect(cache.UserByID(D)).toBeUndefined();
    });
});

describe('UserCache auto-refresh resilience (MJ-126)', () => {
    it('a failed first Refresh still arms the auto-refresh timer', async () => {
        cache.Dispose();
        vi.useFakeTimers();
        try {
            const interval = 10_000;
            const provider = fakeProvider({ untrusted: true });
            db.Statements = [];
            db.FailFullUserReads = 1;

            await cache.Refresh(provider, interval);
            expect(db.FullUserReads).toBe(1);

            await vi.advanceTimersByTimeAsync(interval);
            expect(db.FullUserReads).toBe(2);
        } finally {
            vi.clearAllTimers();
            cache.Dispose();
            vi.useRealTimers();
        }
    });

    it('a failed reload on an auto-refresh tick does not stop the next tick', async () => {
        vi.useFakeTimers();
        try {
            const interval = 10_000;
            const provider = fakeProvider({ untrusted: true });
            await cache.Refresh(provider, interval);
            db.Statements = [];
            db.FailFullUserReads = 1;

            await vi.advanceTimersByTimeAsync(interval);
            expect(db.FullUserReads).toBe(1);

            await vi.advanceTimersByTimeAsync(interval);
            expect(db.FullUserReads).toBe(2);
        } finally {
            vi.clearAllTimers();
            cache.Dispose();
            vi.useRealTimers();
        }
    });
});

describe('An e-mail the cache does not hold (MJ-126)', () => {
    it('FindUser with IgnoreRecentMiss reads the database again inside the remembered-miss window', async () => {
        expect(await cache.FindUser({ Email: 'late@example.org' })).toBeUndefined(); // remembered as a miss
        db.PutUser(D, 'late@example.org'); // created on another server a moment later
        expect(await cache.FindUser({ Email: 'late@example.org' })).toBeUndefined();
        expect((await cache.FindUser({ Email: 'late@example.org' }, { IgnoreRecentMiss: true }))?.ID).toBe(D);
    });
});

/**
 * Changes the per-user path cannot name (MJ-126): a renamed or deleted role, a write whose transaction outlived the
 * wait, and a change made outside MJ that commits beyond the lookback. A rename or delete reloads every user; a timed-out
 * write is re-read once on the next staleness tick; the rest is bounded by a periodic full reload that rides the
 * staleness tick and never runs where that tick does not.
 */
describe('UserCache catches up on changes it cannot name (MJ-126)', () => {
    /** The staleness tick interval these cases configure; the reconcile's random offset is at most one of these. */
    const CHECK_MS = 60_000;
    /** The reconcile interval these cases configure: the default, six hours. */
    const RECONCILE_MS = 6 * 60 * 60 * 1000;
    const savedWaits = { Max: UserCache.MaxTransactionWaits, Ms: UserCache.TransactionWaitMs };

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        UserCache.MaxTransactionWaits = savedWaits.Max;
        UserCache.TransactionWaitMs = savedWaits.Ms;
    });

    /** Moves the wall clock past the reconcile interval plus the largest offset, then runs the staleness tick. */
    async function tickAfterReconcileInterval(): Promise<boolean> {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + RECONCILE_MS + CHECK_MS + 1 });
        return cache.RefreshIfChangedInDatabase();
    }

    it('catches up a renamed role label after an unrelated write (the rename event)', async () => {
        for (const row of db.Roles) row.Role = 'New label';
        raise('MJ: Roles', 'save', { ID: MEMBER_ROLE, Name: 'New label' }, { SaveSubType: 'update', ChangedFieldNames: ['Name'] });
        await settle();
        db.PutUser(D, 'd@example.org');
        await cache.RefreshIfChangedInDatabase(true);
        expect(roleNames(cache.UserByID(A))).toEqual(['New label']);
    });

    it('catches up a renamed role label after an unrelated write (no event: the role stamp moved)', async () => {
        db.RenameRole(MEMBER_ROLE, 'New label');
        db.PutUser(D, 'd@example.org');
        await cache.RefreshIfChangedInDatabase(true);
        expect(roleNames(cache.UserByID(A))).toEqual(['New label']);
    });

    it('catches up a renamed role label after an unrelated write (no event: a late commit found by readChangedSince)', async () => {
        // The newest role definition is far ahead, so a late-committed rename moves neither the role count nor its newest time.
        db.RenameRoleAt(ADMIN_ROLE, 'Admin', new Date(Date.UTC(2027, 0, 1)));
        await cache.RefreshNow();
        const watermark = db.Newest as Date;
        db.PutUser(D, 'd@example.org');
        db.RenameRoleAt(MEMBER_ROLE, 'New label', new Date(watermark.getTime() - UserCache.StalenessLookbackMs + 1000));
        db.Statements = [];
        await cache.RefreshIfChangedInDatabase(true);
        expect(db.DeltaReads).toHaveLength(1);
        expect(roleNames(cache.UserByID(A))).toEqual(['New label']);
    });

    it('distributes actual full read starts across replica offsets', async () => {
        const check = 300_000;
        async function firstSweep(fraction: number): Promise<number | undefined> {
            vi.useFakeTimers();
            const start = Date.now();
            Reflect.set(cache, '_lastFullReloadAt', start);
            Reflect.set(cache, '_reconcileOffsetFraction', fraction);
            let first: number | undefined;
            const refresh = vi.spyOn(cache, 'RefreshNow').mockImplementation(async () => {
                first ??= Date.now() - start;
            });
            try {
                await vi.advanceTimersByTimeAsync(20_000);
                cache.StartStalenessChecks(check, RECONCILE_MS);
                await vi.advanceTimersByTimeAsync(RECONCILE_MS + 2 * check);
                expect(first).toBeDefined();
                return first;
            } finally {
                cache.StopStalenessChecks();
                refresh.mockRestore();
                vi.useRealTimers();
            }
        }
        expect(await firstSweep(0.1)).not.toEqual(await firstSweep(0.9));
    });

    it('StopStalenessChecks cancels a scheduled reconcile', async () => {
        vi.useFakeTimers();
        const start = Date.now();
        Reflect.set(cache, '_lastFullReloadAt', start);
        const refresh = vi.spyOn(cache, 'RefreshNow').mockResolvedValue(undefined);
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        cache.StopStalenessChecks();
        await vi.advanceTimersByTimeAsync(RECONCILE_MS + 2 * CHECK_MS);
        expect(refresh).not.toHaveBeenCalled();
    });

    it('checks untrusted role labels on an ordinary single-node tick', async () => {
        store.SharedAcrossProcesses = false;
        const local = fakeProvider();
        Object.assign(local, {
            EntityByName: (name: string) => name === 'MJ: Roles'
                ? { SchemaName: '__mj', BaseView: 'vwRoles', TrustServerCacheCompletely: false }
                : undefined,
        });
        await cache.Refresh(local);
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        db.RenameRole(MEMBER_ROLE, 'New label');
        await tickAfterReconcileInterval();
        expect(roleNames(cache.UserByID(A))).toEqual(['New label']);
    });

    it('eventually sees a late profile edit after an unrelated write', async () => {
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        const at = (db.Newest as Date).getTime() - UserCache.StalenessLookbackMs - 1000;
        db.PutUserAt(C, 'new-name@example.org', true, new Date(at));
        db.PutUser(D, 'd@example.org');
        await cache.RefreshIfChangedInDatabase(true);
        await cache.RefreshIfChangedInDatabase(true); // the stamp has settled: this tick and the next see no change
        db.Statements = [];
        await tickAfterReconcileInterval();
        expect(cache.UserByID(C)?.Email).toBe('new-name@example.org');
        expect(db.FullUserReads).toBe(1);
    });

    it('a deleted role reloads every user', async () => {
        db.DeleteRole(MEMBER_ROLE);
        raise('MJ: Roles', 'delete', { ID: MEMBER_ROLE, Name: 'Member' }, { OldValues: { ID: MEMBER_ROLE, Name: 'Member' } });
        await until(() => store.StampWrites === 1, 'the reload-everything notice');
        expect(db.FullUserReads).toBe(1);
        expect(roleNames(cache.UserByID(A))).toEqual([]);
        expect(store.Published).toHaveLength(0);
    });

    it('a role save without a Name change does not reload every user', async () => {
        raise('MJ: Roles', 'save', { ID: MEMBER_ROLE, Name: 'Member', Description: 'x' }, { SaveSubType: 'update', ChangedFieldNames: ['Description'] });
        raise('MJ: Roles', 'save', { ID: D, Name: 'Brand new' }, { SaveSubType: 'create' });
        await settle();
        expect(db.Statements).toHaveLength(0);
        expect(store.StampWrites).toBe(0);
    });

    it('a role update that carries no changed field names is treated as a rename', async () => {
        db.RenameRoleAt(MEMBER_ROLE, 'New label', new Date(0)); // stamped long ago: only the event can tell
        raise('MJ: Roles', 'save', { ID: MEMBER_ROLE, Name: 'New label' }, { SaveSubType: 'update' });
        await until(() => db.FullUserReads === 1, 'the full reload');
        expect(roleNames(cache.UserByID(A))).toEqual(['New label']);
    });

    it('an unchanged role table causes no full reload on the staleness tick (F-008)', async () => {
        db.PutUser(B, 'grace@example.org', false);
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(await cache.RefreshIfChangedInDatabase()).toBe(false);
        expect(db.FullUserReads).toBe(0);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
    });

    it('an ID whose writer transaction timed out is retried once its writer settles, then dropped', async () => {
        UserCache.MaxTransactionWaits = 2;
        UserCache.TransactionWaitMs = 5;
        const writer = { TransactionDepth: 1 }; // outlives the wait
        const committedAt = db.Users.get(B)?.__mj_UpdatedAt as Date; // the commit keeps an old time: the stamp does not move
        raise('MJ: Users', 'save', { ID: B }, { SaveSubType: 'update', Writer: writer });
        await until(() => store.Published.length === 1, 'the reload after the wait gave up');
        expect(db.FilteredUserReads).toHaveLength(1);
        db.Statements = [];
        expect(await cache.RefreshIfChangedInDatabase()).toBe(false); // the stamp has not moved
        await settle();
        expect(db.FilteredUserReads).toHaveLength(0); // the writer is still open: the retry is not spent before its commit
        db.PutUserAt(B, 'grace@example.org', false, committedAt); // commits after that read
        writer.TransactionDepth = 0;
        expect(cache.UserByID(B)?.IsActive).toBe(true);

        await until(() => cache.UserByID(B)?.IsActive === false, 'the retried reload');
        expect(db.FilteredUserReads).toHaveLength(1);
        expect(db.FullUserReads).toBe(0);

        db.Statements = [];
        await cache.RefreshIfChangedInDatabase();
        await settle();
        expect(db.FilteredUserReads).toHaveLength(0); // retried once only

        // A retry whose wait gives up again is dropped, not deferred a second time.
        const provider = fakeProvider();
        await cache.Refresh(provider);
        db.Statements = [];
        const published = store.Published.length;
        const second = { TransactionDepth: 1 };
        raise('MJ: Users', 'save', { ID: C }, { SaveSubType: 'update', Writer: second });
        await until(() => store.Published.length === published + 1, 'the second reload after the wait gave up');
        expect(db.FilteredUserReads).toHaveLength(1);
        (provider as unknown as { TransactionDepth: number }).TransactionDepth = 1; // test double: the retry's wait gives up too
        second.TransactionDepth = 0;
        db.Statements = [];
        await cache.RefreshIfChangedInDatabase();
        await until(() => store.Published.length === published + 2, 'the retry, after its wait gave up');
        expect(db.FilteredUserReads).toHaveLength(1);
        (provider as unknown as { TransactionDepth: number }).TransactionDepth = 0;
        db.Statements = [];
        await cache.RefreshIfChangedInDatabase();
        await settle();
        expect(db.FilteredUserReads).toHaveLength(0);
    });

    it('recovers a delayed label on a private server after another local save', async () => {
        store.SharedAcrossProcesses = false;
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        UserCache.MaxTransactionWaits = 2;
        UserCache.TransactionWaitMs = 5;
        const writer = { TransactionDepth: 1 };
        const at = db.Newest as Date;
        raise('MJ: Users', 'save', { ID: B }, { SaveSubType: 'update', Writer: writer });
        await until(() => db.FilteredUserReads.length > 0, 'first targeted read');
        await settle();
        db.PutUserAt(B, 'edited@example.org', true, at);
        writer.TransactionDepth = 0;
        db.PutUser(D, 'other@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await settle();
        await tickAfterReconcileInterval();
        await settle();
        expect(cache.UserByID(B)?.Email).toBe('edited@example.org');
    });

    it('a private server catches a deactivation whose transaction outlasted the wait, with no further save and no tick', async () => {
        store.SharedAcrossProcesses = false;
        UserCache.MaxTransactionWaits = 2;
        UserCache.TransactionWaitMs = 5;
        const writer = { TransactionDepth: 1 };
        const at = db.Users.get(B)?.__mj_UpdatedAt as Date;
        raise('MJ: Users', 'save', { ID: B }, { SaveSubType: 'update', Writer: writer });
        await until(() => db.FilteredUserReads.length > 0, 'the read after the wait gave up');
        await settle();
        expect(cache.UserByID(B)?.IsActive).toBe(true);
        db.PutUserAt(B, 'grace@example.org', false, at);
        writer.TransactionDepth = 0;
        await until(() => cache.UserByID(B)?.IsActive === false, 'the deferred re-read');
        expect(db.FullUserReads).toBe(0);
        expect(db.Statements.filter((sql) => sql.includes('UNION ALL'))).toHaveLength(0); // no stamp query
    });

    it('a private server catches a role rename whose transaction outlasted the wait, after a save of another user', async () => {
        store.SharedAcrossProcesses = false;
        UserCache.MaxTransactionWaits = 2;
        UserCache.TransactionWaitMs = 5;
        const writer = { TransactionDepth: 1 };
        raise('MJ: Roles', 'save', { ID: MEMBER_ROLE, Name: 'New label' }, { SaveSubType: 'update', ChangedFieldNames: ['Name'], Writer: writer });
        await until(() => db.FullUserReads === 1, 'the full reload after the wait gave up');
        await settle();
        expect(roleNames(cache.UserByID(A))).toEqual(['Member']);
        db.RenameRole(MEMBER_ROLE, 'New label');
        writer.TransactionDepth = 0;
        db.PutUser(D, 'd@example.org');
        raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create' });
        await until(() => roleNames(cache.UserByID(A))[0] === 'New label', 'the deferred full reload');
        expect(cache.UserByID(D)?.Email).toBe('d@example.org');
    });

    it('a role rename waits for its writer\'s transaction before reloading', async () => {
        const writer = { TransactionDepth: 1 };
        raise('MJ: Roles', 'save', { ID: MEMBER_ROLE, Name: 'New label' }, { SaveSubType: 'update', ChangedFieldNames: ['Name'], Writer: writer });
        await settle();
        expect(db.FullUserReads).toBe(0);
        db.RenameRole(MEMBER_ROLE, 'New label');
        writer.TransactionDepth = 0;
        await until(() => db.FullUserReads === 1, 'the reload after commit');
        expect(roleNames(cache.UserByID(A))).toEqual(['New label']);
    });

    it('a role rename with no other change is found by the stamp\'s role definitions', async () => {
        await cache.RefreshIfChangedInDatabase(true); // records the stamp
        db.RenameRole(MEMBER_ROLE, 'New label'); // no user or assignment row moves
        db.Statements = [];
        expect(await cache.RefreshIfChangedInDatabase(true)).toBe(true);
        expect(roleNames(cache.UserByID(A))).toEqual(['New label']);
    });

    describe('a writer with a commit hook', () => {
        it('reloads after the commit, with no read before it', async () => {
            const writer = new CommitHookWriter();
            raise('MJ: Users', 'save', { ID: B }, { SaveSubType: 'update', Writer: writer });
            await settle();
            expect(db.Statements).toHaveLength(0);
            expect(writer.Queued).toBe(1);
            db.PutUser(B, 'grace@example.org', false);
            await writer.Commit();
            await until(() => cache.UserByID(B)?.IsActive === false, 'the reload after commit');
            expect(db.FilteredUserReads).toHaveLength(1);
            expect(db.FullUserReads).toBe(0);
        });

        it('a long outer commit is never read early, however long it outlasts the wait', async () => {
            UserCache.MaxTransactionWaits = 2;
            UserCache.TransactionWaitMs = 5;
            const writer = new CommitHookWriter();
            raise('MJ: Users', 'save', { ID: B }, { SaveSubType: 'update', Writer: writer });
            await settle();
            await settle();
            expect(db.Statements).toHaveLength(0);
            db.PutUser(B, 'late@example.org');
            await writer.Commit();
            await until(() => cache.UserByID(B)?.Email === 'late@example.org', 'the reload after commit');
            expect(db.FilteredUserReads).toHaveLength(1);
        });

        it('a rolled-back write costs no read and no announcement', async () => {
            const writer = new CommitHookWriter();
            raise('MJ: Users', 'save', { ID: B }, { SaveSubType: 'update', Writer: writer });
            raise('MJ: Roles', 'save', { ID: MEMBER_ROLE, Name: 'x' }, { SaveSubType: 'update', ChangedFieldNames: ['Name'], Writer: writer });
            writer.Rollback();
            await settle();
            expect(db.Statements).toHaveLength(0);
            expect(store.Published).toHaveLength(0);
        });

        it('a role rename reloads everyone after the commit', async () => {
            const writer = new CommitHookWriter();
            raise('MJ: Roles', 'save', { ID: MEMBER_ROLE, Name: 'New label' }, { SaveSubType: 'update', ChangedFieldNames: ['Name'], Writer: writer });
            db.RenameRole(MEMBER_ROLE, 'New label');
            await settle();
            expect(db.FullUserReads).toBe(0);
            await writer.Commit();
            await until(() => roleNames(cache.UserByID(A))[0] === 'New label', 'the full reload after commit');
        });

        it('an ordinary save on a quiet private server issues the same two reads and nothing periodic', async () => {
            store.SharedAcrossProcesses = false;
            cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
            const writer = new CommitHookWriter();
            db.PutUser(D, 'ordinary@example.org');
            raise('MJ: Users', 'save', { ID: D }, { SaveSubType: 'create', Writer: writer });
            await writer.Commit();
            await until(() => cache.UserByID(D)?.Email === 'ordinary@example.org', 'the reload');
            await settle();
            expect(db.Statements).toHaveLength(2); // the user row and its roles
            db.Statements = [];
            expect(await tickAfterReconcileInterval()).toBe(false);
            expect(db.Statements).toHaveLength(0);
        });
    });

    describe('a demand-only host (the MCP server)', () => {
        it('refreshes a late label on an active, demand-only host with no timer', async () => {
            cache.SetReconcileInterval(RECONCILE_MS);
            const at = (db.Newest as Date).getTime() - UserCache.StalenessLookbackMs - 1_000;
            db.PutUserAt(C, 'new-name@example.org', true, new Date(at));
            db.PutUser(D, 'd@example.org');
            await cache.RefreshIfChangedInDatabase(true);
            vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 48 * 3600000 });
            await cache.RefreshIfChangedInDatabase(true);
            expect(cache.UserByID(C)?.Email).toBe('new-name@example.org');
        });

        it('sends no query while idle', async () => {
            cache.SetReconcileInterval(RECONCILE_MS);
            vi.useFakeTimers();
            await vi.advanceTimersByTimeAsync(2 * RECONCILE_MS);
            vi.useRealTimers();
            expect(db.Statements).toHaveLength(0);
        });

        it('0 turns the reconcile off on demand too', async () => {
            cache.SetReconcileInterval(0);
            const at = (db.Newest as Date).getTime() - UserCache.StalenessLookbackMs - 1_000;
            db.PutUserAt(C, 'new-name@example.org', true, new Date(at));
            db.PutUser(D, 'd@example.org');
            await cache.RefreshIfChangedInDatabase(true);
            vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 48 * 3600000 });
            await cache.RefreshIfChangedInDatabase(true);
            expect(cache.UserByID(C)?.Email).toBe('linus@example.org');
        });
    });

    describe('a change that needs a full reload while an older one is reading', () => {
        /** Releases whatever hold a case left in place, so a failing case cannot stall the ones after it. */
        let releaseHold: (() => void) | null = null;
        afterEach(() => {
            releaseHold?.();
            releaseHold = null;
        });

        /** Holds the next unfiltered user read after its snapshot; returns the release. */
        function holdFullUserRead(): () => void {
            let finish!: () => void;
            db.HoldFullUserRead = new Promise<void>((resolve) => { finish = resolve; });
            releaseHold = () => { db.HoldFullUserRead = null; finish(); };
            return releaseHold;
        }

        it('keeps a bulk update that arrives after a prior full snapshot', async () => {
            store.SharedAcrossProcesses = false;
            const release = holdFullUserRead();
            const pending = cache.RefreshNow();
            try {
                await until(() => db.FullUserReads > 0, 'held full snapshot');
                for (let i = 0; i <= UserCache.MaxUsersPerPartialRefresh; i++) {
                    const id = crowdID(i);
                    db.PutUser(id, 'bulk' + i + '@example.org');
                    raise('MJ: Users', 'save', { ID: id }, { SaveSubType: 'create' });
                }
                await settle();
            } finally {
                release();
                await pending;
            }
            await until(() => cache.UserByID(crowdID(0))?.Email === 'bulk0@example.org', 'the trailing full reload');
            for (let i = 0; i <= UserCache.MaxUsersPerPartialRefresh; i++) {
                expect(cache.UserByID(crowdID(i))?.Email).toBe('bulk' + i + '@example.org');
            }
            expect(db.FullUserReads).toBe(2);
        });

        it.each([200, 201])('explicitly refreshes a batch of %i after a prior full snapshot', async (size) => {
            store.SharedAcrossProcesses = false;
            const release = holdFullUserRead();
            const pending = cache.RefreshNow();
            let requested: Promise<void> | undefined;
            try {
                await until(() => db.FullUserReads > 0, 'held full snapshot');
                for (let i = 0; i < size; i++) {
                    db.PutUser(crowdID(i), 'bulk' + i + '@example.org');
                }
                requested = cache.RefreshUsers(Array.from({ length: size }, (_, i) => crowdID(i)));
                await settle();
            } finally {
                release();
                await pending;
                await requested;
            }
            await settle();
            expect(cache.UserByID(crowdID(0))?.Email).toBe('bulk0@example.org');
            expect(cache.UserByID(crowdID(size - 1))?.Email).toBe('bulk' + (size - 1) + '@example.org');
        });

        it('a second bulk deactivation during the first one\'s reload is applied too, without Redis', async () => {
            store.SharedAcrossProcesses = false;
            const group = (g: number): string[] => Array.from({ length: 201 }, (_, i) => crowdID(g * 1000 + i));
            for (const id of [...group(1), ...group(2)]) db.PutUser(id, id + '@example.org');
            await cache.RefreshNow();
            db.Statements = [];
            const release = holdFullUserRead();
            try {
                for (const id of group(1)) {
                    db.PutUser(id, id + '@example.org', false);
                    raise('MJ: Users', 'save', { ID: id }, { SaveSubType: 'update' });
                }
                await until(() => db.FullUserReads === 1, 'the first bulk reload is reading');
                for (const id of group(2)) {
                    db.PutUser(id, id + '@example.org', false);
                    raise('MJ: Users', 'save', { ID: id }, { SaveSubType: 'update' });
                }
                await settle();
            } finally {
                release();
            }
            await until(() => db.FullUserReads === 2, 'the trailing reload');
            await until(() => group(2).every((id) => cache.UserByID(id)?.IsActive === false), 'the second group inactive');
            expect(group(1).filter((id) => cache.UserByID(id)?.IsActive !== false)).toEqual([]);
        });

        it('a role renamed while a full reload reads the role assignments is picked up', async () => {
            store.SharedAcrossProcesses = false;
            let finish!: () => void;
            db.HoldFullRoleRead = new Promise<void>((resolve) => { finish = resolve; });
            const pending = cache.RefreshNow();
            try {
                await until(() => db.FullRoleReads > 0, 'held role snapshot');
                db.RenameRole(MEMBER_ROLE, 'New label');
                raise('MJ: Roles', 'save', { ID: MEMBER_ROLE, Name: 'New label' }, { SaveSubType: 'update', ChangedFieldNames: ['Name'] });
                await settle();
            } finally {
                db.HoldFullRoleRead = null;
                finish();
                await pending;
            }
            await until(() => roleNames(cache.UserByID(A))[0] === 'New label', 'the trailing full reload');
        });

        it('requests arriving during one held read share one trailing read; plain RefreshNow callers still join', async () => {
            store.SharedAcrossProcesses = false;
            const release = holdFullUserRead();
            const pending = cache.RefreshNow();
            await until(() => db.FullUserReads > 0, 'held full snapshot');
            const joined = cache.RefreshNow();
            const first = cache.RefreshUsers(Array.from({ length: 201 }, (_, i) => crowdID(i)));
            const second = cache.RefreshUsers(Array.from({ length: 201 }, (_, i) => crowdID(500 + i)));
            release();
            await Promise.all([pending, joined, first, second]);
            expect(db.FullUserReads).toBe(2);
        });

        it('a request before the read in flight issued its user query joins it', async () => {
            store.SharedAcrossProcesses = false;
            let releaseRoles!: () => void;
            db.HoldNextFilteredRoleRead = new Promise<void>((resolve) => { releaseRoles = resolve; });
            const perUser = cache.RefreshUsers([B]); // the full reload waits for this per-user read first
            await until(() => db.FilteredRoleReadHeld, 'held per-user read');
            const full = cache.RefreshNow();
            const fresh = cache.RefreshUsers(Array.from({ length: 201 }, (_, i) => crowdID(i)));
            releaseRoles();
            await Promise.all([perUser, full, fresh]);
            expect(db.FullUserReads).toBe(1);
        });

        it('a trailing read that fails rejects, so the batch is retried and applied', async () => {
            store.SharedAcrossProcesses = false;
            const release = holdFullUserRead();
            const pending = cache.RefreshNow();
            await until(() => db.FullUserReads > 0, 'held full snapshot');
            for (let i = 0; i <= UserCache.MaxUsersPerPartialRefresh; i++) {
                db.PutUser(crowdID(i), 'bulk' + i + '@example.org');
                raise('MJ: Users', 'save', { ID: crowdID(i) }, { SaveSubType: 'create' });
            }
            await settle();
            db.FailFullUserReads = 1; // the trailing read fails
            release();
            await pending;
            await until(() => cache.UserByID(crowdID(0))?.Email === 'bulk0@example.org', 'the retried reload');
            expect(db.FullUserReads).toBe(3);
        });

        it('a host reloadAll is called once the older read settles, not joined to it', async () => {
            store.SharedAcrossProcesses = false;
            const release = holdFullUserRead();
            const pending = cache.RefreshNow();
            await until(() => db.FullUserReads > 0, 'held full snapshot');
            let calledWhileReading: boolean | undefined;
            const reloadAll = vi.fn(async () => {
                calledWhileReading = db.HoldFullUserRead !== null;
                await cache.RefreshNow();
            });
            const requested = cache.RefreshUsers(Array.from({ length: 201 }, (_, i) => crowdID(i)), reloadAll);
            await settle();
            expect(reloadAll).not.toHaveBeenCalled();
            release();
            await Promise.all([pending, requested]);
            expect(reloadAll).toHaveBeenCalledOnce();
            expect(calledWhileReading).toBe(false);
            expect(db.FullUserReads).toBe(2);
        });
    });

    it('an ordinary single-user edit triggers no full reload', async () => {
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        db.PutUser(B, 'grace@example.org', false);
        raise('MJ: Users', 'save', { ID: B }, { SaveSubType: 'update', ChangedFieldNames: ['IsActive'] });
        await until(() => store.Published.length === 1, 'local publish');
        await cache.RefreshIfChangedInDatabase();
        expect(db.FullUserReads).toBe(0);
        expect(cache.UserByID(B)?.IsActive).toBe(false);
    });

    it('reconcile 0 disables the sweep', async () => {
        cache.StartStalenessChecks(CHECK_MS, 0);
        expect(await tickAfterReconcileInterval()).toBe(false);
        expect(db.FullUserReads).toBe(0);
    });

    it('the reconcile does not run before its interval', async () => {
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + RECONCILE_MS - 1 });
        expect(await cache.RefreshIfChangedInDatabase()).toBe(false);
        expect(db.FullUserReads).toBe(0);
    });

    it("the reconcile calls the instance's RefreshNow, so a host wrapper is used", async () => {
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        const wrapper = vi.spyOn(cache, 'RefreshNow').mockResolvedValue(undefined);
        await tickAfterReconcileInterval();
        expect(wrapper).toHaveBeenCalledTimes(1);
        expect(db.FullUserReads).toBe(0);
    });

    it('a failed reconcile run is retried at the next tick', async () => {
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        db.PutUserAt(C, 'new-name@example.org', true, new Date(0)); // outside any lookback: only the reconcile finds it
        db.FailFullUserReads = 1;
        expect(await tickAfterReconcileInterval()).toBe(false);
        expect(db.FullUserReads).toBe(1);
        expect(await cache.RefreshIfChangedInDatabase()).toBe(true);
        expect(db.FullUserReads).toBe(2);
        expect(cache.UserByID(C)?.Email).toBe('new-name@example.org');
        db.Statements = [];
        expect(await cache.RefreshIfChangedInDatabase()).toBe(false); // done: the next reconcile is an interval away
        expect(db.FullUserReads).toBe(0);
    });

    it('a single-process trusted cache never runs the reconcile', async () => {
        store.SharedAcrossProcesses = false;
        cache.StartStalenessChecks(CHECK_MS, RECONCILE_MS);
        expect(await tickAfterReconcileInterval()).toBe(false);
        expect(db.Statements).toHaveLength(0);
    });
});
