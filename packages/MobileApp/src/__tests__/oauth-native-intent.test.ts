import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-constants', () => ({
    default: {
        expoConfig: {
            scheme: 'memberjunction',
            extra: {
                mjBrand: {
                    slug: 'mj-test',
                    displayName: 'MJ Test',
                },
            },
        },
    },
}));

vi.mock('@/host/registry', () => ({
    LoadHostedMobileResources: () => undefined,
}));

import { IsOAuthCallbackPath, redirectSystemPath } from '../../app/+native-intent';

describe('Android OAuth redirect handling (+native-intent)', () => {
    it('recognizes OAuth callback URLs across default, custom brand, and bare /auth paths', () => {
        expect(IsOAuthCallbackPath('memberjunction://auth?code=abc123&state=xyz')).toBe(true);
        expect(IsOAuthCallbackPath('morecheese://auth?code=abc123&state=xyz')).toBe(true);
        expect(IsOAuthCallbackPath('mjmobile://auth?code=abc123')).toBe(true);
        expect(IsOAuthCallbackPath('memberjunction:///auth?code=abc123')).toBe(true);
        expect(IsOAuthCallbackPath('memberjunction://auth')).toBe(true);
        expect(IsOAuthCallbackPath('/auth?code=abc123')).toBe(true);
        expect(IsOAuthCallbackPath('auth')).toBe(true);
    });

    it('does not misclassify non-OAuth routes that merely start with "auth"', () => {
        expect(IsOAuthCallbackPath('/authorize')).toBe(false);
        expect(IsOAuthCallbackPath('memberjunction://auth-settings')).toBe(false);
        expect(IsOAuthCallbackPath('/conversations')).toBe(false);
        expect(IsOAuthCallbackPath('memberjunction://inbox/thread-1')).toBe(false);
    });

    it('rewrites warm Android OAuth Intents to /login and cold-start OAuth Intents to / before Expo Router hits +not-found', () => {
        expect(
            redirectSystemPath({
                path: 'memberjunction://auth?code=abc123&state=xyz',
                initial: false,
            }),
        ).toBe('/login');

        expect(
            redirectSystemPath({
                path: 'morecheese://auth?code=abc123&state=xyz',
                initial: false,
            }),
        ).toBe('/login');

        expect(
            redirectSystemPath({
                path: 'memberjunction://auth?code=abc123&state=xyz',
                initial: true,
            }),
        ).toBe('/');

        expect(
            redirectSystemPath({
                path: '/conversations',
                initial: false,
            }),
        ).toBe('/conversations');
    });
});
