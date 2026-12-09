import { describe, expect, it, vi } from 'vitest';
import {
    EntityFieldInfo,
    EntityInfo,
    ListFilterError,
    UserInfo,
    type CompositeFilterDescriptor,
} from '@memberjunction/core';
import { ViewInfo } from '@memberjunction/core-entities';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import type { RowFilterBoundParameter } from '../rowFilterParameters';
import { NamedQueryParameter } from '../typedQueryParameter';

class TestStructuredFilterProvider extends GenericDatabaseProvider {
    private readonly _platform: 'sqlserver' | 'postgresql';
    constructor(platform: 'sqlserver' | 'postgresql' = 'sqlserver') {
        super();
        this._platform = platform;
    }
    public override get PlatformKey(): 'sqlserver' | 'postgresql' {
        return this._platform;
    }
    public override QuoteIdentifier(name: string): string {
        return this._platform === 'postgresql' ? `"${name.replace(/"/g, '""')}"` : `[${name.replace(/\]/g, ']]')}]`;
    }
    public override QuoteSchemaAndView(schemaName: string, viewName: string): string {
        return `${this.QuoteIdentifier(schemaName)}.${this.QuoteIdentifier(viewName)}`;
    }
    public async ExecuteSQL<T>(): Promise<T[]> {
        return [];
    }
    public exposeBuildEntityHopSecurityCallback(user: UserInfo) {
        return this.buildEntityHopSecurityCallback(user);
    }
    public exposeValidateListFilters(
        filter: CompositeFilterDescriptor,
        entityInfo: EntityInfo,
        user: UserInfo,
    ) {
        return this.validateListFiltersForRunView(filter, entityInfo, user);
    }
    public exposeRenderViewWhereClause(viewEntity: Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0], user: UserInfo) {
        return this.RenderViewWhereClause(viewEntity, user);
    }
}

function makeEntity(id: string, name: string, canRead: boolean): EntityInfo {
    const entity = new EntityInfo({
        ID: id,
        Name: name,
        BaseTable: name.replace(/\W+/g, ''),
        BaseView: `vw${name.replace(/\W+/g, '')}`,
        SchemaName: '__mj',
    });
    const pk = new EntityFieldInfo({
        ID: `${id}-pk`,
        Name: 'ID',
        Sequence: 1,
        Type: 'uniqueidentifier',
        IsPrimaryKey: true,
        AllowsNull: false,
    });
    Object.defineProperty(entity, '_fields', { value: [pk], writable: true, configurable: true });
    Object.defineProperty(entity, 'GetUserPermisions', {
        value: () => ({ CanRead: canRead }),
        configurable: true,
    });
    Object.defineProperty(entity, 'GetEffectiveRowFilterWhereClause', {
        value: () => '',
        configurable: true,
    });
    return entity;
}

describe('GenericDatabaseProvider — structured filter runtime security & list validation', () => {
    const readerUser = new UserInfo(null, { ID: 'user-reader-1', Name: 'Reader', Email: 'reader@example.com' });

    it('refuses related hops when CanRead is false, entity is system-only, or entity is PostRunView-protected', () => {
        const provider = new TestStructuredFilterProvider();
        const hopCheck = provider.exposeBuildEntityHopSecurityCallback(readerUser);

        const deniedEntity = makeEntity('e-1', 'Secret Records', false);
        expect(() =>
            hopCheck({ entityInfo: deniedEntity, alias: '[_mj_r0]', user: readerUser }),
        ).toThrow(/does not have Read permission/i);

        const systemOnlyEntity = makeEntity('e-2', 'MJ: AI Agent Proposal Blind Reviews', true);
        expect(() =>
            hopCheck({ entityInfo: systemOnlyEntity, alias: '[_mj_r0]', user: readerUser }),
        ).toThrow(/server-only store/i);

        const recordAccessEntity = makeEntity('e-2b', 'MJ: Record Access Grants', true);
        expect(() =>
            hopCheck({ entityInfo: recordAccessEntity, alias: '[_mj_r0]', user: readerUser }),
        ).toThrow(/server-only store|record-access index/i);

        const postRunViewEntity = makeEntity('e-3', 'MJ: Artifacts', true);
        vi.spyOn(provider, 'IsPostRunViewProtectedEntity').mockReturnValue(true);
        expect(() =>
            hopCheck({ entityInfo: postRunViewEntity, alias: '[_mj_r0]', user: readerUser }),
        ).toThrow(/PostRunView/i);
    });

    it('fails closed with ListFilterError on missing/deleted lists for BOTH any and none and on wrong-entity lists', async () => {
        const provider = new TestStructuredFilterProvider();
        const usersEntity = makeEntity('10000000-0000-0000-0000-000000000001', 'MJ: Users', true);
        const listsEntity = makeEntity('10000000-0000-0000-0000-000000000005', 'MJ: Lists', true);
        const listDetailsEntity = makeEntity('10000000-0000-0000-0000-000000000006', 'MJ: List Details', true);
        vi.spyOn(provider, 'EntityByName').mockImplementation((name: string) => {
            if (name === 'MJ: Lists') return listsEntity;
            if (name === 'MJ: List Details') return listDetailsEntity;
            if (name === 'MJ: Users') return usersEntity;
            return undefined;
        });
        const otherEntityId = '99999999-9999-9999-9999-999999999999';
        const validListId = '22222222-3333-4444-5555-666666666666';
        const wrongEntityListId = '33333333-4444-5555-6666-777777777777';
        const deletedListId = '44444444-5555-6666-7777-888888888888';

        vi.spyOn(provider, 'InternalRunView').mockResolvedValue({
            Success: true,
            Results: [
                { ID: validListId.toUpperCase(), EntityID: usersEntity.ID },
                { ID: wrongEntityListId.toUpperCase(), EntityID: otherEntityId },
            ],
            UserViewObject: null,
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
        });

        // Valid list passes
        const okSet = await provider.exposeValidateListFilters(
            { logic: 'and', filters: [{ list: { listId: validListId }, quantifier: 'any' }] },
            usersEntity,
            readerUser,
        );
        expect(okSet.Has(validListId)).toBe(true);

        // Deleted / inaccessible list fails closed for BOTH any and none
        for (const quantifier of ['any', 'none'] as const) {
            await expect(
                provider.exposeValidateListFilters(
                    { logic: 'and', filters: [{ list: { listId: deletedListId }, quantifier }] },
                    usersEntity,
                    readerUser,
                ),
            ).rejects.toMatchObject({
                name: 'ListFilterError',
                Code: 'LIST_NOT_FOUND',
            });
        }

        // Wrong-entity list fails closed with LIST_ENTITY_MISMATCH
        await expect(
            provider.exposeValidateListFilters(
                { logic: 'and', filters: [{ list: { listId: wrongEntityListId }, quantifier: 'none' }] },
                usersEntity,
                readerUser,
            ),
        ).rejects.toBeInstanceOf(ListFilterError);
    });

    it('refuses RenderViewWhereClause on a runtime-compiled view when no parameter bag is provided', async () => {
        const provider = new TestStructuredFilterProvider();
        const mockView = {
            ID: 'v-1',
            Name: 'Runtime View',
            CustomWhereClause: false,
            SmartFilterEnabled: false,
            FilterState: JSON.stringify({
                logic: 'and',
                filters: [
                    {
                        field: 'ChangedAt',
                        operator: 'gte',
                        value: { relative: 'last', amount: 30, unit: 'days' },
                    },
                ],
            }),
        } as unknown as Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0];

        await expect(provider.exposeRenderViewWhereClause(mockView, readerUser)).rejects.toThrow(
            /cannot be rendered without a parameter bag/i,
        );
    });

    it('uses a per-call cryptographic nonce for runtimeFragments placeholders so forged literals cannot be substituted (P10) and preserves BASE empty-inner WhereClause (P2)', async () => {
        const provider = new TestStructuredFilterProvider();
        const usersEntity = makeEntity('10000000-0000-0000-0000-000000000001', 'MJ: Users', true);
        const createdAt = new EntityFieldInfo({
            ID: 'u-created',
            Name: '__mj_CreatedAt',
            Sequence: 2,
            Type: 'datetimeoffset',
            AllowsNull: false,
        });
        Object.defineProperty(createdAt, 'TSType', { value: 'Date', configurable: true });
        Object.defineProperty(usersEntity, '_fields', { value: [usersEntity.Fields[0], createdAt], writable: true, configurable: true });

        const innerRuntimeView = {
            ID: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
            Name: 'Inner Runtime View',
            EntityID: usersEntity.ID,
            ViewEntityInfo: usersEntity,
            CustomWhereClause: false,
            SmartFilterEnabled: false,
            WhereClause: '1 = 0',
            FilterState: JSON.stringify({
                logic: 'and',
                filters: [{ field: '__mj_CreatedAt', operator: 'gte', value: { relative: 'last', amount: 7, unit: 'days' } }],
            }),
        } as unknown as Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0];

        const innerLegacyEmptyView = {
            ID: 'cccccccc-dddd-eeee-ffff-000000000000',
            Name: 'Inner Legacy Empty View',
            EntityID: usersEntity.ID,
            ViewEntityInfo: usersEntity,
            CustomWhereClause: false,
            SmartFilterEnabled: false,
            WhereClause: '',
            FilterState: null,
        } as unknown as Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0];

        const outerView = {
            ID: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff',
            Name: 'Outer View With Forged Literal',
            EntityID: usersEntity.ID,
            ViewEntityInfo: usersEntity,
            CustomWhereClause: false,
            SmartFilterEnabled: false,
            WhereClause: `(Name <> '__MJ_RUNTIME_USERVIEW_FRAGMENT_0__') AND (ID IN ({%UserView "${innerRuntimeView.ID}"%}))`,
            FilterState: null,
        } as unknown as Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0];

        const outerLegacyView = {
            ID: 'dddddddd-eeee-ffff-0000-111111111111',
            Name: 'Outer Legacy View',
            EntityID: usersEntity.ID,
            ViewEntityInfo: usersEntity,
            CustomWhereClause: false,
            SmartFilterEnabled: false,
            WhereClause: `ID IN ({%UserView "${innerLegacyEmptyView.ID}"%})`,
            FilterState: null,
        } as unknown as Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0];

        vi.spyOn(ViewInfo, 'GetViewEntity').mockImplementation(async (id: string) => {
            if (id === innerRuntimeView.ID) return innerRuntimeView as never;
            if (id === innerLegacyEmptyView.ID) return innerLegacyEmptyView as never;
            return null;
        });

        const params1: unknown[] = [];
        const frags1 = new Map<string, string>();
        const rendered1 = await provider.RenderViewWhereClause(outerView, readerUser, [], params1 as never, undefined, frags1);

        const params2: unknown[] = [];
        const frags2 = new Map<string, string>();
        const rendered2 = await provider.RenderViewWhereClause(outerView, readerUser, [], params2 as never, undefined, frags2);

        expect(frags1.size).toBe(1);
        expect(frags2.size).toBe(1);
        const [ph1] = [...frags1.keys()];
        const [ph2] = [...frags2.keys()];
        // P10: Per-call cryptographic nonce differs across invocations and never collides with static forged literals
        expect(ph1).not.toBe(ph2);
        expect(ph1).toMatch(/^SELECT '__MJ_RV_[0-9a-f]{32}_0__'$/);
        expect(rendered1).toContain(`Name <> '__MJ_RUNTIME_USERVIEW_FRAGMENT_0__'`);
        expect(rendered1).toContain(ph1);

        // P2: Legacy non-runtime inner view with empty WhereClause emits exact BASE `WHERE ()` text
        const renderedLegacy = await provider.RenderViewWhereClause(outerLegacyView, readerUser, []);
        expect(renderedLegacy).toBe('ID IN (SELECT [ID] FROM [__mj].[vwMJUsers] WHERE ())');
    });

    it('aliases nested runtime-compiled {%UserView%} subqueries with bare _mj_uvN so qualified RLS clauses rewrite cleanly on both SQL Server and PostgreSQL without double-quoting', async () => {
        const makeContactEntity = (platform: 'sqlserver' | 'postgresql'): EntityInfo => {
            const entity = new EntityInfo({
                ID: '10000000-0000-0000-0000-000000000010',
                Name: 'Contacts',
                BaseTable: 'Contact',
                BaseView: 'vwContacts',
                SchemaName: 'crm',
            });
            const pk = new EntityFieldInfo({
                ID: 'c-pk',
                Name: 'ID',
                Sequence: 1,
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                AllowsNull: false,
            });
            const createdAt = new EntityFieldInfo({
                ID: 'c-created',
                Name: 'CreatedAt',
                Sequence: 2,
                Type: 'datetimeoffset',
                AllowsNull: false,
            });
            Object.defineProperty(createdAt, 'TSType', { value: 'Date', configurable: true });
            const ownerId = new EntityFieldInfo({
                ID: 'c-owner',
                Name: 'OwnerID',
                Sequence: 3,
                Type: 'uniqueidentifier',
                AllowsNull: false,
            });
            Object.defineProperty(entity, '_fields', { value: [pk, createdAt, ownerId], writable: true, configurable: true });
            Object.defineProperty(entity, 'GetUserPermisions', {
                value: () => ({ CanRead: true }),
                configurable: true,
            });
            Object.defineProperty(entity, 'GetEffectiveRowFilterWhereClause', {
                value: (_user: unknown, _type: unknown, _prefix: unknown, binder?: { Bind: (t: string, v: string) => string }) => {
                    const ph = binder ? binder.Bind('UserID', readerUser.ID) : `'${readerUser.ID}'`;
                    return platform === 'postgresql'
                        ? `"Contact"."OwnerID" = ${ph}`
                        : `[Contact].[OwnerID] = ${ph}`;
                },
                configurable: true,
            });
            return entity;
        };

        const fixedNow = new Date('2026-06-15T12:00:00.000Z');
        const expectedDate = new Date('2026-06-08T00:00:00.000Z');

        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const provider = new TestStructuredFilterProvider(platform);
            const contactEntity = makeContactEntity(platform);
            const innerViewA = {
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Recent Contacts A',
                EntityID: contactEntity.ID,
                ViewEntityInfo: contactEntity,
                CustomWhereClause: false,
                SmartFilterEnabled: false,
                WhereClause: '1 = 0',
                FilterState: JSON.stringify({
                    logic: 'and',
                    filters: [{ field: 'CreatedAt', operator: 'gte', value: { relative: 'last', amount: 7, unit: 'days' } }],
                }),
            } as unknown as Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0];
            const innerViewB = {
                ...innerViewA,
                ID: '22222222-2222-4222-8222-222222222222',
                Name: 'Recent Contacts B',
            } as unknown as Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0];
            const outerView = {
                ID: '33333333-3333-4333-8333-333333333333',
                Name: 'Outer Referencing Two Runtime Views',
                EntityID: contactEntity.ID,
                ViewEntityInfo: contactEntity,
                CustomWhereClause: false,
                SmartFilterEnabled: false,
                WhereClause: `ID IN ({%UserView "${innerViewA.ID}"%}) OR ID IN ({%UserView "${innerViewB.ID}"%})`,
                FilterState: null,
            } as unknown as Parameters<GenericDatabaseProvider['RenderViewWhereClause']>[0];

            vi.spyOn(ViewInfo, 'GetViewEntity').mockImplementation(async (id: string) => {
                if (id === innerViewA.ID) return innerViewA as never;
                if (id === innerViewB.ID) return innerViewB as never;
                return null;
            });

            const queryParameters: RowFilterBoundParameter[] = [];
            const runtimeFragments = new Map<string, string>();
            await provider.RenderViewWhereClause(outerView, readerUser, [], queryParameters, fixedNow, runtimeFragments);

            expect(runtimeFragments.size).toBe(2);
            const [sqlA, sqlB] = [...runtimeFragments.values()];
            if (platform === 'sqlserver') {
                expect(sqlA).toBe(
                    'SELECT [_mj_uv0].[ID] FROM [crm].[vwContacts] AS [_mj_uv0] WHERE (([_mj_uv0].[CreatedAt] >= @p0)) AND ([_mj_uv0].[OwnerID] = @p1)',
                );
                expect(sqlB).toBe(
                    'SELECT [_mj_uv1].[ID] FROM [crm].[vwContacts] AS [_mj_uv1] WHERE (([_mj_uv1].[CreatedAt] >= @p2)) AND ([_mj_uv1].[OwnerID] = @p3)',
                );
                expect(sqlA).not.toContain('[[');
                expect(queryParameters).toEqual([
                    new NamedQueryParameter('p0', expectedDate),
                    new NamedQueryParameter('p1', readerUser.ID),
                    new NamedQueryParameter('p2', expectedDate),
                    new NamedQueryParameter('p3', readerUser.ID),
                ]);
            } else {
                expect(sqlA).toBe(
                    'SELECT "_mj_uv0"."ID" FROM "crm"."vwContacts" AS "_mj_uv0" WHERE (("_mj_uv0"."CreatedAt" >= $1)) AND ("_mj_uv0"."OwnerID" = $2)',
                );
                expect(sqlB).toBe(
                    'SELECT "_mj_uv1"."ID" FROM "crm"."vwContacts" AS "_mj_uv1" WHERE (("_mj_uv1"."CreatedAt" >= $3)) AND ("_mj_uv1"."OwnerID" = $4)',
                );
                expect(sqlA).not.toContain('""');
                expect(queryParameters).toEqual([
                    new NamedQueryParameter('$1', expectedDate),
                    new NamedQueryParameter('$2', readerUser.ID),
                    new NamedQueryParameter('$3', expectedDate),
                    new NamedQueryParameter('$4', readerUser.ID),
                ]);
            }
        }
    });
});
