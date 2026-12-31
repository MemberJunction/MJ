/**
 * Agent data preloading returns encrypted field values the way the GraphQL resolvers do: a field
 * with AllowDecryptInAPI off comes back as the encrypted sentinel.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { BaseEntity, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';

const ROW = { ID: 'row-1', Name: 'Primary', SecretValue: 'sample-plain-secret' };

const { state } = vi.hoisted(() => ({ state: { row: null as BaseEntity | null, entity: null as EntityInfo | null, resultTypes: [] as string[] } }));

vi.mock('@memberjunction/aiengine', () => ({ AIEngine: {} }));
vi.mock('@memberjunction/core-entities', () => ({}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        Metadata: class {
            EntityByName(name: string) {
                return state.entity && state.entity.Name === name ? state.entity : undefined;
            }
            EntityByID(id: string) {
                return state.entity && state.entity.ID === id ? state.entity : undefined;
            }
        },
        RunView: class {
            async RunView(params: { ResultType: string }) {
                state.resultTypes.push(params.ResultType);
                return { Success: true, Results: [state.row ?? { ...ROW }] };
            }
        },
    };
});

import { AgentDataPreloader } from '../AgentDataPreloader';

const ENTITY_ID = 'C0000000-0000-4000-8000-000000000005';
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

const caller = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'c@example.com', IsActive: true });

type RunViewSource = { Name: string; EntityName: string; ResultType: string };
type ExecuteRunView = (source: RunViewSource, user: UserInfo, provider?: IMetadataProvider) => Promise<Record<string, string>[]>;

function executeRunView(source: RunViewSource, provider?: IMetadataProvider): Promise<Record<string, string>[]> {
    const preloader = AgentDataPreloader.Instance as unknown as { executeRunView: ExecuteRunView };
    return preloader.executeRunView(source, caller, provider);
}

describe('agent data preloading and encrypted fields', () => {
    beforeEach(() => {
        state.row = null;
        state.entity = encryptedEntity();
        state.resultTypes.length = 0;
    });

    it('a RunView source returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const rows = await executeRunView({ Name: 'Connections', EntityName: ENTITY_NAME, ResultType: 'simple' });

        expect(rows[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(rows[0].Name).toBe('Primary');
    });

    it('a RunView source set to entity objects returns plain projected rows even without encrypted fields', async () => {
        const entity = encryptedEntity();
        entity.Fields.forEach((f) => (f.Encrypt = false));
        state.entity = entity;
        const rows = await executeRunView({ Name: 'Connections', EntityName: ENTITY_NAME, ResultType: 'entity_object' });

        expect(state.resultTypes).toEqual(['simple']);
        expect(rows).toEqual([ROW]);
    });

    it('a RunView source set to entity objects runs as plain rows when the entity hides an encrypted field', async () => {
        const rows = await executeRunView({ Name: 'Connections', EntityName: ENTITY_NAME, ResultType: 'entity_object' });

        expect(state.resultTypes).toEqual(['simple']);
        expect(rows[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
    });

    it('materializes unexpected entity instances before projection without exposing methods', async () => {
        class Connection extends BaseEntity {}
        const entity = new Connection(state.entity!);
        vi.spyOn(entity, 'GetAll').mockReturnValue({ ...ROW });
        state.row = entity;
        const rows = await executeRunView({ Name: 'Connections', EntityName: ENTITY_NAME, ResultType: 'entity_object' });
        expect(entity.GetAll).toHaveBeenCalledOnce();
        expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
        expect(rows[0]).toEqual({ ...ROW, SecretValue: ENCRYPTED_SENTINEL });
        expect(rows[0]).not.toHaveProperty('GetAll');
    });

    it('reads entity metadata from the provider the caller passes', async () => {
        const entity = encryptedEntity();
        state.entity = null;
        const provider = {
            EntityByName: (name: string) => (name === ENTITY_NAME ? entity : undefined),
            EntityByID: (id: string) => (id === ENTITY_ID ? entity : undefined),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const rows = await executeRunView({ Name: 'Connections', EntityName: ENTITY_NAME, ResultType: 'simple' }, provider);

        expect(rows[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
    });
});
