import { expect, it, vi } from 'vitest';
import { MSGraphProvider } from '../MSGraphProvider';

const get = vi.hoisted(() => vi.fn());
vi.mock('@microsoft/microsoft-graph-client', () => ({
    Client: { initWithMiddleware: () => ({ api: () => ({ get }) }) }
}));
vi.mock('@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials', () => ({
    TokenCredentialAuthenticationProvider: class {}
}));
vi.mock('@azure/identity', () => ({
    ClientSecretCredential: class {}
}));

it('fetches authentication results only on request and rejects ambiguous evidence', async () => {
    const provider = new MSGraphProvider();
    const credentials = { tenantId: 't', clientId: 'c', clientSecret: 's', accountEmail: 'owner@example.org' };
    const params = { MessageID: 'message', ContextData: { Email: 'owner@example.org' } };
    get.mockResolvedValueOnce({ id: 'message' });
    const plain = await provider.GetSingleMessage(params, credentials);
    expect(plain.Success).toBe(true);
    expect(plain.Message?.Headers).toBeUndefined();
    const header = { name: 'Authentication-Results', value: 'mx; dmarc=pass header.from=example.org' };
    for (const headers of [[header], [header, { name: 'authentication-results', value: 'mx; dmarc=fail' }]]) {
        get.mockResolvedValueOnce({ id: 'message' }).mockResolvedValueOnce({ internetMessageHeaders: headers });
        const result = await provider.GetSingleMessage({ ...params, IncludeHeaders: true }, credentials);
        expect(result.Message?.Headers?.['authentication-results']).toBe(headers.length === 1 ? header.value : '');
    }
});
