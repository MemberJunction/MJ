import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { addEntityGetTool, type MCPSessionContext } from '../Server.js';

vi.mock('@memberjunction/server', () => ({}));
vi.mock('../config.js', () => ({ mcpServerSettings: {} }));
vi.mock('@memberjunction/core', async original => ({
    ...await original<typeof import('@memberjunction/core')>(),
    Metadata: class {
        async GetEntityObject() {
            throw new Error('Access denied: private provider detail');
        }
    },
}));

describe('Entity tool exceptions', () => {
    it('returns a public failure when loading the record throws', async () => {
        const entity = new EntityInfo({
            ID: 'B0000000-0000-4000-8000-000000000005', Name: 'Items', ClassName: 'Items',
            SchemaName: 'dbo', BaseTable: 'Item', BaseView: 'vwItems', Fields: [],
        });
        const user = new UserInfo(undefined, { ID: 'C0000000-0000-4000-8000-000000000005', Name: 'Reader', Email: 'reader@example.test', UserRoles: [] });
        let tool: { execute: (props: Record<string, unknown>, session: MCPSessionContext) => Promise<string> } | undefined;
        addEntityGetTool(config => { tool = config as unknown as typeof tool; }, entity);
        await expect(tool!.execute({}, { user, authMethod: 'oauth' })).rejects.toThrow('The operation failed.');
    });
});
