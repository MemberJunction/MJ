import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    BuildAuthProvidersUrl,
    DEFAULT_LOGIN_TAGLINE,
    FetchAuthProviderCatalog,
    ResolveLegalLinkUrl,
    ResolveLoginAuthOptions,
    ResolveLoginTagline,
    ShouldShowDeveloperOptions,
    ValidateServerSwitchUrl,
} from '@/auth/auth-provider-catalog';
import { FormatAppLockPrompt, FormatAppLockTitle } from '@/auth/app-lock-copy';
import {
    ResolveActiveWorkspaceUrl,
    ResolveProfileDisplayName,
    ResolveProfileInitials,
} from '@/config/profile-identity';

describe('Login D2 Dual-Tier Auth, Dynamic /auth/providers, Legal Links & __DEV__ Gate', () => {
    it('gates Developer options strictly behind __DEV__ (never shown in Release builds)', () => {
        expect(ShouldShowDeveloperOptions(false)).toBe(false);
        expect(ShouldShowDeveloperOptions(true)).toBe(true);

        const loginSrc = readFileSync(resolve(__dirname, '../../app/login.tsx'), 'utf8');
        expect(loginSrc).toContain('ShouldShowDeveloperOptions()');
        expect(loginSrc).toContain('{showDeveloperOptions ? (');
        expect(loginSrc).toContain('<DevTokenSheet open={devSheet}');
    });

    it('validates Terms & Privacy Policy links strictly as https:// and makes them tappable via Linking.openURL', () => {
        expect(ResolveLegalLinkUrl('https://acme.org/terms')).toBe('https://acme.org/terms');
        expect(ResolveLegalLinkUrl('https://acme.org/privacy')).toBe('https://acme.org/privacy');
        expect(ResolveLegalLinkUrl('http://acme.org/terms')).toBeNull();
        expect(ResolveLegalLinkUrl('javascript:alert(1)')).toBeNull();
        expect(ResolveLegalLinkUrl('data:text/html,hi')).toBeNull();
        expect(ResolveLegalLinkUrl('')).toBeNull();

        const loginSrc = readFileSync(resolve(__dirname, '../../app/login.tsx'), 'utf8');
        expect(loginSrc).toContain('Linking.openURL(termsUrl)');
        expect(loginSrc).toContain('Linking.openURL(privacyUrl)');
        expect(loginSrc).toContain('testID="login-terms-link"');
        expect(loginSrc).toContain('testID="login-privacy-link"');
    });

    it('discovers public auth providers from GET /auth/providers and appends Apple Sign In only when enabled', async () => {
        expect(BuildAuthProvidersUrl('https://api.acme.org/graphql/')).toBe(
            'https://api.acme.org/auth/providers',
        );

        const fetchMock = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    providers: [
                        {
                            name: 'entra',
                            driverClass: 'MSALAuthProvider',
                            displayName: 'Microsoft Entra ID',
                            sequence: 20,
                            isDefault: false,
                            clientId: 'msal-client-1',
                        },
                        {
                            name: 'auth0-prod',
                            driverClass: 'Auth0AuthProvider',
                            displayName: 'Acme SSO',
                            sequence: 10,
                            isDefault: true,
                            domain: 'acme.us.auth0.com',
                            clientId: 'auth0-client-1',
                        },
                    ],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );

        const providers = await FetchAuthProviderCatalog('https://api.acme.org/graphql', {
            FetchImpl: fetchMock as typeof fetch,
        });
        expect(providers.map((p) => p.displayName)).toEqual(['Acme SSO', 'Microsoft Entra ID']);

        const withApple = ResolveLoginAuthOptions({
            DiscoveredProviders: providers,
            Auth0Configured: false,
            Auth0Ready: false,
            MsalConfigured: false,
            MsalReady: false,
            AppleSignInEnabled: true,
        });
        expect(withApple.map((o) => ({ Kind: o.Kind, Name: o.DisplayName, Ready: o.Ready }))).toEqual([
            { Kind: 'auth0', Name: 'Acme SSO', Ready: true },
            { Kind: 'msal', Name: 'Microsoft Entra ID', Ready: true },
            { Kind: 'apple', Name: 'Apple', Ready: true },
        ]);

        const withoutApple = ResolveLoginAuthOptions({
            DiscoveredProviders: providers,
            Auth0Configured: false,
            Auth0Ready: false,
            MsalConfigured: false,
            MsalReady: false,
            AppleSignInEnabled: false,
        });
        expect(withoutApple.some((o) => o.Kind === 'apple')).toBe(false);
    });

    it('validates Tier 1 server switcher URLs and resolves configurable login taglines', () => {
        expect(ValidateServerSwitchUrl('https://api.acme.org/')).toEqual({
            Valid: true,
            NormalizedUrl: 'https://api.acme.org',
        });
        expect(ValidateServerSwitchUrl('api.acme.org')).toEqual({
            Valid: true,
            NormalizedUrl: 'https://api.acme.org',
        });
        expect(ValidateServerSwitchUrl('http://localhost:4000')).toEqual({
            Valid: true,
            NormalizedUrl: 'http://localhost:4000',
        });
        expect(ValidateServerSwitchUrl('http://insecure.example.org').Valid).toBe(false);
        expect(ValidateServerSwitchUrl('javascript:alert(1)').Valid).toBe(false);

        expect(
            ResolveLoginTagline({ BrandLoginTagline: 'Connected coaching leadership.' }),
        ).toBe('Connected coaching leadership.');
        expect(ResolveLoginTagline({})).toBe(DEFAULT_LOGIN_TAGLINE);

        // Tier 1 switcher gated behind allowServerSwitching in login.tsx
        const loginSrc = readFileSync(resolve(__dirname, '../../app/login.tsx'), 'utf8');
        expect(loginSrc).toContain('{allowServerSwitching ? (');
        expect(loginSrc).toContain('refreshRuntimeBrandAndPolicy(validation.NormalizedUrl)');
    });
});

describe('Zero-Leak White-Labeling across Face ID lock screen and Profile', () => {
    it('hydrates BrandDisplayName into Face ID lock title and biometric unlock prompt with zero MJ Mobile leak', () => {
        expect(FormatAppLockTitle('Acme Member Hub')).toBe('Acme Member Hub is locked');
        expect(FormatAppLockPrompt('Acme Member Hub')).toBe('Unlock Acme Member Hub');
        expect(FormatAppLockTitle(null)).toBe('MemberJunction is locked');
        expect(FormatAppLockPrompt(undefined)).toBe('Unlock MemberJunction');

        const gateSrc = readFileSync(resolve(__dirname, '../auth/AppLockGate.tsx'), 'utf8');
        const hookSrc = readFileSync(resolve(__dirname, '../auth/useAppLock.ts'), 'utf8');
        expect(gateSrc).not.toContain('MJ Mobile');
        expect(hookSrc).not.toContain('MJ Mobile');
    });

    it('eliminates hardcoded MJ User, MJ initials, and raw Env.graphqlUrl leaks on Profile', () => {
        expect(ResolveProfileDisplayName(null, 'Acme Member Hub')).toBe('Acme Member Hub User');
        expect(ResolveProfileInitials(null, 'Acme Member Hub')).toBe('AM');
        expect(ResolveProfileInitials({ FirstName: 'Matt', LastName: 'B' }, 'Acme Member Hub')).toBe('MB');
        expect(
            ResolveActiveWorkspaceUrl('https://api.acme.org/graphql', 'http://localhost:4000/graphql'),
        ).toBe('https://api.acme.org/graphql');

        const profileSrc = readFileSync(resolve(__dirname, '../../app/(tabs)/(you)/profile.tsx'), 'utf8');
        expect(profileSrc).not.toContain("'MJ User'");
        expect(profileSrc).not.toContain("'MJ'");
        expect(profileSrc).toContain('ResolveProfileDisplayName');
        expect(profileSrc).toContain('ResolveProfileInitials');
        expect(profileSrc).toContain('ResolveActiveWorkspaceUrl');
    });
});
