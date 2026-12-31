import { describe, expect, it } from 'vitest';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetEntityListAction } from '../custom/data/get-entity-list.action.js';

function makeEntity(name: string, schemaName: string, canRead: boolean): EntityInfo {
    return {
        ID: `id-${name}`,
        Name: name,
        SchemaName: schemaName,
        Description: `${name} description`,
        VirtualEntity: false,
        ScopeDefault: '',
        GetUserPermisions: () => ({ CanRead: canRead, CanCreate: false, CanUpdate: false, CanDelete: false }),
    } as unknown as EntityInfo;
}

describe('GetEntityListAction read permission filtering', () => {
    it('returns only entities the acting user can read and refuses inactive or missing users', async () => {
        const action = new GetEntityListAction();
        const provider = {
            Entities: [
                makeEntity('Contacts', 'dbo', true),
                makeEntity('SecretAudit', 'security', false),
            ],
        } as unknown as IMetadataProvider;

        const missing = await action.Run({
            Action: { ID: 'a-1', Name: 'Get Entity List' } as never,
            Params: [],
            Filters: [],
            Provider: provider,
            ContextUser: undefined as unknown as UserInfo,
        });
        expect(missing.Success).toBe(false);
        expect(missing.ResultCode).toBe('ACCESS_DENIED');

        const inactive = await action.Run({
            Action: { ID: 'a-1', Name: 'Get Entity List' } as never,
            Params: [],
            Filters: [],
            Provider: provider,
            ContextUser: { ID: 'u-1', IsActive: false } as UserInfo,
        });
        expect(inactive.Success).toBe(false);
        expect(inactive.ResultCode).toBe('ACCESS_DENIED');

        const params = {
            Action: { ID: 'a-1', Name: 'Get Entity List' } as never,
            Params: [],
            Filters: [],
            Provider: provider,
            ContextUser: { ID: 'u-1', IsActive: true } as UserInfo,
        };
        const res = await action.Run(params) as { Success: boolean; Entities?: Array<{ Name: string }> };
        expect(res.Success).toBe(true);
        const names = (res.Entities ?? []).map((e) => e.Name);
        expect(names).toEqual(['Contacts']);
    });
});
