import { describe, expect, it, vi } from 'vitest';
import {
    EntityFieldInfo,
    EntityInfo,
    ListFilterError,
    UserInfo,
    type CompositeFilterDescriptor,
} from '@memberjunction/core';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';

class TestStructuredFilterProvider extends GenericDatabaseProvider {
    public override get PlatformKey(): 'sqlserver' | 'postgresql' {
        return 'sqlserver';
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
});
