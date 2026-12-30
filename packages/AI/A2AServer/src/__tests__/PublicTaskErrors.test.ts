import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ a2aServerSettings: {} }));
vi.mock('@memberjunction/server', () => ({}));
import { EntityInfo, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { EntityOperations } from '../EntityOperations.js';

describe('A2A public task errors', () => {
    it('redacts thrown provider errors from EntityOperations', async () => {
        const entity = new EntityInfo({
            ID: 'B0000000-0000-4000-8000-000000000006',
            Name: 'Items',
            ClassName: 'Items',
            SchemaName: 'dbo',
            BaseTable: 'Item',
            BaseView: 'vwItems',
            Fields: [{ ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Sequence: 1 }],
        });
        const provider = {
            Entities: [entity],
            EntityByName: () => entity,
            GetEntityObject: async () => {
                throw new Error('SELECT SecretColumn FROM PrivateTable failed');
            },
        } as unknown as IMetadataProvider;
        const user = new UserInfo(undefined, { ID: 'u1', Name: 'Reader', Email: 'reader@example.test', UserRoles: [] });
        const ops = new EntityOperations(user, provider);
        const result = await ops.processOperation('get', 'Items', { ID: '11111111-1111-4111-8111-111111111111' });
        expect(result.success).toBe(false);
        expect(result.errorMessage).toBe('The operation failed.');
        expect(result.errorMessage).not.toContain('SecretColumn');
    });
});
