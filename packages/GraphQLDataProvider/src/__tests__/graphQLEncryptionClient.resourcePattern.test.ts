import { describe, expect, it, vi } from 'vitest';
import { GraphQLEncryptionClient } from '../graphQLEncryptionClient.js';
import type { GraphQLDataProvider } from '../graphQLDataProvider.js';

describe('GraphQLEncryptionClient.CreateAPIKey ResourcePattern', () => {
    it('forwards trimmed ResourcePattern in CreateAPIKey mutation variables', async () => {
        const executeGQL = vi.fn().mockResolvedValue({
            CreateAPIKey: { Success: true, RawKey: 'mj_sk_test', APIKeyID: 'k-1' }
        });
        const provider = { ExecuteGQL: executeGQL } as unknown as GraphQLDataProvider;
        const client = new GraphQLEncryptionClient(provider);

        const res = await client.CreateAPIKey({
            Label: 'Scoped Key',
            ScopeIDs: ['scope-1'],
            ResourcePattern: ' Contacts ',
        });

        expect(res.Success).toBe(true);
        expect(executeGQL).toHaveBeenCalledOnce();
        const [, vars] = executeGQL.mock.calls[0];
        expect(vars).toEqual({
            input: {
                Label: 'Scoped Key',
                Description: undefined,
                ExpiresAt: undefined,
                ScopeIDs: ['scope-1'],
                ResourcePattern: 'Contacts',
            },
        });
    });
});
