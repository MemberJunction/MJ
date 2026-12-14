import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetProvider, type IMetadataProvider, type RunViewParams, type RunViewResult, type UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { UserInfoEngine } from '../engines/UserInfoEngine';

/**
 * MJ-127: `UserInfoEngine` holds a row set per user (notifications, workspaces, settings,
 * applications, favorites). A browser loads them filtered to its own user; a server process
 * (`ProviderType === 'Database'`) serves every user and must not load those five tables at all,
 * while keeping `MJ: User Notification Types`, `MJ: User Notification Preferences`, and
 * `MJ: Application Roles`. On the server, per-user accessors answer empty (logging once per
 * accessor) and `SetSetting` / `DeleteSetting` look up the user's setting row in the database.
 */
const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const SERVER_TABLES = ['MJ: Application Roles', 'MJ: User Notification Preferences', 'MJ: User Notification Types'];
const PER_USER_TABLES = ['MJ: User Applications', 'MJ: User Favorites', 'MJ: User Notifications', 'MJ: User Settings', 'MJ: Workspaces'];

type Row = Record<string, unknown>; // view row boundary in test double

/** A `MJ: User Settings` row as `SetSetting` / `DeleteSetting` use it. */
class FakeSetting {
    ID = '99999999-9999-4999-8999-999999999999';
    UserID = '';
    Setting = '';
    Value = '';
    IsSaved = false;
    Saves = 0;
    Deletes = 0;
    LatestResult: { CompleteMessage: string; Message?: string } | null = null;
    NewRecord(): void {
        this.IsSaved = false;
    }
    async Save(): Promise<boolean> {
        this.Saves += 1;
        this.IsSaved = true;
        return true;
    }
    async Delete(): Promise<boolean> {
        this.Deletes += 1;
        return true;
    }
}

/** One read the engine asked the provider for. */
interface Read {
    EntityName: string;
    Filter: string;
    BypassCache: boolean;
    CacheLocal: boolean | undefined;
    Batched: boolean;
}

/** Plain-text `ExtraFilter` (when provided as a string), else `''`. */
const filterText = (params: RunViewParams): string => (typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '');

class FakeProvider {
    Reads: Read[] = [];
    Created: FakeSetting[] = [];
    /** Rows `MJ: User Settings` holds, keyed by `UserID|Setting`. */
    Settings = new Map<string, FakeSetting>();
    /** Optional canned rows returned by `RunViews` per entity name. */
    BatchRows = new Map<string, Row[]>();
    readonly InstanceConnectionString: string;
    readonly Entities: object[] = [];
    readonly Applications: object[] = [];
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

    private note(params: RunViewParams, batched: boolean): void {
        this.Reads.push({
            EntityName: params.EntityName ?? '',
            Filter: filterText(params),
            BypassCache: params.BypassCache === true,
            CacheLocal: params.CacheLocal,
            Batched: batched,
        });
    }

    async RunViews(params: RunViewParams[]): Promise<RunViewResult<Row>[]> {
        return params.map((p) => {
            this.note(p, true);
            const rows = this.BatchRows.get(p.EntityName ?? '') ?? [];
            return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as unknown as RunViewResult<Row>; // test double
        });
    }

    async RunView(params: RunViewParams): Promise<RunViewResult<FakeSetting>> {
        this.note(params, false);
        const match = /^UserID='([^']+)' AND Setting='((?:[^']|'')*)'$/.exec(filterText(params));
        const unescapedSetting = match ? match[2].replace(/''/g, "'") : '';
        const found = match ? this.Settings.get(`${match[1]}|${unescapedSetting}`) : undefined;
        return {
            Success: true,
            Results: found ? [found] : [],
            RowCount: found ? 1 : 0,
            TotalRowCount: found ? 1 : 0,
        } as unknown as RunViewResult<FakeSetting>; // test double
    }

    async GetEntityObject(entityName: string): Promise<FakeSetting> {
        if (entityName !== 'MJ: User Settings') {
            throw new Error(`unexpected entity ${entityName}`);
        }
        const created = new FakeSetting();
        this.Created.push(created);
        return created;
    }

    get TablesRead(): string[] {
        return [...new Set(this.Reads.filter((r) => r.Batched).map((r) => r.EntityName))].sort();
    }
}

const userOf = (id: string): UserInfo => ({ ID: id, Email: `${id.slice(0, 4)}@example.org`, UserRoles: [] }) as unknown as UserInfo; // test double
const asProvider = (p: FakeProvider): IMetadataProvider => p as unknown as IMetadataProvider; // test double

/**
 * Installs a provider of the given kind as the process's default provider, so `this.ProviderToUse`
 * and `Metadata.Provider` reflect it cleanly.
 */
function providerOf(kind: 'Database' | 'Network' | undefined, label: string): FakeProvider {
    const provider = new FakeProvider(kind, userOf(ALICE), label);
    SetProvider(asProvider(provider));
    return provider;
}

/**
 * Clears the singleton entry from the global object store so each test starts with a fresh
 * `UserInfoEngine` instance.
 */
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

describe('UserInfoEngine in a server process (MJ-127)', () => {
    it('loads the three tables a server process reads, and none of the per-user tables', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();

        await engine.Config(false, userOf(ALICE), asProvider(provider));

        expect(engine.Loaded).toBe(true);
        expect(provider.TablesRead).toEqual(SERVER_TABLES);
        expect(provider.Reads.every((r) => r.Filter === '')).toBe(true);
    });

    it('does not read anything again when the next caller is a different user', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));
        const readsAfterStartUp = provider.Reads.length;

        await engine.Config(false, userOf(BOB), asProvider(provider));
        await engine.Config(false, userOf(ALICE), asProvider(provider));

        expect(provider.Reads.length).toBe(readsAfterStartUp);
    });

    it('still re-reads its three tables when a refresh is asked for', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));
        provider.Reads = [];

        await engine.Config(true, userOf(BOB), asProvider(provider));

        expect(provider.TablesRead).toEqual(SERVER_TABLES);
        expect(provider.Reads.every((r) => r.BypassCache)).toBe(true);
    });

    it('answers the per-user accessors with no rows, and says so once per accessor', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));

        for (let i = 0; i < 3; i++) {
            expect(engine.UserApplications).toEqual([]);
            expect(engine.UserSettings).toEqual([]);
            expect(engine.Workspaces).toEqual([]);
            expect(engine.UserNotifications).toEqual([]);
            expect(engine.UserFavorites).toEqual([]);
            expect(engine.AllUserApplications).toEqual([]);
            expect(engine.AllNotifications).toEqual([]);
            expect(engine.GetUserApplicationsForUser(BOB)).toEqual([]);
            expect(engine.GetNotificationsForUser(BOB)).toEqual([]);
            expect(engine.GetSetting('agu.hub.ads.featureIndex')).toBeUndefined();
        }

        const notices = statusLines.filter((line) => line.includes('(MJ-127)'));
        expect(notices.length).toBe(9); // GetSetting reads through UserSettings
        expect(new Set(notices).size).toBe(9);
        expect(notices.some((line) => line.includes('UserInfoEngine.GetUserApplicationsForUser') && line.includes('MJ: User Applications'))).toBe(true);
    });

    it('the four All*/Get*ForUser accessors return no rows on a server and log once (F-014)', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));
        Reflect.set(engine, '_userNotifications', [{ ID: 'n-1', UserID: BOB, Get: () => new Date().toISOString() }]);
        Reflect.set(engine, '_userApplications', [{ ID: 'ua-1', UserID: BOB, ApplicationID: 'app-1', Sequence: 0, Application: 'Home' }]);

        for (let i = 0; i < 3; i++) {
            expect(engine.AllNotifications).toEqual([]);
            expect(engine.AllUserApplications).toEqual([]);
            expect(engine.GetNotificationsForUser(BOB)).toEqual([]);
            expect(engine.GetUserApplicationsForUser(BOB)).toEqual([]);
        }

        const notices = statusLines.filter((line) => line.includes('(MJ-127)'));
        expect(notices.length).toBe(4);
        expect(new Set(notices).size).toBe(4);
        expect(notices.some((line) => line.includes('UserInfoEngine.AllNotifications') && line.includes('MJ: User Notifications'))).toBe(true);
        expect(notices.some((line) => line.includes('UserInfoEngine.AllUserApplications') && line.includes('MJ: User Applications'))).toBe(true);
        expect(notices.some((line) => line.includes('UserInfoEngine.GetNotificationsForUser') && line.includes('MJ: User Notifications'))).toBe(true);
        expect(notices.some((line) => line.includes('UserInfoEngine.GetUserApplicationsForUser') && line.includes('MJ: User Applications'))).toBe(true);
    });

    it('keeps the tables it does load readable', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));

        expect(engine.NotificationTypes).toEqual([]);
        expect(engine.ApplicationRoles).toEqual([]);
        expect(engine.GetUserPreferenceForType(BOB, ALICE)).toBeUndefined();
        expect(statusLines.filter((line) => line.includes('(MJ-127)'))).toEqual([]);
    });

    it('SetSetting updates the row the database holds for that user and key', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));
        const stored = new FakeSetting();
        stored.UserID = BOB;
        stored.Setting = 'theme';
        stored.Value = 'light';
        stored.IsSaved = true;
        provider.Settings.set(`${BOB}|theme`, stored);
        provider.Reads = [];

        const ok = await engine.SetSetting('theme', 'dark', userOf(BOB));

        expect(ok).toBe(true);
        expect(stored.Value).toBe('dark');
        expect(stored.Saves).toBe(1);
        expect(provider.Created).toEqual([]); // no second row for the key
        expect(provider.Reads).toEqual([
            {
                EntityName: 'MJ: User Settings',
                Filter: `UserID='${BOB}' AND Setting='theme'`,
                BypassCache: false,
                CacheLocal: false,
                Batched: false,
            },
        ]);
    });

    it('SetSetting inserts a row when the database holds none, and keeps no copy of it', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));

        const ok = await engine.SetSetting('theme', 'dark', userOf(BOB));

        expect(ok).toBe(true);
        expect(provider.Created.length).toBe(1);
        expect(provider.Created[0]).toMatchObject({ UserID: BOB, Setting: 'theme', Value: 'dark', Saves: 1 });
        expect(engine.GetSetting('theme')).toBeUndefined();
    });

    it('escapes the key in the lookup for SetSetting and DeleteSetting', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));
        const stored = new FakeSetting();
        stored.UserID = BOB;
        stored.Setting = "o'clock";
        stored.IsSaved = true;
        provider.Settings.set(`${BOB}|o'clock`, stored);
        provider.Reads = [];

        await engine.SetSetting("o'clock", '1', userOf(BOB));
        await engine.DeleteSetting("o'clock", userOf(BOB));

        expect(provider.Reads[0].Filter).toBe(`UserID='${BOB}' AND Setting='o''clock'`);
        expect(provider.Reads[1].Filter).toBe(`UserID='${BOB}' AND Setting='o''clock'`);
        expect(stored.Deletes).toBe(1);
    });

    it('DeleteSetting deletes the row the database holds, and succeeds when there is none', async () => {
        const provider = providerOf('Database', `server-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));
        const stored = new FakeSetting();
        stored.UserID = BOB;
        stored.Setting = 'theme';
        stored.IsSaved = true;
        provider.Settings.set(`${BOB}|theme`, stored);

        expect(await engine.DeleteSetting('theme', userOf(BOB))).toBe(true);
        expect(stored.Deletes).toBe(1);
        expect(await engine.DeleteSetting('absent', userOf(BOB))).toBe(true);
    });
});

describe('UserInfoEngine in a browser is unchanged (MJ-127)', () => {
    it("loads all eight tables, the per-user ones for the browser's own user", async () => {
        const provider = providerOf('Network', `browser-${seq}`);
        const engine = newEngine();

        await engine.Config(false, userOf(ALICE), asProvider(provider));

        expect(provider.TablesRead).toEqual([...SERVER_TABLES, ...PER_USER_TABLES].sort());
        const filterOf = (entityName: string): string | undefined => provider.Reads.find((r) => r.EntityName === entityName)?.Filter;
        for (const table of [...PER_USER_TABLES, 'MJ: User Notification Preferences']) {
            expect(filterOf(table)).toBe(`UserID='${ALICE}'`);
        }
        expect(filterOf('MJ: Application Roles')).toBe('');
        expect(filterOf('MJ: User Notification Types')).toBe('');
    });

    it('reloads from the database when a different user signs in', async () => {
        const provider = providerOf('Network', `browser-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));
        provider.Reads = [];

        await engine.Config(false, userOf(BOB), asProvider(provider));

        expect(provider.TablesRead).toEqual([...SERVER_TABLES, ...PER_USER_TABLES].sort());
        expect(provider.Reads.every((r) => r.BypassCache)).toBe(true);
        expect(provider.Reads.find((r) => r.EntityName === 'MJ: User Settings')?.Filter).toBe(`UserID='${BOB}'`);
    });

    it('reads its own rows without a notice, and SetSetting does not look the row up in the database', async () => {
        const provider = providerOf('Network', `browser-${seq}`);
        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));
        provider.Reads = [];

        expect(engine.UserApplications).toEqual([]);
        expect(engine.GetUserApplicationsForUser(ALICE)).toEqual([]);
        const ok = await engine.SetSetting('theme', 'dark', userOf(ALICE));

        expect(ok).toBe(true);
        expect(provider.Reads).toEqual([]);
        expect(provider.Created.length).toBe(1);
        expect(engine.GetSetting('theme')).toBe('dark'); // a browser keeps the row it saved
        expect(statusLines.filter((line) => line.includes('(MJ-127)'))).toEqual([]);
    });
});

describe('UserInfoEngine with a provider that omits ProviderType (F-013)', () => {
    it('a provider with no ProviderType (as in the existing mocks) loads and answers as before', async () => {
        const provider = providerOf(undefined, `omitted-${seq}`);
        const settingRow = new FakeSetting();
        settingRow.UserID = ALICE;
        settingRow.Setting = 'theme';
        settingRow.Value = 'light';
        settingRow.IsSaved = true;
        provider.BatchRows.set('MJ: User Settings', [settingRow as unknown as Row]);
        provider.BatchRows.set('MJ: User Applications', [
            { ID: 'ua-1', UserID: ALICE, ApplicationID: 'app-1', Sequence: 0, Application: 'Home' },
        ]);

        const engine = newEngine();
        await engine.Config(false, userOf(ALICE), asProvider(provider));

        expect(provider.TablesRead).toEqual([...SERVER_TABLES, ...PER_USER_TABLES].sort());
        expect(engine.GetSetting('theme')).toBe('light');
        expect(engine.UserSettings).toHaveLength(1);
        expect(engine.UserApplications).toHaveLength(1);
        expect(engine.AllUserApplications).toHaveLength(1);
        expect(engine.GetUserApplicationsForUser(ALICE)).toHaveLength(1);
        expect(statusLines.filter((line) => line.includes('(MJ-127)'))).toEqual([]);

        provider.Reads = [];
        expect(await engine.SetSetting('theme', 'dark', userOf(ALICE))).toBe(true);
        expect(settingRow.Saves).toBe(1);
        expect(engine.GetSetting('theme')).toBe('dark');
        expect(await engine.DeleteSetting('theme', userOf(ALICE))).toBe(true);
        expect(settingRow.Deletes).toBe(1);
        expect(engine.GetSetting('theme')).toBeUndefined();
        expect(provider.Reads).toEqual([]); // neither SetSetting nor DeleteSetting queried RunView
    });
});
