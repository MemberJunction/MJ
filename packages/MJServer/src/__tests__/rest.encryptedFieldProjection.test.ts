/**
 * The REST entity and view endpoints return encrypted field values the way the GraphQL resolvers
 * do: a field with AllowDecryptInAPI off comes back as the encrypted sentinel.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';

const { state } = vi.hoisted(() => ({
    state: {
        entity: null as unknown,
        record: null as unknown,
        runViewResult: null as unknown,
        viewEntityName: '' as string,
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockMetadata {
        get Entities() {
            return [state.entity];
        }
        EntityByID(id: string) {
            return (state.entity as { ID: string }).ID === id ? state.entity : undefined;
        }
        async GetEntityObject() {
            return state.record;
        }
    }
    class MockRunView {
        get ProviderToUse() {
            return {};
        }
        async RunView(params: { EntityName?: string }) {
            if (params.EntityName === 'MJ: User Views') {
                return { Success: true, Results: [{ Entity: state.viewEntityName }] };
            }
            return state.runViewResult;
        }
        async RunViews(params: unknown[]) {
            return params.map(() => state.runViewResult);
        }
    }
    return {
        ...actual,
        Metadata: MockMetadata,
        RunView: MockRunView,
        LoadRecordPassingReadHooks: async () => true,
    };
});

vi.mock('@memberjunction/generic-database-provider', () => ({
    ClientClauseScreen: { ScreenViewClauses: () => undefined, DialectFor: () => 'sqlserver' },
    RunWithReadLimitsBudget: <T>(fn: () => T) => fn(),
    GetEnforcedReadLimits: () => ({ AssertBatchSize: () => undefined }),
    ReadLimitError: class ReadLimitError extends Error {},
}));

import { EntityInfo, UserInfo } from '@memberjunction/core';
import { EntityCRUDHandler } from '../rest/EntityCRUDHandler.js';
import { ViewOperationsHandler } from '../rest/ViewOperationsHandler.js';

const ENTITY_ID = 'C0000000-0000-4000-8000-000000000001';
const ENTITY_NAME = 'Service Connections';
const ROW = { ID: 'row-1', Name: 'Primary', SecretValue: 'sample-plain-secret' };

function encryptedEntity(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID, Name: ENTITY_NAME, SchemaName: 'dbo', BaseTable: 'ServiceConnection', BaseView: 'vwServiceConnections',
        IncludeInAPI: true, Permissions: [],
        Fields: [
            { ID: 'f-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: ENTITY_NAME, Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'f-name', EntityID: ENTITY_ID, Sequence: 2, Name: 'Name', Entity: ENTITY_NAME, Type: 'nvarchar' },
            {
                ID: 'f-secret', EntityID: ENTITY_ID, Sequence: 3, Name: 'SecretValue', Entity: ENTITY_NAME, Type: 'nvarchar',
                AllowsNull: true, Encrypt: true, EncryptionKeyID: 'key-1', AllowDecryptInAPI: false, SendEncryptedValue: false,
            },
        ],
    });
}

function makeRecord(entity: EntityInfo) {
    return {
        EntityInfo: entity,
        Dirty: false,
        CheckPermissions: () => true,
        NewRecord: () => undefined,
        Set: () => undefined,
        Validate: () => ({ Success: true, Errors: [] }),
        Save: async () => true,
        GetDataObject: async () => ({ ...ROW }),
    };
}

function makeUser(): UserInfo {
    const u = new UserInfo();
    u.ID = 'user-1';
    u.Name = 'Reader';
    return u;
}

describe('REST endpoints and encrypted fields', () => {
    beforeEach(() => {
        const entity = encryptedEntity();
        vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({ CanRead: true } as ReturnType<EntityInfo['GetUserPermisions']>);
        state.entity = entity;
        state.record = makeRecord(entity);
        state.runViewResult = { Success: true, Results: [{ ...ROW }], RowCount: 1 };
        state.viewEntityName = ENTITY_NAME;
    });

    it('get returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const out = await EntityCRUDHandler.getEntity(ENTITY_NAME, 'row-1', null, makeUser());

        expect(out.success).toBe(true);
        expect(out.entity.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(out.entity.Name).toBe('Primary');
    });

    it('create and update return the sentinel for a field with AllowDecryptInAPI off', async () => {
        const created = await EntityCRUDHandler.createEntity(ENTITY_NAME, { Name: 'Primary' }, makeUser());
        const updated = await EntityCRUDHandler.updateEntity(ENTITY_NAME, 'row-1', { Name: 'Primary' }, makeUser());

        expect(created.entity.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(updated.entity.SecretValue).toBe(ENCRYPTED_SENTINEL);
    });

    it('update returns the sentinel after a save', async () => {
        const record = { ...makeRecord(state.entity as EntityInfo), Dirty: true, Save: vi.fn(async () => true) };
        state.record = record;

        const updated = await EntityCRUDHandler.updateEntity(ENTITY_NAME, 'row-1', { Name: 'Changed' }, makeUser());

        expect(record.Save).toHaveBeenCalledTimes(1);
        expect(updated.success).toBe(true);
        expect(updated.entity.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(updated.entity.Name).toBe('Primary');
    });

    it('view endpoints return the sentinel for a field with AllowDecryptInAPI off', async () => {
        const single = await ViewOperationsHandler.runView({ EntityName: ENTITY_NAME }, makeUser());
        const batch = await ViewOperationsHandler.runViews([{ EntityName: ENTITY_NAME }], makeUser());
        const list = await ViewOperationsHandler.listEntities({ EntityName: ENTITY_NAME }, makeUser());

        expect(single.result?.Results[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(batch.results?.[0].Results[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(list.Results[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(single.result?.Results[0].Name).toBe('Primary');
    });

    it('a view asks for plain rows, so every row passes through the projection', async () => {
        const params = { EntityName: ENTITY_NAME, ResultType: 'entity_object' as const };

        await ViewOperationsHandler.runView(params, makeUser());

        expect(params.ResultType).toBe('simple');
    });

    it('a saved view must belong to the entity the request names', async () => {
        state.viewEntityName = 'Other Entity';

        const single = await ViewOperationsHandler.runView({ EntityName: ENTITY_NAME, ViewName: 'Saved' }, makeUser());
        const batch = await ViewOperationsHandler.runViews([{ EntityName: ENTITY_NAME, ViewName: 'Saved' }], makeUser());

        expect(single.success).toBe(false);
        expect(single.error).toContain('does not match');
        expect(batch.success).toBe(false);
        await expect(ViewOperationsHandler.listEntities({ EntityName: ENTITY_NAME, ViewName: 'Saved' }, makeUser())).rejects.toThrow('does not match');
    });

    it('a saved view that is not found is refused', async () => {
        state.viewEntityName = '';

        const single = await ViewOperationsHandler.runView({ EntityName: ENTITY_NAME, ViewName: 'Missing' }, makeUser());
        const batch = await ViewOperationsHandler.runViews([{ EntityName: ENTITY_NAME, ViewName: 'Missing' }], makeUser());

        expect(single.success).toBe(false);
        expect(single.error).toContain('was not found');
        expect(batch.success).toBe(false);
        expect(batch.error).toContain('was not found');
        await expect(ViewOperationsHandler.listEntities({ EntityName: ENTITY_NAME, ViewName: 'Missing' }, makeUser())).rejects.toThrow('was not found');
    });

    it('a saved view of the named entity runs and is projected', async () => {
        const single = await ViewOperationsHandler.runView({ EntityName: ENTITY_NAME, ViewName: 'Saved' }, makeUser());

        expect(single.success).toBe(true);
        expect(single.result?.Results[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
    });
});
