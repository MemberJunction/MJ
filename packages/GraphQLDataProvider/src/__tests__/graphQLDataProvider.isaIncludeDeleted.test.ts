import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import { GraphQLDataProvider } from '../graphQLDataProvider';

describe('GraphQLDataProvider — FindISAChildEntity/Entities IncludeDeleted forwarding (#6805 PR 1)', () => {
    const parentInfo = { Name: 'People', IsParentType: true } as unknown as EntityInfo;

    it('omits IncludeDeleted by default and forwards IncludeDeleted: true when requested', async () => {
        const provider = new GraphQLDataProvider();
        const execSpy = vi.spyOn(provider, 'ExecuteGQL').mockResolvedValue({
            FindISAChildEntity: { Success: true, ChildEntityName: 'Sales Contacts' },
            FindISAChildEntities: { Success: true, ChildEntityNames: ['Sales Contacts'] },
        });

        await provider.FindISAChildEntity(parentInfo, 'pk-1');
        expect(execSpy.mock.calls[0][0]).not.toContain('IncludeDeleted');
        expect(execSpy.mock.calls[0][1]).toEqual({ EntityName: 'People', RecordID: 'pk-1' });

        const one = await provider.FindISAChildEntity(parentInfo, 'pk-1', undefined, { includeDeleted: true });
        expect(one).toEqual({ ChildEntityName: 'Sales Contacts' });
        expect(execSpy.mock.calls[1][0]).toContain('IncludeDeleted: $IncludeDeleted');
        expect(execSpy.mock.calls[1][1]).toEqual({ EntityName: 'People', RecordID: 'pk-1', IncludeDeleted: true });

        await provider.FindISAChildEntities(parentInfo, 'pk-1');
        expect(execSpy.mock.calls[2][0]).not.toContain('IncludeDeleted');

        const many = await provider.FindISAChildEntities(parentInfo, 'pk-1', undefined, { includeDeleted: true });
        expect(many).toEqual([{ ChildEntityName: 'Sales Contacts' }]);
        expect(execSpy.mock.calls[3][0]).toContain('IncludeDeleted: $IncludeDeleted');
        expect(execSpy.mock.calls[3][1]).toEqual({ EntityName: 'People', RecordID: 'pk-1', IncludeDeleted: true });
    });
});
