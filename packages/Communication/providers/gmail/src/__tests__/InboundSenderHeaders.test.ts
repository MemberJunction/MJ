import { expect, it, vi } from 'vitest';
import { GmailProvider } from '../GmailProvider';

const get = vi.hoisted(() => vi.fn());
vi.mock('googleapis', () => ({
    default: { google: {
        auth: { OAuth2: class { setCredentials(): void {} } },
        gmail: () => ({ users: { messages: { get } } }),
        calendar: () => ({})
    } }
}));

it('keeps original authentication evidence on requested single-message reads', async () => {
    const provider = new GmailProvider();
    const credentials = { clientId: 'client-1', clientSecret: 'secret-1', redirectUri: 'http://localhost', refreshToken: 'refresh-1' };
    const header = { name: 'Authentication-Results', value: 'mx; dmarc=pass header.from=example.org' };
    get.mockResolvedValue({ data: { id: 'message', payload: { headers: [header] } } });
    for (const IncludeHeaders of [false, true]) {
        const result = await provider.GetSingleMessage({ MessageID: 'message', IncludeHeaders }, credentials);
        expect(result.Success).toBe(true);
        expect(result.Message?.Headers?.['authentication-results']).toBe(IncludeHeaders ? header.value : undefined);
    }
});
