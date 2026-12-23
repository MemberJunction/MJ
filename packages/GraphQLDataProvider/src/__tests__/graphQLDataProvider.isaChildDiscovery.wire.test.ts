/**
 * Wire-level unit tests for GraphQLDataProvider IS-A child discovery (`FindISAChildEntity` and
 * `FindISAChildEntities`), verifying that both queries request `ChildAccessDenied` and propagate
 * access-denied signals back to `BaseEntity`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

import { EntityInfo } from '@memberjunction/core';
import { GraphQLWire } from './support/graphQLWire';
import {
    BuildTestConfig,
    BuildTestUser,
    ResetGraphQLProviderSingleton,
    WireTestGraphQLProvider,
} from './support/wireTestHarness';

const PARENT_ID = 'E1000000-0000-4000-8000-000000000001';
const RECORD_ID = '11111111-1111-4111-8111-111111111111';

function makeParentEntityInfo(allowMultipleSubtypes: boolean): EntityInfo {
    const info = new EntityInfo({
        ID: PARENT_ID,
        Name: allowMultipleSubtypes ? 'Persons' : 'Products',
        BaseTable: allowMultipleSubtypes ? 'Person' : 'Product',
        BaseView: allowMultipleSubtypes ? 'vwPersons' : 'vwProducts',
        SchemaName: 'dbo',
        Status: 'Active',
        ParentID: null,
        AllowMultipleSubtypes: allowMultipleSubtypes,
        EntityFields: [
            {
                ID: 'pk-1',
                EntityID: PARENT_ID,
                Name: 'ID',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                AllowsNull: false,
                Sequence: 1,
                Status: 'Active',
            },
        ],
    });
    Object.defineProperty(info, 'IsParentType', { value: true, configurable: true });
    return info;
}

describe('GraphQLDataProvider IS-A child discovery wire contract', () => {
    let provider: WireTestGraphQLProvider;

    beforeEach(() => {
        GraphQLWire.Reset();
        ResetGraphQLProviderSingleton();
        provider = new WireTestGraphQLProvider();
        provider.InitForWire(BuildTestConfig(), 'test-session-isa-discovery');
        BuildTestUser(provider);
    });

    afterEach(() => {
        GraphQLWire.Reset();
        ResetGraphQLProviderSingleton();
    });

    it('FindISAChildEntity requests ChildAccessDenied and returns access-denied sentinel when set', async () => {
        const parent = makeParentEntityInfo(false);
        GraphQLWire.EnqueueResponse({
            FindISAChildEntity: {
                Success: false,
                ChildEntityName: null,
                ChildAccessDenied: true,
                ErrorMessage: 'Access denied',
            },
        });

        const result = await provider.FindISAChildEntity(parent, RECORD_ID);

        expect(result).toEqual({ ChildEntityName: '', ChildAccessDenied: true });
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(GraphQLWire.LastRequest.document).toContain('ChildAccessDenied');
        expect(GraphQLWire.LastRequest.variables).toEqual({
            EntityName: 'Products',
            RecordID: RECORD_ID,
        });
    });

    it('FindISAChildEntities requests ChildAccessDenied and preserves visible names alongside access-denied sentinel', async () => {
        const parent = makeParentEntityInfo(true);
        GraphQLWire.EnqueueResponse({
            FindISAChildEntities: {
                Success: true,
                ChildEntityNames: ['Members'],
                ChildAccessDenied: true,
                ErrorMessage: null,
            },
        });

        const partial = await provider.FindISAChildEntities(parent, RECORD_ID);

        expect(partial).toEqual([
            { ChildEntityName: 'Members' },
            { ChildEntityName: '', ChildAccessDenied: true },
        ]);
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(GraphQLWire.LastRequest.document).toContain('ChildAccessDenied');
        expect(GraphQLWire.LastRequest.variables).toEqual({
            EntityName: 'Persons',
            RecordID: RECORD_ID,
        });

        GraphQLWire.Reset();
        GraphQLWire.EnqueueResponse({
            FindISAChildEntities: {
                Success: false,
                ChildEntityNames: [],
                ChildAccessDenied: true,
                ErrorMessage: 'All children denied',
            },
        });

        const fullDenied = await provider.FindISAChildEntities(parent, RECORD_ID);
        expect(fullDenied).toEqual([{ ChildEntityName: '', ChildAccessDenied: true }]);
        expect(GraphQLWire.LastRequest.document).toContain('ChildAccessDenied');
    });
});
