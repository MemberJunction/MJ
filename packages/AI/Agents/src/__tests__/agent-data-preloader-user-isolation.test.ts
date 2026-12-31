/**
 * The PerAgent cache of AgentDataPreloader holds rows loaded under one user's permissions. These
 * tests prove a second user is never served the first user's cached rows, and that each user still
 * gets their own cache hits.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { dataSources, runViewCalls, queryRows } = vi.hoisted(() => ({
    dataSources: [] as Array<Record<string, unknown>>,
    runViewCalls: [] as string[],
    queryRows: [] as object[],
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get AgentDataSources() { return dataSources; },
        },
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class FakeRunView {
        async RunView(_params: unknown, user: { ID: string }) {
            runViewCalls.push(user.ID);
            return { Success: true, Results: [{ VisibleTo: user.ID }] };
        }
    }
    class FakeRunQuery {
        async RunQuery(_params: object, user: { ID: string }) {
            runViewCalls.push(user.ID);
            return { Success: true, Results: queryRows };
        }
    }
    return { ...actual, RunView: FakeRunView, RunQuery: FakeRunQuery };
});

import { AgentDataPreloader } from '../AgentDataPreloader';
import { BaseEntity, EntityInfo, EntityPermissionType, IMetadataProvider, Metadata, type UserInfo } from '@memberjunction/core';
import { QueryEngine } from '@memberjunction/core-entities';

const AGENT_ID = 'agent-cache-isolation';
const USER_A = { ID: 'USER-A', Name: 'Alice' } as UserInfo;
const USER_B = { ID: 'user-b', Name: 'Bob' } as UserInfo;

function addPerAgentSource(): void {
    dataSources.length = 0;
    dataSources.push({
        AgentID: AGENT_ID,
        Name: 'Salaries',
        Status: 'Active',
        ExecutionOrder: 1,
        SourceType: 'RunView',
        EntityName: 'Employees',
        DestinationType: 'Data',
        DestinationPath: null,
        CachePolicy: 'PerAgent',
        CacheTimeoutSeconds: 300,
    });
}

describe('AgentDataPreloader PerAgent cache', () => {
    beforeEach(() => {
        AgentDataPreloader.Instance.ClearAgentCache();
        runViewCalls.length = 0;
        Metadata.Provider = { Entities: [], EntityByName: () => ({ Name: 'Employees', Fields: [] }) } as Partial<IMetadataProvider> as IMetadataProvider;
        addPerAgentSource();
    });

    it("never serves user A's preloaded rows to user B", async () => {
        const first = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_A);
        const second = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_B);

        expect(first.data.Salaries).toEqual([{ VisibleTo: 'USER-A' }]);
        expect(second.data.Salaries).toEqual([{ VisibleTo: 'user-b' }]);
        expect(runViewCalls).toEqual(['USER-A', 'user-b']);
    });

    it('still serves a user their own cached rows, whatever the case of their ID', async () => {
        await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_A);
        const again = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, { ...USER_A, ID: 'user-a' } as UserInfo);

        expect(again.data.Salaries).toEqual([{ VisibleTo: 'USER-A' }]);
        expect(runViewCalls).toEqual(['USER-A']);
    });

    it('refuses a missing acting user before reading data', async () => {
        const failure = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, { Name: 'anonymous' } as UserInfo);
        expect(failure.failedSources[0].errorMessage).toMatch(/acting user/);
        await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_B);

        expect(runViewCalls).toEqual(['user-b']);
    });

    it.each(['PerRun', 'PerAgent'])('isolates %s results across users, providers and source changes', async policy => {
        dataSources[0].CachePolicy = policy;
        const preloader = AgentDataPreloader.Instance;
        const first = Metadata.Provider;
        const second = { ...first } as IMetadataProvider;
        const run = 'one-run';
        const read = (provider: IMetadataProvider, user: UserInfo) => preloader.PreloadAgentData(AGENT_ID, user, run, provider);
        try {
            const result = await read(first, USER_A);
            expect(result.failedSources).toEqual([]);
            (result.data.Salaries as object[]).length = 0;
            expect((await read(first, USER_A)).data.Salaries).toEqual([{ VisibleTo: USER_A.ID }]);
            await read(first, USER_B);
            await read(second, USER_A);
            dataSources[0].ExtraFilter = 'Active = 1';
            await read(first, USER_A);
            expect(runViewCalls).toEqual([USER_A.ID, USER_B.ID, USER_A.ID, USER_A.ID]);
            preloader.ClearRunCache(run);
            await read(first, USER_A);
            expect(runViewCalls).toHaveLength(policy === 'PerRun' ? 5 : 4);
        } finally {
            preloader.ClearRunCache(run);
        }
    });

    it('retains authorized query columns and materializes returned entities before caching', async () => {
        class Employee extends BaseEntity {}
        const info = new EntityInfo({ ID: 'employees', Name: 'Employees', BaseTable: 'Employee', BaseView: 'vwEmployees',
            SchemaName: 'dbo', Fields: [] });
        const employee = new Employee(info);
        vi.spyOn(employee, 'GetAll').mockReturnValue({ Name: 'Ann' });
        queryRows.splice(0, queryRows.length, { Total: 3 }, employee);
        Object.assign(dataSources[0], { SourceType: 'RunQuery', QueryName: 'Report' });
        const read = () => AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_A);
        const result = await read();
        expect(result.failedSources).toEqual([]);
        expect(result.data.Salaries).toEqual([{ Total: 3 }, { Name: 'Ann' }]);
        expect((await read()).data.Salaries).toEqual(result.data.Salaries);
        expect(runViewCalls).toEqual([USER_A.ID]);
    });

    it('bounds the PerAgent cache: least-recently-used entries are evicted past the cap', async () => {
        const cap = AgentDataPreloader.MAX_PER_AGENT_CACHE_ENTRIES;
        const users = Array.from({ length: cap + 5 }, (_, i) => ({ ID: `user-${i}`, Name: `U${i}` }) as UserInfo);
        for (const u of users) {
            await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, u);
        }
        expect(runViewCalls).toHaveLength(cap + 5);

        // Oldest user was evicted -> reloads from the source; newest is still a cache hit.
        runViewCalls.length = 0;
        await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, users[users.length - 1]);
        expect(runViewCalls).toHaveLength(0);
        await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, users[0]);
        expect(runViewCalls).toEqual(['user-0']);
    });

    it('serves unfiltered field-scoped MJ: Entities views from Metadata.Provider without RunView when permitted and RLS-exempt', async () => {
        dataSources.length = 0;
        dataSources.push({
            AgentID: AGENT_ID,
            Name: 'ALL_ENTITIES',
            Status: 'Active',
            ExecutionOrder: 1,
            SourceType: 'RunView',
            EntityName: 'MJ: Entities',
            OrderBy: 'Name ASC',
            FieldsToRetrieve: JSON.stringify(['Name', 'Description', 'SchemaName', 'BaseTable', 'BaseView']),
            ResultType: 'simple',
            DestinationType: 'Data',
            DestinationPath: null,
            CachePolicy: 'None',
            CacheTimeoutSeconds: 0,
        });

        const fakeEntitiesMeta = {
            GetUserPermisions: vi.fn().mockReturnValue({ CanRead: true }),
            UserExemptFromRowLevelSecurity: vi.fn().mockReturnValue(true),
            GetUserRowLevelSecurityInfo: vi.fn().mockReturnValue([]),
            Fields: [],
        };
        const fakeEntities = [
            { Name: 'Orders', Description: 'Order rows', SchemaName: 'sales', BaseTable: 'Order', BaseView: 'vwOrders' },
            { Name: 'Accounts', Description: null, SchemaName: 'crm', BaseTable: 'Account', BaseView: 'vwAccounts' },
        ];
        const providerSpy = vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            Entities: fakeEntities,
            EntityByName: (name: string) => (name === 'MJ: Entities' ? fakeEntitiesMeta : undefined),
        } as never);

        try {
            const userWithRoles = { ID: 'user-meta', Name: 'Meta', UserRoles: [] } as UserInfo;
            const res = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, userWithRoles);
            expect(runViewCalls).toHaveLength(0);
            expect(res.data.ALL_ENTITIES).toEqual([
                { Name: 'Accounts', Description: null, SchemaName: 'crm', BaseTable: 'Account', BaseView: 'vwAccounts' },
                { Name: 'Orders', Description: 'Order rows', SchemaName: 'sales', BaseTable: 'Order', BaseView: 'vwOrders' },
            ]);

            // When an RLS filter applies and user is not exempt, fall back cleanly to RunView
            fakeEntitiesMeta.UserExemptFromRowLevelSecurity.mockReturnValue(false);
            fakeEntitiesMeta.GetUserRowLevelSecurityInfo.mockReturnValue([{ ID: 'rls-1' }]);
            await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, userWithRoles);
            expect(runViewCalls).toEqual(['user-meta']);

            // When ExtraFilter is set, fall back cleanly to RunView
            fakeEntitiesMeta.UserExemptFromRowLevelSecurity.mockReturnValue(true);
            dataSources[0].ExtraFilter = "SchemaName = 'sales'";
            await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, userWithRoles);
            expect(runViewCalls).toEqual(['user-meta', 'user-meta']);
            expect(fakeEntitiesMeta.UserExemptFromRowLevelSecurity).toHaveBeenCalledWith(userWithRoles, EntityPermissionType.Read);
        } finally {
            providerSpy.mockRestore();
        }
    });

    it('uses an explicit provider argument for MJ: Entities instead of global Metadata.Provider', async () => {
        dataSources.length = 0;
        dataSources.push({
            AgentID: AGENT_ID,
            Name: 'ALL_ENTITIES',
            Status: 'Active',
            ExecutionOrder: 1,
            SourceType: 'RunView',
            EntityName: 'MJ: Entities',
            OrderBy: 'Name ASC',
            FieldsToRetrieve: JSON.stringify(['Name', 'Description', 'SchemaName', 'BaseTable', 'BaseView']),
            ResultType: 'simple',
            DestinationType: 'Data',
            DestinationPath: null,
            CachePolicy: 'None',
            CacheTimeoutSeconds: 0,
        });

        const explicitEntitiesMeta = {
            GetUserPermisions: vi.fn().mockReturnValue({ CanRead: true }),
            UserExemptFromRowLevelSecurity: vi.fn().mockReturnValue(true),
            GetUserRowLevelSecurityInfo: vi.fn().mockReturnValue([]),
            Fields: [],
        };
        const explicitProvider = {
            Entities: [
                { Name: 'ScopedEntity', Description: 'Per-provider', SchemaName: 'custom', BaseTable: 'Scoped', BaseView: 'vwScoped' },
            ],
            EntityByName: (name: string) => (name === 'MJ: Entities' ? explicitEntitiesMeta : undefined),
        } as unknown as IMetadataProvider;
        const globalSpy = vi.spyOn(Metadata, 'Provider', 'get');

        try {
            const userWithRoles = { ID: 'user-meta', Name: 'Meta', UserRoles: [] } as UserInfo;
            const res = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, userWithRoles, undefined, explicitProvider);
            expect(runViewCalls).toHaveLength(0);
            expect(globalSpy).not.toHaveBeenCalled();
            expect(res.data.ALL_ENTITIES).toEqual([
                { Name: 'ScopedEntity', Description: 'Per-provider', SchemaName: 'custom', BaseTable: 'Scoped', BaseView: 'vwScoped' },
            ]);
        } finally {
            globalSpy.mockRestore();
        }
    });

    it('serves unfiltered field-scoped MJ: Query Categories views from QueryEngine when loaded and falls back otherwise', async () => {
        dataSources.length = 0;
        dataSources.push({
            AgentID: AGENT_ID,
            Name: 'QUERY_CATEGORIES',
            Status: 'Active',
            ExecutionOrder: 1,
            SourceType: 'RunView',
            EntityName: 'MJ: Query Categories',
            OrderBy: 'Name ASC',
            FieldsToRetrieve: JSON.stringify(['ID', 'Name', 'Description', 'ParentID']),
            ResultType: 'simple',
            DestinationType: 'Data',
            DestinationPath: null,
            CachePolicy: 'None',
            CacheTimeoutSeconds: 0,
        });

        const fakeCategoriesMeta = {
            GetUserPermisions: vi.fn().mockReturnValue({ CanRead: true }),
            UserExemptFromRowLevelSecurity: vi.fn().mockReturnValue(true),
            GetUserRowLevelSecurityInfo: vi.fn().mockReturnValue([]),
            Fields: [{ Name: 'ID' }, { Name: 'Name' }, { Name: 'Description' }, { Name: 'ParentID' }],
        };
        const fakeProvider = {
            Entities: [],
            EntityByName: (name: string) => (name === 'MJ: Query Categories' ? fakeCategoriesMeta : undefined),
        } as unknown as IMetadataProvider;
        const fakeCategories = [
            { ID: 'cat-2', Name: 'Sales', Description: 'Sales metrics', ParentID: null },
            { ID: 'cat-1', Name: 'Finance', Description: null, ParentID: null },
        ];
        const queryEngineSpy = vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: fakeProvider,
            Categories: fakeCategories,
        } as unknown as QueryEngine);

        try {
            const userWithRoles = { ID: 'user-qc', Name: 'QC', UserRoles: [] } as UserInfo;
            const res = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, userWithRoles, undefined, fakeProvider);
            expect(runViewCalls).toHaveLength(0);
            expect(res.data.QUERY_CATEGORIES).toEqual([
                { ID: 'cat-1', Name: 'Finance', Description: null, ParentID: null },
                { ID: 'cat-2', Name: 'Sales', Description: 'Sales metrics', ParentID: null },
            ]);

            // Fall back cleanly to RunView when QueryEngine is unloaded
            queryEngineSpy.mockReturnValue({
                Loaded: false,
                ProviderToUse: fakeProvider,
                Categories: fakeCategories,
            } as unknown as QueryEngine);
            await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, userWithRoles, undefined, fakeProvider);
            expect(runViewCalls).toEqual(['user-qc']);
        } finally {
            queryEngineSpy.mockRestore();
        }
    });

    it('projects preloaded cached entity rows through field-level security for the acting user', async () => {
        dataSources.length = 0;
        dataSources.push({
            AgentID: AGENT_ID,
            Name: 'ENTITIES_FLS',
            Status: 'Active',
            ExecutionOrder: 1,
            SourceType: 'RunView',
            EntityName: 'MJ: Entities',
            OrderBy: 'Name ASC',
            FieldsToRetrieve: JSON.stringify(['Name', 'Description', 'BaseTable']),
            ResultType: 'simple',
            DestinationType: 'Data',
            DestinationPath: null,
            CachePolicy: 'None',
            CacheTimeoutSeconds: 0,
        });

        const deniedRoleId = '11111111-1111-4111-8111-111111111111';
        const entitiesMeta = new EntityInfo({
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'MJ: Entities',
            EnableFieldLevelSecurity: true,
            AllowCreateAPI: false,
            AllowUpdateAPI: false,
            AllowDeleteAPI: false,
            Permissions: [{ RoleID: deniedRoleId, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false, Type: 'Allow' }],
            Fields: [
                { ID: 'f-1', Name: 'Name', IsPrimaryKey: true, Type: 'nvarchar', EntityFieldPermissions: [{ ID: 'p-1', EntityFieldID: 'f-1', RoleID: deniedRoleId, ReadAccess: 'Allow' }] },
                { ID: 'f-2', Name: 'Description', IsPrimaryKey: false, Type: 'nvarchar', EntityFieldPermissions: [{ ID: 'p-2', EntityFieldID: 'f-2', RoleID: deniedRoleId, ReadAccess: 'Allow' }] },
                {
                    ID: 'f-3',
                    Name: 'BaseTable',
                    IsPrimaryKey: false,
                    Type: 'nvarchar',
                    EntityFieldPermissions: [{ ID: 'p-3', EntityFieldID: 'f-3', RoleID: deniedRoleId, ReadAccess: 'Deny' }],
                },
            ],
        });
        const flsProvider = {
            Entities: [{ Name: 'Contacts', Description: 'Public desc', BaseTable: 'SecretBaseTable' }],
            EntityByName: (name: string) => (name === 'MJ: Entities' ? entitiesMeta : undefined),
        } as unknown as IMetadataProvider;

        const restrictedUser = {
            ID: 'user-fls',
            Name: 'Restricted',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: 'user-fls', RoleID: deniedRoleId, Role: 'Restricted' }],
        } as unknown as UserInfo;

        const res = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, restrictedUser, undefined, flsProvider);
        expect(res.data.ENTITIES_FLS).toEqual([{ Name: 'Contacts', Description: 'Public desc' }]);
    });
});
