import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for Auth0 browser-session teardown (`src/auth/auth0-session.ts`).
 * `expo-web-browser`, `expo-auth-session`, `expo-constants`, and `expo-secure-store` are
 * native modules, so they are mocked; the mutable `wb` state drives what the auth session
 * sheet reports back.
 */
const wb = vi.hoisted(() => ({
    resultType: 'success' as 'success' | 'cancel' | 'dismiss',
    throws: false,
    lastCall: null as { url: string; returnUrl: string } | null,
}));

vi.mock('expo-web-browser', () => ({
    openAuthSessionAsync: (url: string, returnUrl: string) => {
        wb.lastCall = { url, returnUrl };
        return wb.throws
            ? Promise.reject(new Error('no browser'))
            : Promise.resolve({ type: wb.resultType });
    },
    maybeCompleteAuthSession: vi.fn(),
}));
vi.mock('expo-constants', () => ({
    default: {
        expoConfig: {
            scheme: 'memberjunction',
        },
    },
}));
vi.mock('expo-auth-session', () => ({
    AuthRequest: vi.fn(),
    ResponseType: { Code: 'code' },
    makeRedirectUri: ({ scheme, path }: { scheme: string; path: string }) => `${scheme}://${path}`,
    exchangeCodeAsync: vi.fn(),
    refreshAsync: vi.fn(),
}));
vi.mock('expo-secure-store', () => ({
    getItemAsync: vi.fn(),
    setItemAsync: vi.fn(),
    deleteItemAsync: vi.fn(),
}));

import { BuildAuth0LogoutUrl, EndAuth0Session } from '@/auth/auth0-session';

const TEST_TENANT = {
    Domain: 'acme-tenant.us.auth0.com',
    ClientId: 'client-abc-123',
} as const;

beforeEach(() => {
    wb.resultType = 'success';
    wb.throws = false;
    wb.lastCall = null;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('BuildAuth0LogoutUrl', () => {
    it('targets the supplied tenant /v2/logout endpoint with client_id and returnTo', () => {
        const url = new URL(BuildAuth0LogoutUrl('memberjunction://auth', TEST_TENANT));
        expect(url.origin).toBe(`https://${TEST_TENANT.Domain}`);
        expect(url.pathname).toBe('/v2/logout');
        expect(url.searchParams.get('client_id')).toBe(TEST_TENANT.ClientId);
        expect(url.searchParams.get('returnTo')).toBe('memberjunction://auth');
    });

    it('throws when no clientId is available', () => {
        expect(() => BuildAuth0LogoutUrl('memberjunction://auth', { Domain: TEST_TENANT.Domain, ClientId: '' })).toThrow(
            /clientId/i,
        );
    });
});

describe('EndAuth0Session', () => {
    it('opens the logout URL in an auth session that returns to the app redirect URI', async () => {
        await EndAuth0Session(TEST_TENANT);
        expect(wb.lastCall?.returnUrl).toBe('memberjunction://auth');
        expect(wb.lastCall?.url).toContain(`https://${TEST_TENANT.Domain}/v2/logout?`);
        expect(wb.lastCall?.url).toContain('returnTo=memberjunction%3A%2F%2Fauth');
    });

    it('resolves true when Auth0 redirected back to the app', async () => {
        await expect(EndAuth0Session(TEST_TENANT)).resolves.toBe(true);
    });

    it('resolves false when the user dismissed the sheet', async () => {
        wb.resultType = 'cancel';
        await expect(EndAuth0Session(TEST_TENANT)).resolves.toBe(false);
    });

    it('resolves false instead of throwing when the browser cannot be opened', async () => {
        wb.throws = true;
        await expect(EndAuth0Session(TEST_TENANT)).resolves.toBe(false);
    });
});
