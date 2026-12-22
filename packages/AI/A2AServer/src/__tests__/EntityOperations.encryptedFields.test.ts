/**
 * A2A entity operations return encrypted field values the way the GraphQL resolvers do: a field
 * with AllowDecryptInAPI off comes back as the encrypted sentinel.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';

const ROW = { ID: 'row-1', Name: 'Primary', SecretValue: 'sample-plain-secret' };

const { users } = vi.hoisted(() => ({ users: [] as unknown[] }));

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return { ...actual, UserCache: { Instance: { Users: users } } };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: class {
            async RunView() {
                return { Success: true, Results: [{ ...ROW }], RowCount: 1 };
            }
        },
    };
});

vi.mock('../config.js', () => ({ a2aServerSettings: {} }));

import { EntityOperations } from '../EntityOperations';

const ENTITY_ID = 'C0000000-0000-4000-8000-000000000003';
const ENTITY_NAME = 'Service Connections';

let entity: EntityInfo;

function provider(): IMetadataProvider {
    const record = {
        EntityInfo: entity,
        InnerLoad: async () => true,
        GetDataObject: async () => ({ ...ROW }),
    };
    return {
        Entities: [entity],
        EntityByID: (id: string) => (id === entity.ID ? entity : undefined),
        GetEntityObject: async () => record,
    } as Partial<IMetadataProvider> as IMetadataProvider;
}

describe('A2A entity operations and encrypted fields', () => {
    beforeEach(() => {
        users.length = 0;
        users.push(new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Agent', Email: 'a@example.com', IsActive: true }));
        entity = new EntityInfo({
            ID: ENTITY_ID, Name: ENTITY_NAME, ClassName: 'ServiceConnections', SchemaName: 'dbo', BaseTable: 'ServiceConnection',
            BaseView: 'vwServiceConnections',
            Fields: [
                { ID: 'f-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: ENTITY_NAME, Type: 'nvarchar', IsPrimaryKey: true },
                { ID: 'f-name', EntityID: ENTITY_ID, Sequence: 2, Name: 'Name', Entity: ENTITY_NAME, Type: 'nvarchar' },
                {
                    ID: 'f-secret', EntityID: ENTITY_ID, Sequence: 3, Name: 'SecretValue', Entity: ENTITY_NAME, Type: 'nvarchar',
                    AllowsNull: true, Encrypt: true, EncryptionKeyID: 'key-1', AllowDecryptInAPI: false, SendEncryptedValue: false,
                },
            ],
        });
    });

    it('get returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const out = await new EntityOperations(provider()).getEntity(ENTITY_NAME, { ID: 'row-1' });

        const record = JSON.parse(out.result) as Record<string, string>;
        expect(record.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(record.Name).toBe('Primary');
    });

    it('query returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const out = await new EntityOperations(provider()).queryEntity(ENTITY_NAME, {});

        expect(out.result.Results[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(out.result.Results[0].Name).toBe('Primary');
    });
});
