import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import type { ToolConfig } from '../Server.js';
import { addEntityGetTool as AddEntityGetTool } from '../Server.js';

vi.mock('@memberjunction/server', () => ({}));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: { Instance: {} } }));
vi.mock('../config.js', () => ({ McpServerSettings: {} }));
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
        const user = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'caller@example.com', IsActive: true });
        const tools: ToolConfig[] = [];
        AddEntityGetTool(tool => tools.push(tool), entity);
        await expect(tools[0].execute({}, { user, authMethod: 'apiKey' })).rejects.toThrow('The operation failed.');
    });
});
