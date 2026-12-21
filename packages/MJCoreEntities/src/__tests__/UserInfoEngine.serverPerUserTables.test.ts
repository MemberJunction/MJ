import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    SetProvider,
    type ApplicationInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';
import { UserInfoEngine } from '../engines/UserInfoEngine';

/**
 * MJ-127: `UserInfoEngine` holds per-user row sets for workspaces, user applications, and
 * user favorites (notifications, settings, and notification preferences are already excluded
 * on servers). A browser (`ProviderType === 'Network'`) loads them filtered to its own user;
 * a server process (`ProviderType === 'Database'`) must not load them into shared memory,
 * answers the sync accessors empty (logging once per accessor), serves per-user reads through
 * `Load*ForUser`, and runs application mutators against the target user's database rows.
 */
const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const ESCAPED_USER = "user'quote";

const APP_HOME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const APP_ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const APP_ANALYTICS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';

const SERVER_TABLES = ['MJ: Application Roles', 'MJ: User Notification Types'];
const CLIENT_BASE_TABLES = [
    'MJ: Application Roles',
    'MJ: User Applications',
    'MJ: User Favorites',
    'MJ: User Notification Types',
    'MJ: Workspaces',
];
const CLIENT_SENSITIVE_TABLES = [
    'MJ: User Notification Preferences',
    'MJ: User Notifications',
    'MJ: User Settings',
];

type Row = Record<string, unknown>; // view row boundary in test double

class FakeUserApplication {
    ID = '';
    UserID = '';
    ApplicationID = '';
    Application = '';
    Sequence = 0;
    IsActive = true;
    IsSaved = false;
    Saves = 0;
    Deletes = 0;
    LatestResult: { CompleteMessage: string; Message?: string } | null = null;
    private readonly store: FakeUserApplication[];

    constructor(store: FakeUserApplication[], init?: Partial<FakeUserApplication>) {
        this.store = store;
        if (init) {
            Object.assign(this, init);
        }
    }

    NewRecord(): void {
        this.IsSaved = false;
        if (!this.ID) {
            this.ID = `ua-new-${this.store.length + 1}-${Math.random().toString(36).slice(2, 6)}`;
        }
    }

    async Save(): Promise<boolean> {
        this.Saves += 1;
        this.IsSaved = true;
        if (!this.store.includes(this)) {
            this.store.push(this);
        }
        return true;
    }

    async Delete(): Promise<boolean> {
        this.Deletes += 1;
        const idx = this.store.indexOf(this);
        if (idx >= 0) {
            this.store.splice(idx, 1);
        }
        return true;
    }
}

class FakeWorkspace {
    ID = '';
    UserID = '';
    Name = '';
    constructor(init: Partial<FakeWorkspace>) {
        Object.assign(this, init);
    }
}

class FakeUserFavorite {
    ID = '';
    UserID = '';
    EntityID = '';
    RecordID = '';
    __mj_CreatedAt: Date = new Date();
    constructor(init: Partial<FakeUserFavorite>) {
        Object.assign(this, init);
    }
    Get(field: string): unknown {
        return Reflect.get(this, field);
    }
}

interface Read {
    EntityName: string;
    Filter: string;
    OrderBy: string;
    BypassCache: boolean;
    Batched: boolean;
    ContextUser: UserInfo | undefined;
}

const filterText = (params: RunViewParams): string => (typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '');

const parseUserIdFilter = (filter: string): string | null => {
    const match = /^UserID='((?:[^']|'')*)'$/.exec(filter);
    return match ? match[1].replace(/''/g, "'") : null;
};

class FakeProvider {
    Reads: Read[] = [];
    CreatedApps: FakeUserApplication[] = [];
    UserApplicationRows: FakeUserApplication[] = [];
    WorkspaceRows: FakeWorkspace[] = [];
    FavoriteRows: FakeUserFavorite[] = [];
    BatchRows = new Map<string, Row[]>();
    FailRunViewEntities = new Set<string>();
    ThrowRunViewEntities = new Set<string>();
    BeforeRunView: ((params: RunViewParams, user?: UserInfo) => Promise<void>) | null = null;
    Applications: ApplicationInfo[] = [];
    readonly InstanceConnectionString: string;
    readonly Entities: object[] = [];
    CurrentUser: UserInfo;
    readonly ProviderType: 'Database' | 'Network' | undefined;

    constructor(providerType: 'Database' | 'Network' | undefined, currentUser: UserInfo, label: string) {
        this.ProviderType = providerType;
        this.CurrentUser = currentUser;
        this.InstanceConnectionString = `fake://${label}`;
    }

    EntityByName(name: string): object {
        return {
            Name: name,
            AllowCaching: false,
            Fields: [],
            PrimaryKeys: [{ Name: 'ID' }],
            FieldLevelSecurityApplies: false,
            GetUserPermisions: (): { CanRead: boolean } => ({ CanRead: true }),
        };
    }

    private note(params: RunViewParams, batched: boolean, contextUser?: UserInfo): void {
        this.Reads.push({
            EntityName: params.EntityName ?? '',
            Filter: filterText(params),
            OrderBy: typeof params.OrderBy === 'string' ? params.OrderBy : '',
            BypassCache: params.BypassCache === true,
            Batched: batched,
            ContextUser: contextUser,
        });
    }

    private rowsForEntity(entityName: string, filter: string): Row[] {
        const requestedUserId = parseUserIdFilter(filter);
        const matchUser = (rowUserId: string): boolean => !requestedUserId || UUIDsEqual(rowUserId, requestedUserId);

        if (entityName === 'MJ: User Applications') {
            return this.UserApplicationRows.filter((r) => matchUser(r.UserID)) as unknown as Row[];
        }
        if (entityName === 'MJ: Workspaces') {
            return this.WorkspaceRows.filter((r) => matchUser(r.UserID)) as unknown as Row[];
        }
        if (entityName === 'MJ: User Favorites') {
            return this.FavoriteRows.filter((r) => matchUser(r.UserID)) as unknown as Row[];
        }
        return this.BatchRows.get(entityName) ?? [];
    }

    async RunViews(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<Row>[]> {
        return params.map((p) => {
            this.note(p, true, contextUser);
            const rows = this.rowsForEntity(p.EntityName ?? '', filterText(p));
            return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as unknown as RunViewResult<Row>;
        });
    }

    async RunView(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<Row>> {
        this.note(params, false, contextUser);
        if (this.BeforeRunView) {
            await this.BeforeRunView(params, contextUser);
        }
        const entityName = params.EntityName ?? '';
        if (this.ThrowRunViewEntities.has(entityName)) {
            throw new Error(`simulated throw for ${entityName}`);
        }
        if (this.FailRunViewEntities.has(entityName)) {
            return {
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ErrorMessage: `simulated failure for ${entityName}`,
            } as unknown as RunViewResult<Row>;
        }
        const rows = this.rowsForEntity(entityName, filterText(params));
        return {
            Success: true,
            Results: rows,
            RowCount: rows.length,
            TotalRowCount: rows.length,
        } as unknown as RunViewResult<Row>;
    }

    async GetEntityObject(entityName: string): Promise<FakeUserApplication> {
        if (entityName !== 'MJ: User Applications') {
            throw new Error(`unexpected entity ${entityName}`);
        }
        const created = new FakeUserApplication(this.UserApplicationRows);
        this.CreatedApps.push(created);
        return created;
    }

    get BatchedTablesRead(): string[] {
        return [...new Set(this.Reads.filter((r) => r.Batched).map((r) => r.EntityName))].sort();
    }

    get AllTablesRead(): string[] {
        return [...new Set(this.Reads.map((r) => r.EntityName))].sort();
    }
}

const userOf = (id: string): UserInfo => ({ ID: id, Email: `${id.slice(0, 4)}@example.org`, UserRoles: [] }) as unknown as UserInfo;
const asProvider = (p: FakeProvider): IMetadataProvider => p as unknown as IMetadataProvider;
const asApps = (apps: Array<Partial<ApplicationInfo> & Pick<ApplicationInfo, 'ID' | 'Name'>>): ApplicationInfo[] =>
    apps as unknown as ApplicationInfo[];

function providerOf(kind: 'Database' | 'Network' | undefined, label: string): FakeProvider {
    const provider = new FakeProvider(kind, userOf(ALICE), label);
    SetProvider(asProvider(provider));
    return provider;
}

function newEngine(): UserInfoEngine {
    const store = GetGlobalObjectStore() as Record<string, unknown> | null;
    if (store) {
        delete store.___SINGLETON__UserInfoEngine;
    }
    return UserInfoEngine.Instance;
}

let seq = 0;
let statusLines: string[] = [];

beforeEach(() => {
    seq += 1;
    statusLines = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        statusLines.push(args.map(String).join(' '));
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('UserInfoEngine per-user tables on a server (MJ-127)', () => {
    it('a server Config loads notification types and application roles, and none of workspaces, user applications or user favorites', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        Reflect.set(engine, '_workspaces', [{ ID: 'w-stale' }]);
        Reflect.set(engine, '_userApplications', [{ ID: 'ua-stale' }]);
        Reflect.set(engine, '_userFavorites', [{ ID: 'uf-stale' }]);

        await engine.Config(false, userOf(ALICE), asProvider(provider));

        expect(engine.Loaded).toBe(true);
        expect(provider.AllTablesRead).toEqual(SERVER_TABLES);
        expect(provider.Reads.every((r) => r.Filter === '')).toBe(true);
        expect(Reflect.get(engine, '_workspaces')).toEqual([]);
        expect(Reflect.get(engine, '_userApplications')).toEqual([]);
        expect(Reflect.get(engine, '_userFavorites')).toEqual([]);

        // Subsequent Config for a different user reads nothing again
        const readsBefore = provider.Reads.length;
        await engine.Config(false, userOf(BOB), asProvider(provider));
        expect(provider.Reads.length).toBe(readsBefore);

        // Explicit refresh re-reads only the two global tables with BypassCache
        provider.Reads = [];
        await engine.Config(true, userOf(BOB), asProvider(provider));
        expect(provider.AllTablesRead).toEqual(SERVER_TABLES);
        expect(provider.Reads.every((r) => r.BypassCache)).toBe(true);
        expect(engine.NotificationTypes).toEqual([]);
        expect(engine.ApplicationRoles).toEqual([]);
        expect(statusLines.filter((line) => line.includes('(MJ-127)'))).toEqual([]);
    });

    it('Workspaces, UserApplications, UserFavorites, AllUserApplications and GetUserApplicationsForUser return no rows on a server, and each logs once', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));

        // Seed internal arrays to prove the server guards refuse to expose them even if populated
        Reflect.set(engine, '_workspaces', [new FakeWorkspace({ ID: 'w-1', UserID: ALICE, Name: 'Default' })]);
        Reflect.set(engine, '_userApplications', [
            new FakeUserApplication([], { ID: 'ua-1', UserID: ALICE, ApplicationID: APP_HOME, Application: 'Home', Sequence: 0, IsActive: true }),
        ]);
        Reflect.set(engine, '_userFavorites', [
            new FakeUserFavorite({ ID: 'f-1', UserID: ALICE, EntityID: 'e-1', RecordID: 'r-1' }),
        ]);

        for (let i = 0; i < 3; i++) {
            expect(engine.Workspaces).toEqual([]);
            expect(engine.CurrentWorkspace).toBeNull();
            expect(engine.UserApplications).toEqual([]);
            expect(engine.ActiveUserApplications).toEqual([]);
            expect(engine.UserFavorites).toEqual([]);
            expect(engine.AllUserApplications).toEqual([]);
            expect(engine.GetUserApplicationsForUser(BOB)).toEqual([]);
        }

        const notices = statusLines.filter((line) => line.includes('(MJ-127)'));
        expect(notices).toHaveLength(5);
        expect(new Set(notices).size).toBe(5);
        expect(notices.some((line) => line.includes('UserInfoEngine.Workspaces') && line.includes('MJ: Workspaces'))).toBe(true);
        expect(notices.some((line) => line.includes('UserInfoEngine.UserApplications') && line.includes('MJ: User Applications'))).toBe(true);
        expect(notices.some((line) => line.includes('UserInfoEngine.UserFavorites') && line.includes('MJ: User Favorites'))).toBe(true);
        expect(notices.some((line) => line.includes('UserInfoEngine.AllUserApplications') && line.includes('MJ: User Applications'))).toBe(true);
        expect(notices.some((line) => line.includes('UserInfoEngine.GetUserApplicationsForUser') && line.includes('MJ: User Applications'))).toBe(true);
    });

    it('LoadWorkspacesForUser / LoadUserApplicationsForUser / LoadUserFavoritesForUser read one user\'s rows as that user, escaped', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        provider.Applications = asApps([
            { ID: APP_HOME, Name: 'Home', DefaultSequence: -1, DefaultForNewUser: true, Status: 'Active' },
            { ID: APP_ADMIN, Name: 'Admin', DefaultSequence: 100, DefaultForNewUser: false, Status: 'Active' },
            { ID: APP_ANALYTICS, Name: 'Analytics', DefaultSequence: 100, DefaultForNewUser: false, Status: 'Active' },
        ]);
        const targetUser = userOf(ESCAPED_USER);
        const otherUser = userOf(BOB);

        provider.WorkspaceRows.push(
            new FakeWorkspace({ ID: 'w-esc', UserID: ESCAPED_USER, Name: 'Escaped WS' }),
            new FakeWorkspace({ ID: 'w-bob', UserID: BOB, Name: 'Bob WS' }),
        );
        provider.UserApplicationRows.push(
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-2',
                UserID: ESCAPED_USER,
                ApplicationID: APP_ADMIN,
                Application: 'Admin',
                Sequence: 1,
                IsActive: true,
            }),
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-3',
                UserID: ESCAPED_USER,
                ApplicationID: APP_ANALYTICS,
                Application: 'Analytics',
                Sequence: 0,
                IsActive: true,
            }),
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-1',
                UserID: ESCAPED_USER,
                ApplicationID: APP_HOME,
                Application: 'Home',
                Sequence: 0,
                IsActive: true,
            }),
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-bob',
                UserID: BOB,
                ApplicationID: APP_ADMIN,
                Application: 'Admin',
                Sequence: 0,
                IsActive: true,
            }),
        );
        provider.FavoriteRows.push(
            new FakeUserFavorite({ ID: 'fav-old', UserID: ESCAPED_USER, __mj_CreatedAt: new Date('2026-01-01T00:00:00Z') }),
            new FakeUserFavorite({ ID: 'fav-new', UserID: ESCAPED_USER, __mj_CreatedAt: new Date('2026-06-01T00:00:00Z') }),
            new FakeUserFavorite({ ID: 'fav-mid', UserID: ESCAPED_USER, __mj_CreatedAt: new Date('2026-03-01T00:00:00Z') }),
            new FakeUserFavorite({ ID: 'fav-bob', UserID: BOB, __mj_CreatedAt: new Date('2026-12-01T00:00:00Z') }),
        );

        const engine = newEngine();
        await engine.Config(false, otherUser, asProvider(provider));
        provider.Reads = [];

        const workspaces = await engine.LoadWorkspacesForUser(targetUser, asProvider(provider));
        const apps = await engine.LoadUserApplicationsForUser(targetUser, asProvider(provider));
        const favorites = await engine.LoadUserFavoritesForUser(targetUser, asProvider(provider));

        expect(workspaces.map((w) => w.ID)).toEqual(['w-esc']);
        // Sequence 0 tie broken by DefaultSequence (-1 for Home beats 100 for Analytics), then Sequence 1 (Admin)
        expect(apps.map((a) => a.Application)).toEqual(['Home', 'Analytics', 'Admin']);
        // Favorites sorted newest first
        expect(favorites.map((f) => f.ID)).toEqual(['fav-new', 'fav-mid', 'fav-old']);

        expect(provider.Reads).toHaveLength(3);
        for (const read of provider.Reads) {
            expect(read.Filter).toBe("UserID='user''quote'");
            expect(read.ContextUser).toBe(targetUser);
        }

        // Failed RunViews return [] and log errors rather than throwing
        provider.FailRunViewEntities.add('MJ: Workspaces');
        provider.FailRunViewEntities.add('MJ: User Applications');
        provider.FailRunViewEntities.add('MJ: User Favorites');
        expect(await engine.LoadWorkspacesForUser(targetUser, asProvider(provider))).toEqual([]);
        expect(await engine.LoadUserApplicationsForUser(targetUser, asProvider(provider))).toEqual([]);
        expect(await engine.LoadUserFavoritesForUser(targetUser, asProvider(provider))).toEqual([]);
    });

    it('InstallApplication twice for one user on a server inserts one row', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        const alice = userOf(ALICE);
        await engine.Config(false, alice, asProvider(provider));

        const first = await engine.InstallApplication(APP_HOME, alice);
        const second = await engine.InstallApplication(APP_HOME, alice);

        expect(first).not.toBeNull();
        expect(second).toBe(first);
        expect(provider.CreatedApps).toHaveLength(1);
        expect(provider.CreatedApps[0].Saves).toBe(1);
        expect(provider.UserApplicationRows.filter((r) => UUIDsEqual(r.UserID, ALICE))).toHaveLength(1);
        expect(Reflect.get(engine, '_userApplications')).toEqual([]);
    });

    it('re-enabling an application on a server takes max+1 of that user\'s database rows as its Sequence', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const alice = userOf(ALICE);
        const bob = userOf(BOB);
        const disabledApp = new FakeUserApplication(provider.UserApplicationRows, {
            ID: 'ua-disabled',
            UserID: ALICE,
            ApplicationID: APP_ANALYTICS,
            Sequence: 999,
            IsActive: false,
        });
        provider.UserApplicationRows.push(
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-a1',
                UserID: ALICE,
                ApplicationID: APP_HOME,
                Sequence: 2,
                IsActive: true,
            }),
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-a2',
                UserID: ALICE,
                ApplicationID: APP_ADMIN,
                Sequence: 5,
                IsActive: true,
            }),
            disabledApp,
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-b1',
                UserID: BOB,
                ApplicationID: APP_HOME,
                Sequence: 100,
                IsActive: true,
            }),
        );

        const engine = newEngine();
        await engine.Config(false, alice, asProvider(provider));

        const ok = await engine.EnableApplication(APP_ANALYTICS, alice);

        expect(ok).toBe(true);
        expect(disabledApp.IsActive).toBe(true);
        expect(disabledApp.Sequence).toBe(6);
        expect(disabledApp.Saves).toBe(1);
        expect(Reflect.get(engine, '_userApplications')).toEqual([]);

        // Disable and re-enable via InstallApplication takes the updated max+1 as well
        expect(await engine.DisableApplication(APP_ANALYTICS, alice)).toBe(true);
        expect(disabledApp.IsActive).toBe(false);
        disabledApp.Sequence = 999;
        const reinstalled = await engine.InstallApplication(APP_ANALYTICS, alice);
        expect(reinstalled).toBe(disabledApp);
        expect(disabledApp.IsActive).toBe(true);
        expect(disabledApp.Sequence).toBe(6);

        // Uninstall deletes from DB without touching _userApplications
        expect(await engine.UninstallApplication(APP_ANALYTICS, alice)).toBe(true);
        expect(disabledApp.Deletes).toBe(1);
        expect(provider.UserApplicationRows.some((r) => r.ID === 'ua-disabled')).toBe(false);
        expect(Reflect.get(engine, '_userApplications')).toEqual([]);
    });

    it('CreateDefaultApplications for two users on a server leaves the process-wide arrays empty', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        provider.Applications = asApps([
            { ID: APP_HOME, Name: 'Home', DefaultForNewUser: true, Status: 'Active', DefaultSequence: 0 },
            { ID: APP_ANALYTICS, Name: 'Analytics', DefaultForNewUser: true, Status: 'Active', DefaultSequence: 1 },
        ]);
        const engine = newEngine();
        const alice = userOf(ALICE);
        const bob = userOf(BOB);
        await engine.Config(false, alice, asProvider(provider));

        const aliceCreated = await engine.CreateDefaultApplications(alice);
        const bobCreated = await engine.CreateDefaultApplications(bob);

        expect(aliceCreated.map((a) => a.ApplicationID)).toEqual([APP_HOME, APP_ANALYTICS]);
        expect(bobCreated.map((a) => a.ApplicationID)).toEqual([APP_HOME, APP_ANALYTICS]);
        expect(provider.UserApplicationRows).toHaveLength(4);
        expect(Reflect.get(engine, '_workspaces')).toEqual([]);
        expect(Reflect.get(engine, '_userApplications')).toEqual([]);
        expect(Reflect.get(engine, '_userFavorites')).toEqual([]);
    });

    it('concurrent CreateDefaultApplications for two different users on a server creates defaults for both', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        provider.Applications = asApps([
            { ID: APP_HOME, Name: 'Home', DefaultForNewUser: true, Status: 'Active', DefaultSequence: 0 },
        ]);
        const engine = newEngine();
        const alice = userOf(ALICE);
        const bob = userOf(BOB);
        await engine.Config(false, alice, asProvider(provider));

        // Force both RunView calls to overlap in flight before either completes
        let releaseReads!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseReads = resolve;
        });
        let readsStarted = 0;
        provider.BeforeRunView = async () => {
            readsStarted += 1;
            await gate;
        };

        const alicePromise = engine.CreateDefaultApplications(alice);
        const aliceDuplicatePromise = engine.CreateDefaultApplications(userOf(ALICE.toLowerCase()));
        const bobPromise = engine.CreateDefaultApplications(bob);

        // Wait a microtask so both Alice and Bob have entered their DB read while in flight
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(readsStarted).toBe(2); // Alice coalesced with lowercase Alice; Bob started independently

        releaseReads();
        const [aliceRes, aliceDupRes, bobRes] = await Promise.all([alicePromise, aliceDuplicatePromise, bobPromise]);

        expect(aliceRes).toHaveLength(1);
        expect(aliceDupRes).toBe(aliceRes);
        expect(bobRes).toHaveLength(1);
        expect(provider.UserApplicationRows.filter((r) => UUIDsEqual(r.UserID, ALICE))).toHaveLength(1);
        expect(provider.UserApplicationRows.filter((r) => UUIDsEqual(r.UserID, BOB))).toHaveLength(1);
        expect(Reflect.get(engine, '_userApplications')).toEqual([]);
    });

    it('on a server, a failed read of the user\'s applications makes InstallApplication and CreateDefaultApplications write nothing', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        provider.Applications = asApps([
            { ID: APP_HOME, Name: 'Home', DefaultForNewUser: true, Status: 'Active', DefaultSequence: 0 },
        ]);
        const engine = newEngine();
        const alice = userOf(ALICE);
        await engine.Config(false, alice, asProvider(provider));

        provider.FailRunViewEntities.add('MJ: User Applications');

        expect(await engine.InstallApplication(APP_HOME, alice)).toBeNull();
        expect(await engine.EnableApplication(APP_HOME, alice)).toBe(false);
        expect(await engine.DisableApplication(APP_HOME, alice)).toBe(false);
        expect(await engine.UninstallApplication(APP_HOME, alice)).toBe(false);
        expect(await engine.CreateDefaultApplications(alice)).toEqual([]);
        expect(provider.CreatedApps).toEqual([]);
        expect(provider.UserApplicationRows).toEqual([]);
    });

    it('a RunView that throws during an install writes nothing', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        provider.Applications = asApps([
            { ID: APP_HOME, Name: 'Home', DefaultForNewUser: true, Status: 'Active', DefaultSequence: 0 },
        ]);
        const engine = newEngine();
        const alice = userOf(ALICE);
        await engine.Config(false, alice, asProvider(provider));

        provider.ThrowRunViewEntities.add('MJ: User Applications');

        expect(await engine.InstallApplication(APP_HOME, alice)).toBeNull();
        expect(await engine.EnableApplication(APP_HOME, alice)).toBe(false);
        expect(await engine.DisableApplication(APP_HOME, alice)).toBe(false);
        expect(await engine.UninstallApplication(APP_HOME, alice)).toBe(false);
        expect(await engine.CreateDefaultApplications(alice)).toEqual([]);
        expect(provider.CreatedApps).toEqual([]);
        expect(provider.UserApplicationRows).toEqual([]);
    });

    it('mutator reads of user applications bypass the cache', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        provider.Applications = asApps([
            { ID: APP_HOME, Name: 'Home', DefaultForNewUser: true, Status: 'Active', DefaultSequence: 0 },
            { ID: APP_ADMIN, Name: 'Admin', DefaultForNewUser: false, Status: 'Active', DefaultSequence: 1 },
        ]);
        const engine = newEngine();
        const alice = userOf(ALICE);
        await engine.Config(false, alice, asProvider(provider));
        provider.Reads = [];

        await engine.LoadUserApplicationsForUser(alice, asProvider(provider));
        expect(provider.Reads.filter((r) => r.EntityName === 'MJ: User Applications').map((r) => r.BypassCache)).toEqual([false]);

        provider.Reads = [];
        await engine.CreateDefaultApplications(alice);
        await engine.InstallApplication(APP_ADMIN, alice);
        await engine.DisableApplication(APP_ADMIN, alice);
        await engine.EnableApplication(APP_ADMIN, alice);
        await engine.UninstallApplication(APP_ADMIN, alice);

        const mutatorReads = provider.Reads.filter((r) => r.EntityName === 'MJ: User Applications');
        expect(mutatorReads).toHaveLength(5);
        expect(mutatorReads.every((r) => r.BypassCache === true)).toBe(true);
    });
});

describe('UserInfoEngine per-user tables in a browser (MJ-127)', () => {
    it('a browser loads its own user\'s rows for all three, its accessors log nothing, and its mutators behave as before', async () => {
        const provider = providerOf('Network', `browser-${seq}`);
        provider.Applications = asApps([
            { ID: APP_HOME, Name: 'Home', DefaultForNewUser: true, Status: 'Active', DefaultSequence: 0 },
            { ID: APP_ADMIN, Name: 'Admin', DefaultForNewUser: false, Status: 'Active', DefaultSequence: 1 },
        ]);
        const alice = userOf(ALICE);
        const bob = userOf(BOB);
        provider.WorkspaceRows.push(
            new FakeWorkspace({ ID: 'w-alice', UserID: ALICE, Name: 'Alice WS' }),
            new FakeWorkspace({ ID: 'w-bob', UserID: BOB, Name: 'Bob WS' }),
        );
        provider.UserApplicationRows.push(
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-alice-home',
                UserID: ALICE,
                ApplicationID: APP_HOME,
                Application: 'Home',
                Sequence: 0,
                IsActive: true,
            }),
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-bob-home',
                UserID: BOB,
                ApplicationID: APP_HOME,
                Application: 'Home',
                Sequence: 0,
                IsActive: true,
            }),
        );
        provider.FavoriteRows.push(
            new FakeUserFavorite({ ID: 'fav-alice', UserID: ALICE, __mj_CreatedAt: new Date('2026-05-01T00:00:00Z') }),
            new FakeUserFavorite({ ID: 'fav-bob', UserID: BOB, __mj_CreatedAt: new Date('2026-06-01T00:00:00Z') }),
        );

        const engine = newEngine();
        await engine.Config(false, alice, asProvider(provider));

        expect(provider.BatchedTablesRead).toEqual([...CLIENT_BASE_TABLES, ...CLIENT_SENSITIVE_TABLES].sort());
        for (const table of ['MJ: Workspaces', 'MJ: User Applications', 'MJ: User Favorites']) {
            const read = provider.Reads.find((r) => r.EntityName === table);
            expect(read?.Filter).toBe(`UserID='${ALICE}'`);
        }

        expect(engine.Workspaces.map((w) => w.ID)).toEqual(['w-alice']);
        expect(engine.CurrentWorkspace?.ID).toBe('w-alice');
        expect(engine.UserApplications.map((a) => a.ID)).toEqual(['ua-alice-home']);
        expect(engine.ActiveUserApplications.map((a) => a.ID)).toEqual(['ua-alice-home']);
        expect(engine.UserFavorites.map((f) => f.ID)).toEqual(['fav-alice']);
        expect(engine.AllUserApplications.map((a) => a.ID)).toEqual(['ua-alice-home']);
        expect(engine.GetUserApplicationsForUser(ALICE).map((a) => a.ID)).toEqual(['ua-alice-home']);
        expect(statusLines.filter((line) => line.includes('(MJ-127)'))).toEqual([]);

        // Mutators use and update the browser's cached array without re-querying RunView
        provider.Reads = [];
        const installed = await engine.InstallApplication(APP_ADMIN, alice);
        expect(installed).not.toBeNull();
        expect(provider.Reads).toEqual([]);
        expect(engine.UserApplications.map((a) => a.ApplicationID)).toEqual([APP_HOME, APP_ADMIN]);

        expect(await engine.DisableApplication(APP_ADMIN, alice)).toBe(true);
        expect(installed?.IsActive).toBe(false);
        expect(await engine.EnableApplication(APP_ADMIN, alice)).toBe(true);
        expect(installed?.IsActive).toBe(true);
        expect(installed?.Sequence).toBe(1);
        expect(await engine.UninstallApplication(APP_ADMIN, alice)).toBe(true);
        expect(engine.UserApplications.map((a) => a.ApplicationID)).toEqual([APP_HOME]);
        expect(provider.Reads).toEqual([]);
        expect(statusLines.filter((line) => line.includes('(MJ-127)'))).toEqual([]);
    });

    it('a provider with omitted ProviderType (unit-test mocks) is not treated as a server process', async () => {
        const provider = providerOf(undefined, `omitted-${seq}`);
        provider.UserApplicationRows.push(
            new FakeUserApplication(provider.UserApplicationRows, {
                ID: 'ua-alice-home',
                UserID: ALICE,
                ApplicationID: APP_HOME,
                Application: 'Home',
                Sequence: 0,
                IsActive: true,
            }),
        );

        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));

        expect(provider.BatchedTablesRead).toEqual(CLIENT_BASE_TABLES);
        expect(engine.UserApplications).toHaveLength(1);
        expect(statusLines.filter((line) => line.includes('(MJ-127)'))).toEqual([]);
    });
});

describe('UserInfoEngine explicit provider selection (MJ-127)', () => {
    it('uses the selected network provider for the same user', async () => {
        const alice = userOf(ALICE);
        const a = providerOf('Network', 'a');
        const b = new FakeProvider('Network', alice, 'b');
        a.WorkspaceRows.push(new FakeWorkspace({ ID: 'a', UserID: ALICE }));
        b.WorkspaceRows.push(new FakeWorkspace({ ID: 'b', UserID: ALICE }));
        const engine = newEngine();
        await engine.Config(false, alice, asProvider(a));
        const rows = await engine.LoadWorkspacesForUser(alice, asProvider(b));
        expect(rows.map(w => w.ID)).toEqual(['b']);
    });

    it.each([false, true])('reconfiguring the same user with another provider (forceRefresh=%s) does not relabel the cached rows', async (force) => {
        const alice = userOf(ALICE);
        const a = providerOf('Network', 'a');
        const b = new FakeProvider('Network', alice, 'b');
        a.WorkspaceRows.push(new FakeWorkspace({ ID: 'w-a', UserID: ALICE }));
        b.WorkspaceRows.push(new FakeWorkspace({ ID: 'w-b', UserID: ALICE }));
        a.FavoriteRows.push(new FakeUserFavorite({ ID: 'fav-a', UserID: ALICE, __mj_CreatedAt: new Date('2026-05-01T00:00:00Z') }));
        b.FavoriteRows.push(new FakeUserFavorite({ ID: 'fav-b', UserID: ALICE, __mj_CreatedAt: new Date('2026-05-01T00:00:00Z') }));
        a.UserApplicationRows.push(new FakeUserApplication(a.UserApplicationRows, { ID: 'ua-a', UserID: ALICE, ApplicationID: APP_HOME, Sequence: 0 }));
        b.UserApplicationRows.push(new FakeUserApplication(b.UserApplicationRows, { ID: 'ua-b', UserID: ALICE, ApplicationID: APP_ADMIN, Sequence: 0 }));
        const engine = newEngine();
        await engine.Config(false, alice, asProvider(a));
        await engine.Config(force, alice, asProvider(b));

        expect((await engine.LoadWorkspacesForUser(alice, asProvider(b))).map((w) => w.ID)).toEqual(['w-b']);
        expect((await engine.LoadUserFavoritesForUser(alice, asProvider(b))).map((f) => f.ID)).toEqual(['fav-b']);
        expect((await engine.LoadUserApplicationsForUser(alice, asProvider(b))).map((r) => r.ID)).toEqual(['ua-b']);
        // The original binding is kept: A still reads its own rows, from the cache.
        const readsByA = a.Reads.length;
        expect((await engine.LoadWorkspacesForUser(alice, asProvider(a))).map((w) => w.ID)).toEqual(['w-a']);
        expect(a.Reads.length).toBe(readsByA);
    });

    it('breaks sequence ties using the queried catalog', async () => {
        const alice = userOf(ALICE);
        const a = providerOf('Database', 'a');
        const b = new FakeProvider('Database', alice, 'b');
        const apps = (home: number, admin: number) => asApps([
            { ID: APP_HOME, Name: 'Home', DefaultForNewUser: true, Status: 'Active', DefaultSequence: home },
            { ID: APP_ADMIN, Name: 'Admin', DefaultForNewUser: true, Status: 'Active', DefaultSequence: admin },
        ]);
        a.Applications = apps(0, 1);
        b.Applications = apps(1, 0);
        const rows = b.UserApplicationRows;
        for (const id of [APP_HOME, APP_ADMIN]) {
            rows.push(new FakeUserApplication(rows, { ID: id, UserID: ALICE, ApplicationID: id, Sequence: 0 }));
        }
        const engine = newEngine();
        await engine.Config(false, alice, asProvider(a));
        const result = await engine.LoadUserApplicationsForUser(alice, asProvider(b));
        expect(result.map(row => row.ApplicationID)).toEqual([APP_ADMIN, APP_HOME]);
    });

    it('the configured provider passed explicitly still uses the cached rows', async () => {
        const alice = userOf(ALICE);
        const a = providerOf('Network', 'a');
        a.WorkspaceRows.push(new FakeWorkspace({ ID: 'w-a', UserID: ALICE }));
        a.UserApplicationRows.push(
            new FakeUserApplication(a.UserApplicationRows, {
                ID: 'ua-a',
                UserID: ALICE,
                ApplicationID: APP_HOME,
                Application: 'Home',
                Sequence: 0,
                IsActive: true,
            }),
        );
        a.FavoriteRows.push(
            new FakeUserFavorite({ ID: 'fav-a', UserID: ALICE, __mj_CreatedAt: new Date('2026-05-01T00:00:00Z') }),
        );
        const engine = newEngine();
        await engine.Config(false, alice, asProvider(a));
        a.Reads = [];

        const workspaces = await engine.LoadWorkspacesForUser(alice, asProvider(a));
        const apps = await engine.LoadUserApplicationsForUser(alice, asProvider(a));
        const favorites = await engine.LoadUserFavoritesForUser(alice, asProvider(a));

        expect(workspaces.map((w) => w.ID)).toEqual(['w-a']);
        expect(apps.map((app) => app.ID)).toEqual(['ua-a']);
        expect(favorites.map((f) => f.ID)).toEqual(['fav-a']);
        expect(a.Reads).toEqual([]);
    });

    it('uses the selected network provider for LoadUserFavoritesForUser', async () => {
        const alice = userOf(ALICE);
        const a = providerOf('Network', 'a');
        const b = new FakeProvider('Network', alice, 'b');
        a.FavoriteRows.push(new FakeUserFavorite({ ID: 'fav-a', UserID: ALICE, __mj_CreatedAt: new Date('2026-05-01T00:00:00Z') }));
        b.FavoriteRows.push(new FakeUserFavorite({ ID: 'fav-b', UserID: ALICE, __mj_CreatedAt: new Date('2026-05-01T00:00:00Z') }));
        const engine = newEngine();
        await engine.Config(false, alice, asProvider(a));
        const rows = await engine.LoadUserFavoritesForUser(alice, asProvider(b));
        expect(rows.map((f) => f.ID)).toEqual(['fav-b']);
    });

    it('uses the selected network provider for LoadUserApplicationsForUser', async () => {
        const alice = userOf(ALICE);
        const a = providerOf('Network', 'a');
        const b = new FakeProvider('Network', alice, 'b');
        a.UserApplicationRows.push(new FakeUserApplication(a.UserApplicationRows, { ID: 'ua-a', UserID: ALICE, ApplicationID: APP_HOME, Sequence: 0 }));
        b.UserApplicationRows.push(new FakeUserApplication(b.UserApplicationRows, { ID: 'ua-b', UserID: ALICE, ApplicationID: APP_ADMIN, Sequence: 0 }));
        const engine = newEngine();
        await engine.Config(false, alice, asProvider(a));
        const rows = await engine.LoadUserApplicationsForUser(alice, asProvider(b));
        expect(rows.map((r) => r.ID)).toEqual(['ua-b']);
    });
});
