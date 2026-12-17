/**
 * Live SQL Server integration tests for relationship-aware structured filters,
 * rolling relative dates, and list membership filters (`RelatedFilterDescriptor`,
 * `ListFilterDescriptor`, `RelativeDateValue`).
 *
 * Env-gated: skipped in ordinary hermetic `pnpm test` runs unless `MJ_FILTER_LIVE_DB`
 * names a migrated MJ SQL Server database (connection settings from DB_HOST / DB_PORT /
 * DB_USERNAME / DB_PASSWORD).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mssql from 'mssql';
import { UUIDsEqual } from '@memberjunction/global';
import {
    CompositeFilter,
    EntityInfo,
    FieldSecurityError,
    ListFilterError,
    RelatedFilterContextKey,
    RunView,
    SetProvider,
    UserInfo,
    type CompositeFilterDescriptor,
} from '@memberjunction/core';
import {
    ComputeUserViewFingerprintAsync,
    MJListDetailEntity,
    MJListEntity,
    MJRoleEntity,
    MJUserEntity,
    MJUserRoleEntity,
    MJUserViewEntityExtended,
    RUNTIME_COMPILED_VIEW_WHERE_CLAUSE,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { SQLServerDataProvider } from '../SQLServerDataProvider';
import { SQLServerProviderConfigData } from '../types';

const LIVE_DB = process.env.MJ_FILTER_LIVE_DB;
const describeIfLiveDB = describe.skipIf(!LIVE_DB);

class LiveFilterSQLProvider extends SQLServerDataProvider {
    protected override async HandleEntityActions(): Promise<never[]> {
        return [];
    }
    protected override async HandleEntityAIActions(): Promise<void> {
        // Not under test here
    }
}

function poolConfig(): mssql.config {
    return {
        server: process.env.DB_HOST ?? 'localhost',
        port: Number(process.env.DB_PORT ?? 1433),
        database: LIVE_DB,
        user: process.env.DB_USERNAME ?? 'MJ_CodeGen',
        password: process.env.DB_PASSWORD ?? '',
        options: { encrypt: false, trustServerCertificate: true },
        connectionTimeout: 30000,
        requestTimeout: 30000,
    };
}

describeIfLiveDB('Relationship-aware structured filters, rolling dates & list membership — live SQL Server', () => {
    let pool: mssql.ConnectionPool;
    let provider: LiveFilterSQLProvider;
    let systemUser: UserInfo;
    const runTag = `flt_${Date.now()}_${Math.floor(Math.random() * 10000)}`;

    const createdUserIds: string[] = [];
    const createdRoleIds: string[] = [];
    const createdUserRoleIds: string[] = [];
    const createdListIds: string[] = [];
    const createdViewIds: string[] = [];
    const createdRecordChangeIds: string[] = [];

    let userAId = '';
    let userBId = '';
    let userCId = '';
    let roleAlphaId = '';
    let roleBetaId = '';

    beforeAll(async () => {
        pool = new mssql.ConnectionPool(poolConfig());
        await pool.connect();
        provider = new LiveFilterSQLProvider();
        await provider.Config(new SQLServerProviderConfigData(pool, '__mj', 0));
        SetProvider(provider);
        await UserCache.Instance.Refresh(provider);
        const found = UserCache.Instance.GetSystemUser() ?? UserCache.Users.find((u) => u.IsActive);
        if (!found) {
            throw new Error('No active user in UserCache for live filter integration test.');
        }
        systemUser = found;

        // Seed 3 synthetic users & 2 roles:
        // - userA: has roleAlpha + roleBeta
        // - userB: has roleAlpha only
        // - userC: has no synthetic roles
        const createUser = async (suffix: string): Promise<string> => {
            const u = await provider.GetEntityObject<MJUserEntity>('MJ: Users', systemUser);
            u.NewRecord();
            u.Name = `${runTag}_user_${suffix}`;
            u.Email = `${runTag}_${suffix}@example.test`;
            u.FirstName = 'Test';
            u.LastName = suffix;
            u.Type = 'User';
            u.IsActive = true;
            const ok = await u.Save();
            if (!ok) throw new Error(`Failed to create user ${suffix}: ${u.LatestResult?.CompleteMessage}`);
            createdUserIds.push(u.ID);
            return u.ID;
        };

        const createRole = async (suffix: string): Promise<string> => {
            const r = await provider.GetEntityObject<MJRoleEntity>('MJ: Roles', systemUser);
            r.NewRecord();
            r.Name = `${runTag}_role_${suffix}`;
            r.Description = `Synthetic test role ${suffix}`;
            const ok = await r.Save();
            if (!ok) throw new Error(`Failed to create role ${suffix}: ${r.LatestResult?.CompleteMessage}`);
            createdRoleIds.push(r.ID);
            return r.ID;
        };

        const assignRole = async (userId: string, roleId: string): Promise<void> => {
            const ur = await provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', systemUser);
            ur.NewRecord();
            ur.UserID = userId;
            ur.RoleID = roleId;
            const ok = await ur.Save();
            if (!ok) throw new Error(`Failed to assign role: ${ur.LatestResult?.CompleteMessage}`);
            createdUserRoleIds.push(ur.ID);
        };

        userAId = await createUser('A');
        userBId = await createUser('B');
        userCId = await createUser('C');
        roleAlphaId = await createRole('Alpha');
        roleBetaId = await createRole('Beta');
        await assignRole(userAId, roleAlphaId);
        await assignRole(userAId, roleBetaId);
        await assignRole(userBId, roleAlphaId);
    }, 120000);

    afterAll(async () => {
        if (pool?.connected) {
            for (const id of createdViewIds) {
                await pool.request().input('id', id).query('DELETE FROM __mj.UserView WHERE ID = @id');
            }
            for (const id of createdListIds) {
                await pool.request().input('id', id).query('DELETE FROM __mj.ListDetail WHERE ListID = @id');
                await pool.request().input('id', id).query('DELETE FROM __mj.List WHERE ID = @id');
            }
            for (const id of createdRecordChangeIds) {
                await pool.request().input('id', id).query('DELETE FROM __mj.RecordChange WHERE ID = @id');
            }
            for (const id of createdUserRoleIds) {
                await pool.request().input('id', id).query('DELETE FROM __mj.UserRole WHERE ID = @id');
            }
            for (const id of createdRoleIds) {
                await pool.request().input('id', id).query('DELETE FROM __mj.Role WHERE ID = @id');
            }
            for (const id of createdUserIds) {
                await pool.request().input('id', id).query('DELETE FROM __mj.[User] WHERE ID = @id');
            }
            await pool.close();
        }
    });

    it('executes 2-hop reverse+forward related filters (any, none, count_only, paging) with exact CompositeFilter.Evaluate parity', async () => {
        const rv = new RunView(provider);
        const filter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            {
                                related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [{ field: 'Name', operator: 'eq', value: `${runTag}_role_Alpha` }],
                                },
                            },
                        ],
                    },
                },
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'none',
                    where: {
                        logic: 'and',
                        filters: [
                            {
                                related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [{ field: 'Name', operator: 'eq', value: `${runTag}_role_Beta` }],
                                },
                            },
                        ],
                    },
                },
            ],
        };

        const res = await rv.RunView<{ ID: string; Name: string }>(
            { EntityName: 'MJ: Users', Filter: filter, OrderBy: 'Name ASC', Fields: ['ID', 'Name'] },
            systemUser,
        );
        expect(res.Success).toBe(true);
        expect(res.Results.map((r) => r.ID.toLowerCase())).toEqual([userBId.toLowerCase()]);

        // count_only parity
        const countRes = await rv.RunView(
            { EntityName: 'MJ: Users', Filter: filter, ResultType: 'count_only' },
            systemUser,
        );
        expect(countRes.Success).toBe(true);
        expect(countRes.TotalRowCount).toBe(1);

        // Paging parity on all users with roleAlpha (userA & userB)
        const alphaFilter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            {
                                related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [{ field: 'Name', operator: 'eq', value: `${runTag}_role_Alpha` }],
                                },
                            },
                        ],
                    },
                },
            ],
        };
        const page2 = await rv.RunView<{ ID: string; Name: string }>(
            { EntityName: 'MJ: Users', Filter: alphaFilter, OrderBy: 'Name ASC', StartRow: 1, MaxRows: 1, Fields: ['ID', 'Name'] },
            systemUser,
        );
        expect(page2.Success).toBe(true);
        expect(page2.TotalRowCount).toBe(2);
        expect(page2.Results.map((r) => r.ID.toLowerCase())).toEqual([userBId.toLowerCase()]);

        // Exact in-memory CompositeFilter.Evaluate parity across all 3 users
        const cf = CompositeFilter.FromDescriptor(filter);
        const reverseKey = RelatedFilterContextKey({ kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' });
        const forwardKey = RelatedFilterContextKey({ kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' });
        const evalRows = [
            {
                id: userAId,
                ctx: {
                    '': { ID: userAId, Name: `${runTag}_user_A` },
                    [reverseKey]: [
                        { RoleID: roleAlphaId, [forwardKey]: [{ Name: `${runTag}_role_Alpha` }] },
                        { RoleID: roleBetaId, [forwardKey]: [{ Name: `${runTag}_role_Beta` }] },
                    ],
                },
            },
            {
                id: userBId,
                ctx: {
                    '': { ID: userBId, Name: `${runTag}_user_B` },
                    [reverseKey]: [
                        { RoleID: roleAlphaId, [forwardKey]: [{ Name: `${runTag}_role_Alpha` }] },
                    ],
                },
            },
            {
                id: userCId,
                ctx: {
                    '': { ID: userCId, Name: `${runTag}_user_C` },
                    [reverseKey]: [],
                },
            },
        ];
        const inMemoryIds = evalRows.filter((row) => cf.Evaluate(row.ctx)).map((r) => r.id.toLowerCase());
        expect(inMemoryIds).toEqual(res.Results.map((r) => r.ID.toLowerCase()));
    });

    it('matches BOTH bare UUID and ID|<uuid> RecordID encodings on polymorphic hops and evaluates rolling relative dates', async () => {
        const usersEntity = provider.EntityByName('MJ: Users')!;
        const now = new Date();
        const fiveDaysAgo = new Date(now.getTime() - 5 * 86_400_000);
        const sixtyDaysAgo = new Date(now.getTime() - 60 * 86_400_000);

        const insertRC = async (recordId: string, changedAt: Date): Promise<string> => {
            const res = await pool
                .request()
                .input('entityId', usersEntity.ID)
                .input('recordId', recordId)
                .input('userId', systemUser.ID)
                .input('changedAt', changedAt)
                .input('desc', `${runTag}_rc`)
                .query<{ ID: string }>(
                    `INSERT INTO __mj.RecordChange (EntityID, RecordID, UserID, Type, Source, ChangedAt, ChangesJSON, ChangesDescription, FullRecordJSON)
                     OUTPUT INSERTED.ID
                     VALUES (@entityId, @recordId, @userId, 'Update', 'Internal', @changedAt, '{}', @desc, '{}')`,
                );
            const id = res.recordset[0].ID;
            createdRecordChangeIds.push(id);
            return id;
        };

        // userA: bare UUID, 5 days ago; userB: prefixed ID|<uuid>, 5 days ago; userC: prefixed, 60 days ago
        await insertRC(userAId, fiveDaysAgo);
        await insertRC(`ID|${userBId}`, fiveDaysAgo);
        await insertRC(`ID|${userCId}`, sixtyDaysAgo);

        const rv = new RunView(provider);
        const polyRollingFilter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                {
                    related: {
                        kind: 'polymorphic',
                        relatedEntity: 'MJ: Record Changes',
                        entityIdField: 'EntityID',
                        recordIdField: 'RecordID',
                    },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            { field: 'ChangesDescription', operator: 'eq', value: `${runTag}_rc` },
                            { field: 'ChangedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } },
                        ],
                    },
                },
            ],
        };

        const res = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Users', Filter: polyRollingFilter, OrderBy: 'Name ASC', Fields: ['ID', 'Name'] },
            systemUser,
        );
        expect(res.Success).toBe(true);
        expect(res.Results.map((r) => r.ID.toLowerCase())).toEqual([userAId.toLowerCase(), userBId.toLowerCase()]);
    });

    it('supports real MJ: Lists membership (bare + prefixed ID|<uuid>, any + none) and fails closed on wrong-entity and deleted lists', async () => {
        const usersEntity = provider.EntityByName('MJ: Users')!;
        const rolesEntity = provider.EntityByName('MJ: Roles')!;

        const usersList = await provider.GetEntityObject<MJListEntity>('MJ: Lists', systemUser);
        usersList.NewRecord();
        usersList.Name = `${runTag}_users_list`;
        usersList.EntityID = usersEntity.ID;
        usersList.UserID = systemUser.ID;
        expect(await usersList.Save()).toBe(true);
        createdListIds.push(usersList.ID);

        // Insert BOTH bare UUID (userA) and ID|<uuid> (userB) in ListDetail
        const detailA = await provider.GetEntityObject<MJListDetailEntity>('MJ: List Details', systemUser);
        detailA.NewRecord();
        detailA.ListID = usersList.ID;
        detailA.RecordID = userAId;
        expect(await detailA.Save()).toBe(true);

        const detailB = await provider.GetEntityObject<MJListDetailEntity>('MJ: List Details', systemUser);
        detailB.NewRecord();
        detailB.ListID = usersList.ID;
        detailB.RecordID = `ID|${userBId}`;
        expect(await detailB.Save()).toBe(true);

        // Create a second list on a DIFFERENT entity (MJ: Roles)
        const rolesList = await provider.GetEntityObject<MJListEntity>('MJ: Lists', systemUser);
        rolesList.NewRecord();
        rolesList.Name = `${runTag}_roles_list`;
        rolesList.EntityID = rolesEntity.ID;
        rolesList.UserID = systemUser.ID;
        expect(await rolesList.Save()).toBe(true);
        createdListIds.push(rolesList.ID);

        const rv = new RunView(provider);
        // any -> returns userA (bare) AND userB (ID|<uuid>)
        const inRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Users',
                Filter: {
                    logic: 'and',
                    filters: [
                        { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                        { list: { listId: usersList.ID }, quantifier: 'any' },
                    ],
                },
                OrderBy: 'Name ASC',
                Fields: ['ID', 'Name'],
            },
            systemUser,
        );
        expect(inRes.Success).toBe(true);
        expect(inRes.Results.map((r) => r.ID.toLowerCase())).toEqual([userAId.toLowerCase(), userBId.toLowerCase()]);

        // none -> returns userC ONLY
        const notInRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Users',
                Filter: {
                    logic: 'and',
                    filters: [
                        { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                        { list: { listId: usersList.ID }, quantifier: 'none' },
                    ],
                },
                OrderBy: 'Name ASC',
                Fields: ['ID', 'Name'],
            },
            systemUser,
        );
        expect(notInRes.Success).toBe(true);
        expect(notInRes.Results.map((r) => r.ID.toLowerCase())).toEqual([userCId.toLowerCase()]);

        // Wrong-entity list fails closed for BOTH any and none
        for (const quantifier of ['any', 'none'] as const) {
            const wrongRes = await rv.RunView(
                {
                    EntityName: 'MJ: Users',
                    Filter: {
                        logic: 'and',
                        filters: [{ list: { listId: rolesList.ID }, quantifier }],
                    },
                },
                systemUser,
            );
            expect(wrongRes.Success).toBe(false);
            expect(wrongRes.ErrorMessage).toMatch(/entity|mismatch|List/i);
        }

        // Delete usersList (ON DELETE CASCADE removes ListDetails) -> BOTH any AND none must refuse (never fail open!)
        const deletedListId = usersList.ID;
        await pool.request().input('id', deletedListId).query('DELETE FROM __mj.ListDetail WHERE ListID = @id');
        await pool.request().input('id', deletedListId).query('DELETE FROM __mj.List WHERE ID = @id');

        for (const quantifier of ['any', 'none'] as const) {
            const delRes = await rv.RunView(
                {
                    EntityName: 'MJ: Users',
                    Filter: {
                        logic: 'and',
                        filters: [{ list: { listId: deletedListId }, quantifier }],
                    },
                },
                systemUser,
            );
            expect(delRes.Success).toBe(false);
            expect(delRes.ErrorMessage).toMatch(/not found|not readable|deleted/i);
        }
    });

    it('saves a runtime-compiled MJ: User View with WhereClause = 1 = 0, runs via ViewID and {%UserView%}, and updates DefinitionFingerprint on FilterState edits', async () => {
        const usersEntity = provider.EntityByName('MJ: Users')!;
        const runtimeFilterA: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            {
                                related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [{ field: 'Name', operator: 'eq', value: `${runTag}_role_Beta` }],
                                },
                            },
                        ],
                    },
                },
            ],
        };

        const view = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', systemUser);
        view.NewRecord();
        view.Name = `${runTag}_runtime_view`;
        view.EntityID = usersEntity.ID;
        view.UserID = systemUser.ID;
        view.FilterState = JSON.stringify(runtimeFilterA);
        expect(await view.Save()).toBe(true);
        createdViewIds.push(view.ID);

        // Stored WhereClause must be the fail-closed placeholder `1 = 0`
        expect(view.WhereClause).toBe(RUNTIME_COMPILED_VIEW_WHERE_CLAUSE);
        const fpA = await ComputeUserViewFingerprintAsync(view);

        // Executing via ViewID compiles FilterState at runtime and returns userA
        const rv = new RunView(provider);
        const viewRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Users', ViewID: view.ID, Fields: ['ID', 'Name'] },
            systemUser,
        );
        expect(viewRes.Success).toBe(true);
        expect(viewRes.Results.map((r) => r.ID.toLowerCase())).toEqual([userAId.toLowerCase()]);

        // Outer static view referencing {%UserView "<runtimeViewId>"%} also executes cleanly
        const outerView = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', systemUser);
        outerView.NewRecord();
        outerView.Name = `${runTag}_outer_userview_ref`;
        outerView.EntityID = usersEntity.ID;
        outerView.UserID = systemUser.ID;
        outerView.WhereClause = `ID IN ({%UserView "${view.ID}"%})`;
        expect(await outerView.Save()).toBe(true);
        createdViewIds.push(outerView.ID);

        const outerRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Users', ViewID: outerView.ID, Fields: ['ID', 'Name'] },
            systemUser,
        );
        expect(outerRes.Success).toBe(true);
        expect(outerRes.Results.map((r) => r.ID.toLowerCase())).toEqual([userAId.toLowerCase()]);

        // Editing FilterState (while WhereClause remains '1 = 0') changes ComputeUserViewFingerprintAsync
        const runtimeFilterB: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            {
                                related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [{ field: 'Name', operator: 'eq', value: `${runTag}_role_Alpha` }],
                                },
                            },
                        ],
                    },
                },
            ],
        };
        view.FilterState = JSON.stringify(runtimeFilterB);
        expect(await view.Save()).toBe(true);
        expect(view.WhereClause).toBe(RUNTIME_COMPILED_VIEW_WHERE_CLAUSE);
        const fpB = await ComputeUserViewFingerprintAsync(view);
        expect(fpB).not.toBe(fpA);
    });

    it('enforces non-Owner per-hop security (outer Read granted, inner hop CanRead refusal + active RLS on target hop)', async () => {
        const usersEntity = provider.EntityByName('MJ: Users')!;
        const rolesEntity = provider.EntityByName('MJ: Roles')!;
        const userRolesEntity = provider.EntityByName('MJ: User Roles')!;

        // Use a non-Owner user and grant Read on MJ: Users + MJ: User Roles via temporary override,
        // while keeping Read DENIED on MJ: Roles to prove inner-hop CanRead enforcement.
        const restrictedUser = new UserInfo(null, {
            ID: userCId,
            Name: `${runTag}_user_C`,
            Email: `${runTag}_C@example.test`,
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        });

        const origUsersPerm = usersEntity.GetUserPermisions.bind(usersEntity);
        const origUserRolesPerm = userRolesEntity.GetUserPermisions.bind(userRolesEntity);
        const origRolesPerm = rolesEntity.GetUserPermisions.bind(rolesEntity);
        const origRolesRls = rolesEntity.GetEffectiveRowFilterWhereClause.bind(rolesEntity);

        const rv = new RunView(provider);
        try {
            Object.defineProperty(usersEntity, 'GetUserPermisions', {
                value: (u: UserInfo) => (UUIDsEqual(u.ID, restrictedUser.ID) ? { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false } : origUsersPerm(u)),
                configurable: true,
            });
            Object.defineProperty(userRolesEntity, 'GetUserPermisions', {
                value: (u: UserInfo) => (UUIDsEqual(u.ID, restrictedUser.ID) ? { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false } : origUserRolesPerm(u)),
                configurable: true,
            });
            Object.defineProperty(rolesEntity, 'GetUserPermisions', {
                value: (u: UserInfo) => (UUIDsEqual(u.ID, restrictedUser.ID) ? { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false } : origRolesPerm(u)),
                configurable: true,
            });

            // 1. Inner-hop CanRead denied on MJ: Roles -> refused even though outer MJ: Users is readable!
            const deniedInner = await rv.RunView(
                {
                    EntityName: 'MJ: Users',
                    Filter: {
                        logic: 'and',
                        filters: [
                            { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                            {
                                related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [
                                        {
                                            related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                            quantifier: 'any',
                                            where: {
                                                logic: 'and',
                                                filters: [{ field: 'Name', operator: 'eq', value: `${runTag}_role_Alpha` }],
                                            },
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                },
                restrictedUser,
            );
            expect(deniedInner.Success).toBe(false);
            expect(deniedInner.ErrorMessage).toMatch(/does not have Read permission.*MJ: Roles/i);

            // 2. Inner-hop Read granted WITH active RLS on MJ: Roles restricting to roleBeta only ->
            // querying for roleAlpha returns 0 rows, querying for any role returns ONLY userA (who has roleBeta)!
            Object.defineProperty(rolesEntity, 'GetUserPermisions', {
                value: (u: UserInfo) => (UUIDsEqual(u.ID, restrictedUser.ID) ? { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false } : origRolesPerm(u)),
                configurable: true,
            });
            Object.defineProperty(rolesEntity, 'GetEffectiveRowFilterWhereClause', {
                value: (u: UserInfo, ...rest: unknown[]) => {
                    if (UUIDsEqual(u.ID, restrictedUser.ID)) {
                        return `[ID] = '${roleBetaId}'`;
                    }
                    return (origRolesRls as (...a: unknown[]) => string)(u, ...rest);
                },
                configurable: true,
            });

            const rlsScoped = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Users',
                    Filter: {
                        logic: 'and',
                        filters: [
                            { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                            {
                                related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                                quantifier: 'any',
                                where: {
                                    logic: 'and',
                                    filters: [
                                        {
                                            related: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
                                            quantifier: 'any',
                                            where: { logic: 'and', filters: [] },
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                    Fields: ['ID', 'Name'],
                },
                restrictedUser,
            );
            expect(rlsScoped.Success).toBe(true);
            // userB only has roleAlpha (hidden by RLS on Roles); ONLY userA has roleBeta!
            expect(rlsScoped.Results.map((r) => r.ID.toLowerCase())).toEqual([userAId.toLowerCase()]);
        } finally {
            Object.defineProperty(usersEntity, 'GetUserPermisions', { value: origUsersPerm, configurable: true });
            Object.defineProperty(userRolesEntity, 'GetUserPermisions', { value: origUserRolesPerm, configurable: true });
            Object.defineProperty(rolesEntity, 'GetUserPermisions', { value: origRolesPerm, configurable: true });
            Object.defineProperty(rolesEntity, 'GetEffectiveRowFilterWhereClause', { value: origRolesRls, configurable: true });
        }
    });

    it('executes a nested {%UserView%} pointing at a runtime-compiled inner view when the inner entity has a table-qualified RLS clause', async () => {
        const usersEntity = provider.EntityByName('MJ: Users')!;
        const innerView = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', systemUser);
        innerView.NewRecord();
        innerView.Name = `${runTag}_inner_rls_runtime`;
        innerView.EntityID = usersEntity.ID;
        innerView.UserID = systemUser.ID;
        innerView.FilterState = JSON.stringify({
            logic: 'and',
            filters: [
                { field: 'Name', operator: 'startswith', value: `${runTag}_user_` },
                { field: '__mj_CreatedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } },
            ],
        });
        expect(await innerView.Save()).toBe(true);
        createdViewIds.push(innerView.ID);

        const outerView = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', systemUser);
        outerView.NewRecord();
        outerView.Name = `${runTag}_outer_rls_nested_ref`;
        outerView.EntityID = usersEntity.ID;
        outerView.UserID = systemUser.ID;
        outerView.WhereClause = `ID IN ({%UserView "${innerView.ID}"%})`;
        expect(await outerView.Save()).toBe(true);
        createdViewIds.push(outerView.ID);

        const restrictedUser = new UserInfo(null, {
            ID: userCId,
            Name: `${runTag}_user_C`,
            Email: `${runTag}_C@example.test`,
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        });

        const origUsersPerm = usersEntity.GetUserPermisions.bind(usersEntity);
        const origUsersRls = usersEntity.GetEffectiveRowFilterWhereClause.bind(usersEntity);
        const rv = new RunView(provider);
        try {
            Object.defineProperty(usersEntity, 'GetUserPermisions', {
                value: (u: UserInfo) =>
                    UUIDsEqual(u.ID, restrictedUser.ID)
                        ? { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }
                        : origUsersPerm(u),
                configurable: true,
            });
            Object.defineProperty(usersEntity, 'GetEffectiveRowFilterWhereClause', {
                value: (u: UserInfo, _type: unknown, _prefix: unknown, binder?: { Bind?: (t: string, v: string) => string }, ...rest: unknown[]) => {
                    if (UUIDsEqual(u.ID, restrictedUser.ID)) {
                        const ph = binder?.Bind ? binder.Bind('UserID', userAId) : `'${userAId}'`;
                        return `[${usersEntity.BaseTable}].[ID] = ${ph}`;
                    }
                    return (origUsersRls as (...a: unknown[]) => string)(u, _type, _prefix, binder, ...rest);
                },
                configurable: true,
            });

            const res = await rv.RunView<{ ID: string }>(
                { EntityName: 'MJ: Users', ViewID: outerView.ID, Fields: ['ID', 'Name'] },
                restrictedUser,
            );
            expect(res.Success).toBe(true);
            expect(res.Results.map((r) => r.ID.toLowerCase())).toEqual([userAId.toLowerCase()]);
        } finally {
            Object.defineProperty(usersEntity, 'GetUserPermisions', { value: origUsersPerm, configurable: true });
            Object.defineProperty(usersEntity, 'GetEffectiveRowFilterWhereClause', { value: origUsersRls, configurable: true });
        }
    });
});
