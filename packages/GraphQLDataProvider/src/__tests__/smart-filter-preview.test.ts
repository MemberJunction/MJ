import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

import { GraphQLWire } from './support/graphQLWire';
import {
    CreateWireTestProvider,
    ResetGraphQLProviderSingleton,
    WireTestGraphQLProvider,
} from './support/wireTestHarness';

describe('GraphQLDataProvider PreviewSmartFilter wire behavior', () => {
    let provider: WireTestGraphQLProvider;

    beforeEach(() => {
        GraphQLWire.Reset();
        provider = CreateWireTestProvider();
    });

    afterEach(() => {
        expect(GraphQLWire.PendingResponderCount).toBe(0);
        ResetGraphQLProviderSingleton();
    });

    it('sends PreviewSmartFilter query with entityName, prompt, alternateBaseView, and current view state and returns parsed payload', async () => {
        GraphQLWire.EnqueueResponse({
            PreviewSmartFilter: {
                Success: true,
                WhereClause: "Status = 'Active'",
                HasWhereClauseChange: true,
                SmartFilterPrompt: 'Active employees',
                ClearFilter: false,
                UserExplanation: 'Filters to active records and adds Description.',
                AddColumns: ['Description'],
                RemoveColumns: ['ID'],
                OrderBy: '__mj_UpdatedAt DESC',
                ViewTypeName: 'Chart',
                GroupByField: 'Status',
                ViewTypeConfigJson: '{"chartType":"combo","categoryField":"Status","valueField":"Amount","op":"sum"}',
                ErrorMessage: null,
            },
        });

        const result = await provider.PreviewSmartFilter({
            EntityName: '  Employees  ',
            Prompt: '  active employees  ',
            AlternateBaseView: '  Active Directory Scope  ',
            CurrentColumns: ['ID', 'Name'],
            CurrentOrderBy: 'Name ASC',
            CurrentViewType: 'Grid',
            CurrentWhereClause: 'IsActive = 1',
            CurrentSmartFilterPrompt: 'Currently active',
        });

        expect(result).toEqual({
            Success: true,
            WhereClause: "Status = 'Active'",
            HasWhereClauseChange: true,
            SmartFilterPrompt: 'Active employees',
            UserExplanation: 'Filters to active records and adds Description.',
            AddColumns: ['Description'],
            RemoveColumns: ['ID'],
            OrderBy: '__mj_UpdatedAt DESC',
            ViewTypeName: 'Chart',
            GroupByField: 'Status',
            ViewTypeConfigJson: '{"chartType":"combo","categoryField":"Status","valueField":"Amount","op":"sum"}',
        });

        const req = GraphQLWire.LastRequest;
        expect(req.document).toContain('PreviewSmartFilter');
        expect(req.document).toContain('ViewTypeConfigJson');
        expect(req.document).toContain('WhereClause');
        expect(req.document).toContain('HasWhereClauseChange');
        expect(req.document).toContain('SmartFilterPrompt');
        expect(req.document).toContain('AddColumns');
        expect(req.document).toContain('RemoveColumns');
        expect(req.document).toContain('ClearFilter');
        expect(req.document).toContain('UserExplanation');
        expect(req.variables).toEqual({
            entityName: 'Employees',
            prompt: 'active employees',
            alternateBaseView: 'Active Directory Scope',
            currentColumns: ['ID', 'Name'],
            currentOrderBy: 'Name ASC',
            currentViewType: 'Grid',
            currentWhereClause: 'IsActive = 1',
            currentSmartFilterPrompt: 'Currently active',
        });
    });

    it('sends null optional parameters when omitted and preserves empty response errors', async () => {
        GraphQLWire.EnqueueResponse({});

        const result = await provider.PreviewSmartFilter({
            EntityName: 'Employees',
            Prompt: 'hired this year',
        });

        expect(result.Success).toBe(false);
        expect(result.WhereClause).toBe('');
        expect(result.ErrorMessage).toContain('empty response');
        expect(GraphQLWire.LastRequest.variables).toEqual({
            entityName: 'Employees',
            prompt: 'hired this year',
            alternateBaseView: null,
            currentColumns: null,
            currentOrderBy: null,
            currentViewType: null,
            currentWhereClause: null,
            currentSmartFilterPrompt: null,
        });
    });

    it('validates missing EntityName or Prompt client-side without issuing network calls', async () => {
        const missingEntity = await provider.PreviewSmartFilter({ EntityName: '   ', Prompt: 'test' });
        expect(missingEntity.Success).toBe(false);
        expect(missingEntity.ErrorMessage).toContain('EntityName');

        const missingPrompt = await provider.PreviewSmartFilter({ EntityName: 'Employees', Prompt: '' });
        expect(missingPrompt.Success).toBe(false);
        expect(missingPrompt.ErrorMessage).toContain('Prompt');
    });

    it('catches GraphQL transport or authorization errors and returns structured failure', async () => {
        vi.spyOn(provider, 'ExecuteGQL').mockRejectedValueOnce(new Error('User does not have read permissions'));

        const result = await provider.PreviewSmartFilter({
            EntityName: 'Payroll Runs',
            Prompt: 'net pay > 1000',
        });

        expect(result).toEqual({
            Success: false,
            WhereClause: '',
            UserExplanation: '',
            ErrorMessage: 'User does not have read permissions',
        });
    });
});
