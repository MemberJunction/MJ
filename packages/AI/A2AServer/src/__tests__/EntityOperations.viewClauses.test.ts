/**
 * A2A queryEntity screens the caller's filter and sort as the GraphQL and REST view routes do: a
 * clause the screen refuses never reaches RunView, and a plain one passes through unchanged as the
 * configured A2A user.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';

const { state } = vi.hoisted(() => ({
    state: { runViewCalls: [] as Array<{ params: RunViewParams; user: unknown }>, users: [] as unknown[] },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: class {
            async RunView(params: RunViewParams, user: unknown) {
                state.runViewCalls.push({ params, user });
                return { Success: true, Results: [{ ID: 'n1', Body: 'open' }], ErrorMessage: '' };
            }
        },
    };
});

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return { ...actual, UserCache: { Instance: { get Users() { return state.users; } } } };
});

vi.mock('../config.js', () => ({ a2aServerSettings: {} }));

import { EntityOperations } from '../EntityOperations';

const ENTITY_ID = 'B0000000-0000-4000-8000-000000000005';
const ENTITY_NAME = 'Screened Notes';

const a2aUser = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', Name: 'A2A', Email: 'a2a@example.com', IsActive: true });

let entity: EntityInfo;

function provider(): IMetadataProvider {
    return { Entities: [entity] } as Partial<IMetadataProvider> as IMetadataProvider;
}

describe('A2A queryEntity: caller filter and sort are screened like the GraphQL and REST view routes', () => {
    beforeEach(() => {
        entity = new EntityInfo({
            ID: ENTITY_ID, Name: ENTITY_NAME, ClassName: 'ScreenedNotes', SchemaName: 'dbo', BaseTable: 'Note', BaseView: 'vwScreenedNotes',
            Fields: [
                { ID: 'n-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: ENTITY_NAME, Type: 'nvarchar', IsPrimaryKey: true },
                { ID: 'n-body', EntityID: ENTITY_ID, Sequence: 2, Name: 'Body', Entity: ENTITY_NAME, Type: 'nvarchar', AllowsNull: true },
            ],
        });
        state.runViewCalls = [];
        state.users = [a2aUser];
    });

    it('refuses a filter the screen refuses and does not run the view', async () => {
        const out = await new EntityOperations(provider()).queryEntity(ENTITY_NAME, { extraFilter: 'ID IN (SELECT ID FROM dbo.Unlisted)' });

        expect(out.success).toBe(false);
        expect(out.errorMessage).toMatch(/Invalid ExtraFilter/);
        expect(state.runViewCalls).toHaveLength(0);
    });

    it('refuses a sort the screen refuses and does not run the view', async () => {
        const out = await new EntityOperations(provider()).queryEntity(ENTITY_NAME, { orderBy: '(SELECT TOP 1 Body FROM dbo.Unlisted)' });

        expect(out.success).toBe(false);
        expect(out.errorMessage).toMatch(/Invalid OrderBy/);
        expect(state.runViewCalls).toHaveLength(0);
    });

    it('refuses a filter or sort on the change history columns of MJ: Record Changes', async () => {
        entity = new EntityInfo({ ID: 'B0000000-0000-4000-8000-000000000007', Name: 'MJ: Record Changes', ClassName: 'MJRecordChanges', SchemaName: '__mj', BaseTable: 'RecordChange', BaseView: 'vwRecordChanges' });

        const filtered = await new EntityOperations(provider()).queryEntity('MJ: Record Changes', { extraFilter: "ChangesJSON LIKE '%a%'" });
        const sorted = await new EntityOperations(provider()).queryEntity('MJ: Record Changes', { orderBy: 'FullRecordJSON' });

        expect(filtered.success).toBe(false);
        expect(filtered.errorMessage).toMatch(/Invalid ExtraFilter: .* cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
        expect(sorted.success).toBe(false);
        expect(sorted.errorMessage).toMatch(/Invalid OrderBy: .* cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
        expect(state.runViewCalls).toHaveLength(0);
    });

    it('passes a plain filter and sort through to the view as the A2A user', async () => {
        const out = await new EntityOperations(provider()).queryEntity(ENTITY_NAME, { extraFilter: "Body = 'open'", orderBy: 'Body DESC' });

        expect(out.success).toBe(true);
        expect(state.runViewCalls).toHaveLength(1);
        expect(state.runViewCalls[0].params.ExtraFilter).toBe("Body = 'open'");
        expect(state.runViewCalls[0].params.OrderBy).toBe('Body DESC');
        expect(state.runViewCalls[0].user).toBe(a2aUser);
    });
});
