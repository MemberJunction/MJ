import { describe, it, expect, beforeEach, vi } from 'vitest';

const capturedAuthRequests = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('expo-constants', () => ({
    default: { expoConfig: { scheme: 'memberjunction' } },
}));
vi.mock('expo-auth-session', () => ({
    AuthRequest: class MockAuthRequest {
        public constructor(config: Record<string, unknown>) {
            capturedAuthRequests.push(config);
        }
    },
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

import { ClearUserScopedPreferences, PrefsStorage } from '@/data/preferences';
import {
    ClearFreshLoginRequired,
    FRESH_LOGIN_KEY,
    FreshLoginStorage,
    IsFreshLoginRequired,
    MarkFreshLoginRequired,
} from '@/auth/fresh-login';
import { BuildAuth0AuthRequest } from '@/auth/auth0';

beforeEach(() => {
    PrefsStorage.clearAll();
    FreshLoginStorage.clearAll();
    capturedAuthRequests.length = 0;
});

describe('fresh-login flag', () => {
    it('is off by default so ordinary launches keep silent SSO', () => {
        expect(IsFreshLoginRequired()).toBe(false);
    });

    it('raises and lowers cleanly', () => {
        MarkFreshLoginRequired();
        expect(IsFreshLoginRequired()).toBe(true);
        expect(FreshLoginStorage.getBoolean(FRESH_LOGIN_KEY)).toBe(true);
        ClearFreshLoginRequired();
        expect(IsFreshLoginRequired()).toBe(false);
    });

    it('survives the per-user preference wipe that runs during sign-out', () => {
        MarkFreshLoginRequired();
        ClearUserScopedPreferences();
        expect(IsFreshLoginRequired()).toBe(true);
    });

    it('causes BuildAuth0AuthRequest to send prompt=login when raised and omit it when clear', () => {
        const tenant = { Domain: 'acme.us.auth0.com', ClientId: 'client-1' };

        BuildAuth0AuthRequest(tenant);
        expect(capturedAuthRequests[0]?.extraParams).toBeUndefined();

        MarkFreshLoginRequired();
        BuildAuth0AuthRequest(tenant);
        expect(capturedAuthRequests[1]?.extraParams).toEqual({ prompt: 'login' });
    });
});
