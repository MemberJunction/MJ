/**
 * The record CRUD actions return encrypted field values the way the GraphQL resolvers do: a field
 * with AllowDecryptInAPI off comes back as the encrypted sentinel.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { EntityInfo, UserInfo } from '@memberjunction/core';

const ROW = { ID: 'row-1', Name: 'Primary', SecretValue: 'sample-plain-secret' };

vi.mock('@memberjunction/actions-base', () => ({}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class BaseAction {
        protected getStringParam(params: { Params: { Name: string; Value: unknown }[] }, name: string): string | undefined {
            return params.Params.find((p) => p.Name === name)?.Value as string | undefined;
        }
        protected getNumericParam(_params: unknown, _name: string, fallback: number): number {
            return fallback;
        }
        protected getBooleanParam(_params: unknown, _name: string, fallback: boolean): boolean {
            return fallback;
        }
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: class {
            async RunView() {
                return { Success: true, Results: [{ ...ROW }], TotalRowCount: 1 };
            }
        },
    };
});

import { GetRecordAction } from '../custom/crud/get-record.action';
import { GetRecordsAction } from '../custom/crud/get-records.action';
import { DeleteRecordAction } from '../custom/crud/delete-record.action';

const ENTITY_ID = 'C0000000-0000-4000-8000-000000000004';
const ENTITY_NAME = 'Service Connections';

function encryptedEntity(): EntityInfo {
    return new EntityInfo({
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
}

let entity: EntityInfo;

function provider() {
    const record = {
        EntityInfo: entity,
        InnerLoad: async () => true,
        GetAll: () => ({ ...ROW }),
        Delete: async () => true,
    };
    return {
        EntityByName: (name: string) => (name === ENTITY_NAME ? entity : undefined),
        EntityByID: (id: string) => (id === ENTITY_ID ? entity : undefined),
        GetEntityObject: async () => record,
    };
}

const caller = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'c@example.com', IsActive: true });

function runParams(params: { Name: string; Value: unknown; Type: string }[]) {
    return { Params: params, ContextUser: caller, Provider: provider() } as never;
}

function output(result: { Params?: { Name: string; Value: unknown }[] }, name: string): unknown {
    return result.Params?.find((p) => p.Name === name)?.Value;
}

describe('record CRUD actions and encrypted fields', () => {
    beforeEach(() => {
        entity = encryptedEntity();
    });

    it('Get Record returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const result = await new GetRecordAction()['InternalRunAction'](runParams([
            { Name: 'EntityName', Value: ENTITY_NAME, Type: 'Input' },
            { Name: 'PrimaryKey', Value: { ID: 'row-1' }, Type: 'Input' },
        ]));

        const record = output(result, 'Record') as Record<string, string>;
        expect(record.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(record.Name).toBe('Primary');
    });

    it('Get Records returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const result = await new GetRecordsAction()['InternalRunAction'](runParams([
            { Name: 'EntityName', Value: ENTITY_NAME, Type: 'Input' },
        ]));

        const records = output(result, 'Records') as Record<string, string>[];
        expect(records[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(records[0].Name).toBe('Primary');
    });

    it('Delete Record returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const result = await new DeleteRecordAction()['InternalRunAction'](runParams([
            { Name: 'EntityName', Value: ENTITY_NAME, Type: 'Input' },
            { Name: 'PrimaryKey', Value: { ID: 'row-1' }, Type: 'Input' },
        ]));

        const record = output(result, 'DeletedRecord') as Record<string, string>;
        expect(record.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(record.Name).toBe('Primary');
    });
});
