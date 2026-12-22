import { beforeEach, describe, expect, it, vi } from 'vitest';

function deferred<T = void>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
} {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const mocks = vi.hoisted(() => ({
    store: new Map<string, string>(),
    refreshAsync: vi.fn(),
    exchangeCodeAsync: vi.fn(),
    onSetItem: null as ((key: string, value: string) => Promise<void> | void) | null,
}));

vi.mock('expo-secure-store', () => ({
    getItemAsync: vi.fn(async (key: string) => mocks.store.get(key) ?? null),
    setItemAsync: vi.fn(async (key: string, value: string) => {
        if (mocks.onSetItem) {
            await mocks.onSetItem(key, value);
        }
        mocks.store.set(key, value);
    }),
    deleteItemAsync: vi.fn(async (key: string) => {
        mocks.store.delete(key);
    }),
}));

vi.mock('expo-auth-session', () => ({
    AuthRequest: class {},
    ResponseType: { Code: 'code' },
    makeRedirectUri: vi.fn(() => 'memberjunction://auth'),
    refreshAsync: (...args: unknown[]) => mocks.refreshAsync(...args),
    exchangeCodeAsync: (...args: unknown[]) => mocks.exchangeCodeAsync(...args),
}));

vi.mock('expo-constants', () => ({
    default: { expoConfig: { scheme: 'memberjunction' } },
}));

vi.mock('@/config/env', () => ({
    AssertAuth0Configured: vi.fn(),
    AssertMsalConfigured: vi.fn(),
    Env: {
        auth0Domain: 'example.auth0.com',
        auth0ClientId: 'client-a',
        auth0Scopes: ['openid', 'profile', 'email', 'offline_access'],
        msalTenantId: 'tenant-a',
        msalClientId: 'client-b',
        msalAuthority: 'https://login.microsoftonline.com/tenant-a',
        msalScopes: ['openid', 'profile', 'offline_access'],
    },
}));

import {
    ClearAuth0Tokens,
    ExchangeAuth0Code,
    LoadAuth0Tokens,
    PersistAuth0Tokens,
    RefreshAuth0Tokens,
} from '@/auth/auth0';
import {
    ClearStoredTokens,
    ExchangeCodeForTokens,
    LoadStoredTokens,
    PersistTokens,
    RefreshTokens,
} from '@/auth/msal';

beforeEach(async () => {
    mocks.store.clear();
    mocks.refreshAsync.mockReset();
    mocks.exchangeCodeAsync.mockReset();
    mocks.onSetItem = null;
    await ClearAuth0Tokens();
    await ClearStoredTokens();
});

describe('Auth0 token refresh and clear ordering', () => {
    it('does not persist refreshed Auth0 tokens if ClearAuth0Tokens() ran while refresh was in flight', async () => {
        await PersistAuth0Tokens({
            idToken: 'old-id-token',
            accessToken: 'old-access-token',
            refreshToken: 'refresh-token-1',
            expiresAt: Date.now() - 10_000,
        });

        const networkCall = deferred<{ idToken: string; accessToken: string; refreshToken: string }>();
        mocks.refreshAsync.mockReturnValueOnce(networkCall.promise);

        const refreshPromise = RefreshAuth0Tokens();
        // Let LoadAuth0Tokens resolve and reach refreshAsync.
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.refreshAsync).toHaveBeenCalledTimes(1);

        // User signs out while refreshAsync is in flight.
        await ClearAuth0Tokens();
        expect(await LoadAuth0Tokens()).toBeNull();

        // In-flight refresh resolves with fresh tokens.
        networkCall.resolve({
            idToken: 'fresh-id-token',
            accessToken: 'fresh-access-token',
            refreshToken: 'refresh-token-2',
        });

        await expect(refreshPromise).rejects.toThrow(/cancelled|cleared/i);
        expect(await LoadAuth0Tokens()).toBeNull();
    });

    it('removes tokens if ClearAuth0Tokens() runs while PersistAuth0Tokens() is in flight', async () => {
        await PersistAuth0Tokens({
            idToken: 'old-id-token',
            accessToken: 'old-access-token',
            refreshToken: 'refresh-token-1',
            expiresAt: Date.now() - 10_000,
        });

        mocks.refreshAsync.mockResolvedValueOnce({
            idToken: 'fresh-id-token',
            accessToken: 'fresh-access-token',
            refreshToken: 'refresh-token-2',
        });

        const persistStarted = deferred();
        const releasePersist = deferred();
        mocks.onSetItem = async () => {
            persistStarted.resolve();
            await releasePersist.promise;
        };

        const refreshPromise = RefreshAuth0Tokens();
        await persistStarted.promise;

        await ClearAuth0Tokens();
        releasePersist.resolve();

        await expect(refreshPromise).rejects.toThrow(/cancelled|cleared/i);
        expect(await LoadAuth0Tokens()).toBeNull();
    });

    it('shares a single in-flight Auth0 refresh within a session and starts fresh after clear', async () => {
        await PersistAuth0Tokens({
            idToken: 'old-id-token',
            accessToken: 'old-access-token',
            refreshToken: 'refresh-token-1',
            expiresAt: Date.now() - 10_000,
        });

        const firstCall = deferred<{ idToken: string; accessToken: string; refreshToken: string }>();
        const secondCall = deferred<{ idToken: string; accessToken: string; refreshToken: string }>();
        mocks.refreshAsync
            .mockReturnValueOnce(firstCall.promise)
            .mockReturnValueOnce(secondCall.promise);

        const r1 = RefreshAuth0Tokens();
        const r2 = RefreshAuth0Tokens();
        await Promise.resolve();
        await Promise.resolve();

        expect(mocks.refreshAsync).toHaveBeenCalledTimes(1);

        // Clear and sign in with a new token bundle before the first refresh finishes.
        await ClearAuth0Tokens();
        await PersistAuth0Tokens({
            idToken: 'session-b-old-id',
            accessToken: 'session-b-old-access',
            refreshToken: 'session-b-refresh',
            expiresAt: Date.now() - 10_000,
        });

        const r3 = RefreshAuth0Tokens();
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.refreshAsync).toHaveBeenCalledTimes(2);

        firstCall.resolve({
            idToken: 'session-a-fresh',
            accessToken: 'session-a-access',
            refreshToken: 'session-a-refresh-2',
        });
        secondCall.resolve({
            idToken: 'session-b-fresh',
            accessToken: 'session-b-access',
            refreshToken: 'session-b-refresh-2',
        });

        await expect(r1).rejects.toThrow(/cancelled|cleared/i);
        await expect(r2).rejects.toThrow(/cancelled|cleared/i);
        const sessionBTokens = await r3;
        expect(sessionBTokens.idToken).toBe('session-b-fresh');
        expect((await LoadAuth0Tokens())?.idToken).toBe('session-b-fresh');
    });
});

describe('MSAL token refresh and clear ordering', () => {
    it('does not persist refreshed MSAL tokens if ClearStoredTokens() ran while refresh was in flight', async () => {
        await PersistTokens({
            idToken: 'old-msal-id',
            accessToken: 'old-msal-access',
            refreshToken: 'msal-refresh-1',
            expiresAt: Date.now() - 10_000,
        });

        const networkCall = deferred<{ idToken: string; accessToken: string; refreshToken: string }>();
        mocks.refreshAsync.mockReturnValueOnce(networkCall.promise);

        const refreshPromise = RefreshTokens();
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.refreshAsync).toHaveBeenCalledTimes(1);

        // User signs out while refreshAsync is in flight.
        await ClearStoredTokens();
        expect(await LoadStoredTokens()).toBeNull();

        networkCall.resolve({
            idToken: 'fresh-msal-id',
            accessToken: 'fresh-msal-access',
            refreshToken: 'msal-refresh-2',
        });

        await expect(refreshPromise).rejects.toThrow(/cancelled|cleared/i);
        expect(await LoadStoredTokens()).toBeNull();
    });

    it('shares a single in-flight MSAL refresh within a session and starts fresh after clear', async () => {
        await PersistTokens({
            idToken: 'old-msal-id',
            accessToken: 'old-msal-access',
            refreshToken: 'msal-refresh-1',
            expiresAt: Date.now() - 10_000,
        });

        const firstCall = deferred<{ idToken: string; accessToken: string; refreshToken: string }>();
        const secondCall = deferred<{ idToken: string; accessToken: string; refreshToken: string }>();
        mocks.refreshAsync
            .mockReturnValueOnce(firstCall.promise)
            .mockReturnValueOnce(secondCall.promise);

        const r1 = RefreshTokens();
        const r2 = RefreshTokens();
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.refreshAsync).toHaveBeenCalledTimes(1);

        await ClearStoredTokens();
        await PersistTokens({
            idToken: 'session-b-msal-old',
            accessToken: 'session-b-msal-access',
            refreshToken: 'session-b-msal-refresh',
            expiresAt: Date.now() - 10_000,
        });

        const r3 = RefreshTokens();
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.refreshAsync).toHaveBeenCalledTimes(2);

        firstCall.resolve({
            idToken: 'session-a-msal-fresh',
            accessToken: 'session-a-access',
            refreshToken: 'session-a-refresh-2',
        });
        secondCall.resolve({
            idToken: 'session-b-msal-fresh',
            accessToken: 'session-b-access',
            refreshToken: 'session-b-refresh-2',
        });

        await expect(r1).rejects.toThrow(/cancelled|cleared/i);
        await expect(r2).rejects.toThrow(/cancelled|cleared/i);
        const sessionBTokens = await r3;
        expect(sessionBTokens.idToken).toBe('session-b-msal-fresh');
        expect((await LoadStoredTokens())?.idToken).toBe('session-b-msal-fresh');
    });
});

describe('second user signs in during a refresh', () => {
    it('Auth0: a refresh started for user A does not overwrite the tokens user B stored meanwhile', async () => {
        await PersistAuth0Tokens({ idToken: 'a-old', accessToken: 'a', refreshToken: 'a-refresh', expiresAt: 1 });
        const net = deferred<{ idToken: string; accessToken: string; refreshToken: string }>();
        mocks.refreshAsync.mockReturnValueOnce(net.promise);
        const refreshA = RefreshAuth0Tokens().catch(() => undefined);
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(mocks.refreshAsync).toHaveBeenCalledTimes(1);
        mocks.exchangeCodeAsync.mockResolvedValueOnce({ idToken: 'b-id', accessToken: 'b', refreshToken: 'b-refresh' });
        await ExchangeAuth0Code('code-b', 'verifier-b');
        mocks.refreshAsync.mockResolvedValueOnce({ idToken: 'b-id-2', accessToken: 'b2', refreshToken: 'b-refresh-2' });
        expect((await RefreshAuth0Tokens()).idToken).toBe('b-id-2');
        net.resolve({ idToken: 'a-new', accessToken: 'a2', refreshToken: 'a-refresh-2' });
        await refreshA;
        expect((await LoadAuth0Tokens())?.idToken).toBe('b-id-2');
    });

    it('MSAL: a refresh started for user A does not overwrite the tokens user B stored meanwhile', async () => {
        await PersistTokens({ idToken: 'a-old', accessToken: 'a', refreshToken: 'a-refresh', expiresAt: 1 });
        const net = deferred<{ idToken: string; accessToken: string; refreshToken: string }>();
        mocks.refreshAsync.mockReturnValueOnce(net.promise);
        const refreshA = RefreshTokens().catch(() => undefined);
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(mocks.refreshAsync).toHaveBeenCalledTimes(1);
        mocks.exchangeCodeAsync.mockResolvedValueOnce({ idToken: 'b-id', accessToken: 'b', refreshToken: 'b-refresh' });
        await ExchangeCodeForTokens('code-b', 'verifier-b');
        mocks.refreshAsync.mockResolvedValueOnce({ idToken: 'b-id-2', accessToken: 'b2', refreshToken: 'b-refresh-2' });
        expect((await RefreshTokens()).idToken).toBe('b-id-2');
        net.resolve({ idToken: 'a-new', accessToken: 'a2', refreshToken: 'a-refresh-2' });
        await refreshA;
        expect((await LoadStoredTokens())?.idToken).toBe('b-id-2');
    });
});
