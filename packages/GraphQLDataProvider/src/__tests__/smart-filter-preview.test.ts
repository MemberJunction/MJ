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

    it('sends PreviewSmartFilter query with entityName, prompt, and trimmed alternateBaseView and returns parsed payload', async () => {
        GraphQLWire.EnqueueResponse({
            PreviewSmartFilter: {
                Success: true,
                WhereClause: "Status = 'Active'",
                UserExplanation: 'Filters to active records.',
                ErrorMessage: null,
            },
        });

        const result = await provider.PreviewSmartFilter({
            EntityName: '  Employees  ',
            Prompt: '  active employees  ',
            AlternateBaseView: '  Active Directory Scope  ',
        });

        expect(result).toEqual({
            Success: true,
            WhereClause: "Status = 'Active'",
            UserExplanation: 'Filters to active records.',
        });

        const req = GraphQLWire.LastRequest;
        expect(req.document).toContain('PreviewSmartFilter');
        expect(req.document).toContain('WhereClause');
        expect(req.document).toContain('UserExplanation');
        expect(req.variables).toEqual({
            entityName: 'Employees',
            prompt: 'active employees',
            alternateBaseView: 'Active Directory Scope',
        });
    });

    it('sends null alternateBaseView when omitted and preserves empty response errors', async () => {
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
