/**
 * The MCP entity tools return encrypted field values the way the GraphQL resolvers do: a field
 * with AllowDecryptInAPI off comes back as the encrypted sentinel.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import type { MCPSessionContext, ToolConfig } from '../Server.js';

const ENTITY_ID = 'C0000000-0000-4000-8000-000000000002';
const ENTITY_NAME = 'Service Connections';
const ROW = { ID: 'row-1', Name: 'Primary', SecretValue: 'sample-plain-secret' };

const { state } = vi.hoisted(() => ({ state: { entity: null as EntityInfo | null } }));

class FakeRecord {
    constructor(public EntityInfo: EntityInfo) {}
    async InnerLoad(): Promise<boolean> {
        return true;
    }
    async GetDataObject(): Promise<Record<string, string>> {
        return { ...ROW };
    }
    async GetDataObjectJSON(): Promise<string> {
        return JSON.stringify(await this.GetDataObject());
    }
}

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        Metadata: class {
            get Entities() {
                return state.entity ? [state.entity] : [];
            }
            EntityByID(id: string) {
                return state.entity && state.entity.ID === id ? state.entity : undefined;
            }
            async GetEntityObject() {
                return new FakeRecord(state.entity as EntityInfo);
            }
        },
        RunView: class {
            async RunView() {
                return { Success: true, Results: [{ ...ROW }], RowCount: 1 };
            }
        },
    };
});

vi.mock('@memberjunction/server', () => ({}));

import { addEntityGetTool as AddEntityGetTool, addEntityRunViewTool as AddEntityRunViewTool } from '../Server.js';

function encryptedEntity(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID, Name: ENTITY_NAME, ClassName: 'ServiceConnections', SchemaName: 'dbo', BaseTable: 'ServiceConnection',
        BaseView: 'vwServiceConnections', IncludeInAPI: true,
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

function capture(register: (add: (c: ToolConfig) => void, e: EntityInfo) => void): ToolConfig {
    let captured: ToolConfig | null = null;
    register((c) => { captured = c; }, state.entity as EntityInfo);
    if (!captured) throw new Error('tool was not registered');
    return captured;
}

const caller = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'c@example.com', IsActive: true });
const session: MCPSessionContext = { user: caller, authMethod: 'apiKey' };

describe('MCP entity tools and encrypted fields', () => {
    beforeEach(() => {
        state.entity = encryptedEntity();
    });

    it('Get returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const out = JSON.parse(await capture(AddEntityGetTool).execute({ ID: 'row-1' }, session)) as Record<string, string>;

        expect(out.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(out.Name).toBe('Primary');
    });

    it('Run view returns the sentinel for a field with AllowDecryptInAPI off', async () => {
        const out = JSON.parse(await capture(AddEntityRunViewTool).execute({}, session)) as { Results: Record<string, string>[] };

        expect(out.Results[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(out.Results[0].Name).toBe('Primary');
    });
});
