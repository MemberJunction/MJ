/**
 * Read hooks on every RunView path. Each test registers a hook that drops the guarded row
 * (ID ending in "-2") and returns a NEW result object, never mutating the one it was given,
 * then asserts the caller does not get that row back. It runs once for a hook registered
 * for named entities only and once for one registered the existing way, so both behave
 * the same on every path.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RegisterDataHook, RegisterEntityScopedPostRunViewHook, ClearAllDataHooks, PostRunViewHook } from '../generic/dataHooks';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';
import { LocalCacheManager } from '../generic/localCacheManager';
import { ProviderBase } from '../generic/providerBase';
import { ProviderConfigDataBase, RunViewParams, RunViewResult } from '../generic/interfaces';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import { GetGlobalObjectStore } from '@memberjunction/global';

const ROLE_ID = 'role-read-hooks-every-path';
const CUSTOMERS = 'Guarded Customers';
const ORDERS = 'Guarded Orders';

class ServerProvider extends TestMetadataProvider {
    protected override get TrustLocalCacheCompletely(): boolean {
        return true;
    }
}

/** The protected execution seams the tests stub. */
type Internals = {
    InternalRunView(params: RunViewParams, user?: UserInfo): Promise<RunViewResult>;
    InternalRunViews(params: RunViewParams[], user?: UserInfo): Promise<RunViewResult[]>;
};

function makeEntity(id: string, name: string) {
    return {
        ID: id,
        Name: name,
        SchemaName: 'dbo',
        BaseView: `vw${id}`,
        BaseTable: id,
        IncludeInAPI: true,
        AllowCaching: true,
        TrustServerCacheCompletely: true,
        EntityFields: [
            { ID: `${id}-f1`, EntityID: id, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
            { ID: `${id}-f2`, EntityID: id, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2 },
        ],
        EntityPermissions: [{ EntityID: id, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true }],
    };
}

const METADATA = {
    Applications: [],
    Entities: [makeEntity('guardedcustomers', CUSTOMERS), makeEntity('guardedorders', ORDERS)],
    get EntityFields() {
        return this.Entities.flatMap((e: Record<string, unknown>) => (e['EntityFields'] as unknown[]) || []);
    },
    get EntityPermissions() {
        return this.Entities.flatMap((e: Record<string, unknown>) => (e['EntityPermissions'] as unknown[]) || []);
    },
    EntityFieldValues: [],
    EntityRelationships: [],
    EntitySettings: [],
    ApplicationEntities: [],
    ApplicationSettings: [],
    Roles: [{ ID: ROLE_ID, Name: 'ReadHooksRole' }],
    RowLevelSecurityFilters: [],
    AuditLogTypes: [],
    Authorizations: [],
    QueryCategories: [],
    Queries: [],
    QueryFields: [],
    QueryPermissions: [],
    QueryEntities: [],
    QueryParameters: [],
    EntityDocumentTypes: [],
    Libraries: [],
    ExplorerNavigationItems: [],
};

function rows(prefix: string): Record<string, unknown>[] {
    return [
        { ID: `${prefix}-1`, Name: 'Alice', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' },
        { ID: `${prefix}-2`, Name: 'Bob', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' },
    ];
}

function result(r: Record<string, unknown>[]): RunViewResult {
    return { Success: true, Results: r, RowCount: r.length, TotalRowCount: r.length, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
}

function makeUser(): UserInfo {
    const u = new UserInfo();
    u.ID = 'read-hooks-user';
    u.Name = 'Read Hooks User';
    u.IsActive = true;
    (u as unknown as Record<string, unknown>)['_UserRoles'] = [new UserRoleInfo({ UserID: u.ID, RoleID: ROLE_ID, Role: 'ReadHooksRole' })];
    return u;
}

/** Drops guarded rows into a new result object, the way a real read check does. */
const dropGuardedRows: PostRunViewHook = (_params, res) => ({
    ...res,
    Results: (res.Results as Record<string, unknown>[]).filter((r) => !String(r['ID']).endsWith('-2')),
});

const ids = (res: RunViewResult): string[] => (res.Results as Record<string, unknown>[]).map((r) => String(r['ID']));

const registrations: Array<[string, () => void]> = [
    ['a hook registered for named entities', () => RegisterEntityScopedPostRunViewHook(dropGuardedRows, [CUSTOMERS, ORDERS])],
    ['a hook registered the existing way', () => RegisterDataHook('PostRunView', dropGuardedRows)],
];

describe.each(registrations)('read hooks on every RunView path: %s', (_label, register) => {
    let provider: ServerProvider;
    let user: UserInfo;
    let lingerMs: number;

    beforeEach(async () => {
        ClearAllDataHooks();
        lingerMs = ProviderBase.DedupLingerMs;
        ProviderBase.DedupLingerMs = 0;
        delete GetGlobalObjectStore()!['___SINGLETON__LocalCacheManager'];
        await LocalCacheManager.Instance.Initialize(new MockCacheStorageProvider(), {
            enabled: true,
            maxSizeBytes: 50 * 1024 * 1024,
            defaultTTLMs: 5 * 60 * 1000,
            evictionPolicy: 'lru',
        });
        provider = new ServerProvider();
        provider.setMockDelay(0);
        provider.setMockMetadata(METADATA);
        await provider.Config(new ProviderConfigDataBase({}, '__mj', [], [], true));
        user = makeUser();
    });

    afterEach(() => {
        ClearAllDataHooks();
        ProviderBase.DedupLingerMs = lingerMs;
        vi.restoreAllMocks();
        delete GetGlobalObjectStore()!['___SINGLETON__LocalCacheManager'];
    });

    it('removes guarded rows from a single RunView that queries the database', async () => {
        vi.spyOn(provider as unknown as Internals, 'InternalRunView').mockResolvedValue(result(rows('c')));
        register();

        const res = await provider.RunView({ EntityName: CUSTOMERS, ResultType: 'simple' }, user);

        expect(ids(res)).toEqual(['c-1']);
    });

    it('removes guarded rows from a single RunView served from cache', async () => {
        const internal = vi.spyOn(provider as unknown as Internals, 'InternalRunView').mockResolvedValue(result(rows('c')));
        await provider.RunView({ EntityName: CUSTOMERS, ResultType: 'simple' }, user);
        register();

        const res = await provider.RunView({ EntityName: CUSTOMERS, ResultType: 'simple' }, user);

        expect(internal).toHaveBeenCalledTimes(1);
        expect(ids(res)).toEqual(['c-1']);
    });

    it('removes guarded rows from a batch that queries the database', async () => {
        vi.spyOn(provider as unknown as Internals, 'InternalRunViews').mockResolvedValue([result(rows('c')), result(rows('o'))]);
        register();

        const res = await provider.RunViews([{ EntityName: CUSTOMERS, ResultType: 'simple' }, { EntityName: ORDERS, ResultType: 'simple' }], user);

        expect(res.map(ids)).toEqual([['c-1'], ['o-1']]);
    });

    it('removes guarded rows from a batch served entirely from cache', async () => {
        const batch: RunViewParams[] = [{ EntityName: CUSTOMERS, ResultType: 'simple' }, { EntityName: ORDERS, ResultType: 'simple' }];
        const internal = vi.spyOn(provider as unknown as Internals, 'InternalRunViews').mockResolvedValue([result(rows('c')), result(rows('o'))]);
        await provider.RunViews(batch, user);
        register();

        const res = await provider.RunViews(batch, user);

        expect(internal).toHaveBeenCalledTimes(1);
        expect(res.map(ids)).toEqual([['c-1'], ['o-1']]);
    });
});
