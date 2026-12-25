import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const secureStoreMem = vi.hoisted(() => new Map<string, string>());
const authSessionMocks = vi.hoisted(() => ({
    promptAsyncSpy: vi.fn(),
    exchangeCodeAsync: vi.fn(),
    refreshAsync: vi.fn(),
    capturedAuthRequestConfigs: [] as Array<Record<string, unknown>>,
    capturedPromptDiscoveries: [] as Array<Record<string, unknown>>,
}));

vi.mock('expo-secure-store', () => ({
    setItemAsync: vi.fn(async (k: string, v: string) => {
        secureStoreMem.set(k, v);
    }),
    getItemAsync: vi.fn(async (k: string) => secureStoreMem.get(k) ?? null),
    deleteItemAsync: vi.fn(async (k: string) => {
        secureStoreMem.delete(k);
    }),
}));

vi.mock('expo-constants', () => ({
    default: { expoConfig: { scheme: 'memberjunction' } },
}));

vi.mock('expo-auth-session', () => {
    class MockAuthRequest {
        public codeVerifier = 'pkce-verifier-123';
        public config: Record<string, unknown>;
        constructor(config: Record<string, unknown>) {
            this.config = config;
            authSessionMocks.capturedAuthRequestConfigs.push(config);
        }
        public async promptAsync(discovery: Record<string, unknown>) {
            authSessionMocks.capturedPromptDiscoveries.push(discovery);
            return authSessionMocks.promptAsyncSpy(this.config, discovery);
        }
    }
    return {
        AuthRequest: MockAuthRequest,
        ResponseType: { Code: 'code' },
        makeRedirectUri: ({ scheme, path }: { scheme?: string; path?: string }) =>
            `${scheme ?? 'memberjunction'}://${path ?? 'auth'}`,
        exchangeCodeAsync: authSessionMocks.exchangeCodeAsync,
        refreshAsync: authSessionMocks.refreshAsync,
    };
});

import {
    BuildAuthProvidersUrl,
    DEFAULT_LOGIN_TAGLINE,
    FetchAuthProviderCatalog,
    FetchAuthProviderCatalogWithStatus,
    RegisterAppleSignInHandler,
    RegisterOidcSignInHandler,
    ResolveLegalLinkUrl,
    ResolveLoginAuthOptions,
    ResolveLoginTagline,
    ResolveNoProviderNoticeCopy,
    ShouldShowDeveloperOptions,
    ValidateServerSwitchUrl,
} from '@/auth/auth-provider-catalog';
import {
    DoesAuth0TokenMatchServer,
    LoadAuth0Tokens,
    RefreshAuth0Tokens,
    SignInWithAuth0Provider,
} from '@/auth/auth0';
import {
    DoesMsalTokenMatchServer,
    LoadStoredTokens,
    RefreshTokens,
    SignInWithMsalProvider,
} from '@/auth/msal';
import { FormatAppLockPrompt, FormatAppLockTitle } from '@/auth/app-lock-copy';
import {
    FetchMobileLoginScreen,
    MobileRuntimeBrandCoordinator,
    ReadStampedMobileBrandConfig,
} from '@/brand/runtime-brand-hydration';
import {
    ClearPersistedTier1ServerOverride,
    LoadPersistedTier1ServerOverride,
    SavePersistedTier1ServerOverride,
} from '@/brand/tier1-server-persistence';
import {
    ResolveActiveWorkspaceUrl,
    ResolveProfileDisplayName,
    ResolveProfileInitials,
} from '@/config/profile-identity';
import {
    DoesDevTokenMatchServer,
    ParseStoredDevToken,
    SerializeStoredDevToken,
} from '@/auth/dev-token-store';

function makeJwtWithExp(expEpochSeconds: number): string {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ exp: expEpochSeconds })).toString('base64url');
    return `${header}.${payload}.sig`;
}

beforeEach(() => {
    secureStoreMem.clear();
    authSessionMocks.capturedAuthRequestConfigs.length = 0;
    authSessionMocks.capturedPromptDiscoveries.length = 0;
    authSessionMocks.promptAsyncSpy.mockReset();
    authSessionMocks.exchangeCodeAsync.mockReset();
    authSessionMocks.refreshAsync.mockReset();
    RegisterAppleSignInHandler(null);
    RegisterOidcSignInHandler(null);
    ClearPersistedTier1ServerOverride();
});

afterEach(() => {
    RegisterAppleSignInHandler(null);
    RegisterOidcSignInHandler(null);
    ClearPersistedTier1ServerOverride();
});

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

    it('discovers public auth providers and gates Apple/OIDC buttons strictly on registered handlers (F-11)', async () => {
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
                            issuer: 'https://login.microsoftonline.com/tenant-123/v2.0',
                        },
                        {
                            name: 'auth0-prod',
                            driverClass: 'Auth0AuthProvider',
                            displayName: 'Acme SSO',
                            sequence: 10,
                            isDefault: true,
                            domain: 'acme.us.auth0.com',
                            clientId: 'auth0-client-1',
                            scopes: ['openid', 'profile', 'email', 'offline_access'],
                        },
                        {
                            name: 'okta-custom',
                            driverClass: 'GenericOIDCProvider',
                            displayName: 'Okta Enterprise',
                            sequence: 30,
                            isDefault: false,
                            issuer: 'https://acme.okta.com',
                            clientId: 'okta-1',
                        },
                    ],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );

        const providers = await FetchAuthProviderCatalog('https://api.acme.org/graphql', {
            FetchImpl: fetchMock as typeof fetch,
        });
        expect(providers.map((p) => p.displayName)).toEqual([
            'Acme SSO',
            'Microsoft Entra ID',
            'Okta Enterprise',
        ]);

        // Without registered Apple or OIDC handlers, neither button is rendered (no broken buttons!)
        const noHandlers = ResolveLoginAuthOptions({
            DiscoveredProviders: providers,
            Auth0Configured: false,
            Auth0Ready: false,
            MsalConfigured: false,
            MsalReady: false,
            AppleSignInEnabled: true,
        });
        expect(noHandlers.map((o) => ({ Kind: o.Kind, Name: o.DisplayName, Ready: o.Ready }))).toEqual([
            { Kind: 'auth0', Name: 'Acme SSO', Ready: true },
            { Kind: 'msal', Name: 'Microsoft Entra ID', Ready: true },
        ]);

        // With registered Apple + OIDC handlers, both buttons render as Ready
        RegisterAppleSignInHandler(async () => 'apple-jwt');
        RegisterOidcSignInHandler(async () => 'oidc-jwt');
        const withHandlers = ResolveLoginAuthOptions({
            DiscoveredProviders: providers,
            Auth0Configured: false,
            Auth0Ready: false,
            MsalConfigured: false,
            MsalReady: false,
            AppleSignInEnabled: true,
        });
        expect(withHandlers.map((o) => ({ Kind: o.Kind, Name: o.DisplayName, Ready: o.Ready }))).toEqual([
            { Kind: 'auth0', Name: 'Acme SSO', Ready: true },
            { Kind: 'msal', Name: 'Microsoft Entra ID', Ready: true },
            { Kind: 'oidc', Name: 'Okta Enterprise', Ready: true },
            { Kind: 'apple', Name: 'Apple', Ready: true },
        ]);
    });

    it('uses discovered Auth0 & MSAL domain/clientId/issuer/scopes for authorize, code exchange, and token refresh and binds tokens to serverUrl (F-4, F-8)', async () => {
        const expFuture = Math.floor(Date.now() / 1000) + 3600;
        const idJwt = makeJwtWithExp(expFuture);

        authSessionMocks.promptAsyncSpy.mockResolvedValueOnce({
            type: 'success',
            params: { code: 'auth0-code-b' },
        });
        authSessionMocks.exchangeCodeAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'access-b',
            refreshToken: 'refresh-b',
        });

        const auth0Tokens = await SignInWithAuth0Provider(
            {
                Domain: 'workspace-b.us.auth0.com',
                ClientId: 'client-workspace-b',
                Scopes: ['openid', 'email', 'offline_access'],
            },
            'https://api.workspace-b.org/graphql',
        );

        // Authorize request used discovered Workspace B tenant & clientId (not build-time Env!)
        expect(authSessionMocks.capturedAuthRequestConfigs[0]).toMatchObject({
            clientId: 'client-workspace-b',
            scopes: ['openid', 'email', 'offline_access'],
        });
        expect(authSessionMocks.capturedPromptDiscoveries[0]).toMatchObject({
            authorizationEndpoint: 'https://workspace-b.us.auth0.com/authorize',
            tokenEndpoint: 'https://workspace-b.us.auth0.com/oauth/token',
        });

        // Token exchange used discovered Workspace B clientId & token endpoint
        expect(authSessionMocks.exchangeCodeAsync).toHaveBeenCalledWith(
            expect.objectContaining({ clientId: 'client-workspace-b', code: 'auth0-code-b' }),
            expect.objectContaining({ tokenEndpoint: 'https://workspace-b.us.auth0.com/oauth/token' }),
        );

        // Stored bundle persists tenant config + serverUrl binding
        expect(auth0Tokens.domain).toBe('workspace-b.us.auth0.com');
        expect(auth0Tokens.clientId).toBe('client-workspace-b');
        expect(auth0Tokens.serverUrl).toBe('https://api.workspace-b.org');
        expect(DoesAuth0TokenMatchServer(auth0Tokens, 'https://api.workspace-b.org/graphql')).toBe(true);
        expect(DoesAuth0TokenMatchServer(auth0Tokens, 'https://api.workspace-a.org/graphql')).toBe(false);

        // Token refresh targets Workspace B's persisted domain/clientId and preserves serverUrl binding
        authSessionMocks.refreshAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'access-b-2',
            refreshToken: 'refresh-b-2',
        });
        const refreshedAuth0 = await RefreshAuth0Tokens();
        expect(authSessionMocks.refreshAsync).toHaveBeenCalledWith(
            expect.objectContaining({
                clientId: 'client-workspace-b',
                refreshToken: 'refresh-b',
            }),
            expect.objectContaining({ tokenEndpoint: 'https://workspace-b.us.auth0.com/oauth/token' }),
        );
        expect(refreshedAuth0.serverUrl).toBe('https://api.workspace-b.org');
        expect((await LoadAuth0Tokens())?.domain).toBe('workspace-b.us.auth0.com');

        // Same dynamic flow for discovered MSAL provider
        authSessionMocks.promptAsyncSpy.mockResolvedValueOnce({
            type: 'success',
            params: { code: 'msal-code-b' },
        });
        authSessionMocks.exchangeCodeAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'msal-access-b',
            refreshToken: 'msal-refresh-b',
        });
        const msalTokens = await SignInWithMsalProvider(
            {
                Authority: 'https://login.microsoftonline.com/tenant-b/v2.0',
                ClientId: 'msal-client-b',
                Scopes: ['openid', 'profile', 'offline_access'],
            },
            'https://api.workspace-b.org/graphql',
        );
        expect(authSessionMocks.capturedPromptDiscoveries[1]).toMatchObject({
            authorizationEndpoint: 'https://login.microsoftonline.com/tenant-b/oauth2/v2.0/authorize',
        });
        expect(DoesMsalTokenMatchServer(msalTokens, 'https://api.workspace-b.org/graphql')).toBe(true);
        expect(DoesMsalTokenMatchServer(msalTokens, 'https://api.workspace-a.org/graphql')).toBe(false);

        authSessionMocks.refreshAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'msal-access-b-2',
            refreshToken: 'msal-refresh-b-2',
        });
        await RefreshTokens();
        expect((await LoadStoredTokens())?.authority).toBe('https://login.microsoftonline.com/tenant-b');
    });

    it('persists Tier 1 server selection across restart, ignores it on Tier 3 builds, and binds dev tokens to serverUrl (F-8)', () => {
        SavePersistedTier1ServerOverride('https://api.workspace-b.org/', true);
        expect(LoadPersistedTier1ServerOverride(true)).toBe('https://api.workspace-b.org');
        // Tier 3 build (`allowServerSwitching: false`) MUST ignore persisted overrides
        expect(LoadPersistedTier1ServerOverride(false)).toBeNull();

        // Dev token server binding
        const serialized = SerializeStoredDevToken('jwt-for-b', 'https://api.workspace-b.org/graphql');
        const parsed = ParseStoredDevToken(serialized);
        expect(parsed).toEqual({ Token: 'jwt-for-b', ServerUrl: 'https://api.workspace-b.org' });
        expect(DoesDevTokenMatchServer(parsed, 'https://api.workspace-b.org/graphql')).toBe(true);
        expect(DoesDevTokenMatchServer(parsed, 'https://api.workspace-a.org/graphql')).toBe(false);
    });

    it('discards out-of-order slow /auth/providers responses after a newer server switch (F-7)', async () => {
        let resolveSlowA!: (res: Response) => void;
        const slowAFetch: typeof fetch = (async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/auth/providers')) {
                return new Promise<Response>((res) => {
                    resolveSlowA = res;
                });
            }
            return new Response(JSON.stringify({ DisplayName: 'Server A Brand' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }) as typeof fetch;

        const fastBFetch: typeof fetch = (async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/auth/providers')) {
                return new Response(
                    JSON.stringify({
                        providers: [
                            {
                                name: 'auth0-b',
                                driverClass: 'Auth0AuthProvider',
                                displayName: 'Workspace B SSO',
                                sequence: 1,
                                isDefault: true,
                                domain: 'b.us.auth0.com',
                                clientId: 'client-b',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            return new Response(JSON.stringify({ DisplayName: 'Workspace B' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }) as typeof fetch;

        const stamped = ReadStampedMobileBrandConfig({
            slug: 'mj-container',
            displayName: 'MemberJunction',
            api: { defaultServerUrl: 'https://api.server-a.org', allowServerSwitching: true },
        });
        const coordinator = new MobileRuntimeBrandCoordinator({
            StampedBrand: stamped,
            FallbackEnvGraphqlUrl: 'https://api.server-a.org/graphql',
        });

        // Start slow boot refresh for Server A
        const refreshAPromise = coordinator.Refresh({
            CurrentVersion: '6.3.0',
            FetchImpl: slowAFetch,
        });

        // User switches to Server B and B finishes first
        const snapB = await coordinator.Refresh({
            OverrideServerUrl: 'https://api.server-b.org',
            CurrentVersion: '6.3.0',
            RequireReachable: true,
            FetchImpl: fastBFetch,
        });
        expect(snapB?.ActiveServerUrl).toBe('https://api.server-b.org');
        expect(snapB?.Brand.DisplayName).toBe('Workspace B');
        expect(snapB?.DiscoveredProviders.map((p) => p.displayName)).toEqual(['Workspace B SSO']);

        // Now Server A's slow /auth/providers finally resolves -> MUST be discarded!
        resolveSlowA(
            new Response(
                JSON.stringify({
                    providers: [
                        {
                            name: 'auth0-a',
                            driverClass: 'Auth0AuthProvider',
                            displayName: 'Stale Server A SSO',
                            sequence: 1,
                            isDefault: true,
                            domain: 'a.us.auth0.com',
                            clientId: 'client-a',
                        },
                    ],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const staleResult = await refreshAPromise;
        expect(staleResult).toBeNull();
        expect(coordinator.Snapshot.ActiveServerUrl).toBe('https://api.server-b.org');
        expect(coordinator.Snapshot.Brand.DisplayName).toBe('Workspace B');
        expect(coordinator.Snapshot.DiscoveredProviders.map((p) => p.displayName)).toEqual([
            'Workspace B SSO',
        ]);
    });

    it('distinguishes empty catalog from unreachable/non-MJAPI hosts and keeps previous server on failed switch (F-9)', async () => {
        // 1. Reachable MJAPI with empty providers -> Reachable: true, Status: 'ok'
        const emptyOk = await FetchAuthProviderCatalogWithStatus('https://api.empty.org', {
            FetchImpl: (async () =>
                new Response(JSON.stringify({ providers: [] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                })) as typeof fetch,
        });
        expect(emptyOk.Reachable).toBe(true);
        expect(emptyOk.Status).toBe('ok');
        expect(emptyOk.Providers).toEqual([]);

        // 2. Non-MJAPI HTML / HTTP 404 -> Reachable: false
        const notFound = await FetchAuthProviderCatalogWithStatus('https://not-mjapi.example.org', {
            FetchImpl: (async () => new Response('<html>Not Found</html>', { status: 404 })) as typeof fetch,
        });
        expect(notFound.Reachable).toBe(false);
        expect(notFound.Status).toBe('http-error');

        // 3. Network failure -> Reachable: false and coordinator preserves previous server
        const stamped = ReadStampedMobileBrandConfig({
            slug: 'mj-container',
            displayName: 'MemberJunction',
            api: { defaultServerUrl: 'https://api.good.org', allowServerSwitching: true },
        });
        const coordinator = new MobileRuntimeBrandCoordinator({
            StampedBrand: stamped,
            FallbackEnvGraphqlUrl: 'https://api.good.org/graphql',
        });

        const failedSwitch = await coordinator.Refresh({
            OverrideServerUrl: 'https://unreachable.bad.host',
            CurrentVersion: '6.3.0',
            RequireReachable: true,
            FetchImpl: (async () => {
                throw new Error('ECONNREFUSED');
            }) as typeof fetch,
        });
        expect(failedSwitch?.Reachable).toBe(false);
        expect(failedSwitch?.ReachabilityError).toContain('Could not reach MJAPI');
        // Previous active server MUST remain intact
        expect(coordinator.Snapshot.ActiveServerUrl).toBe('https://api.good.org');
        expect(coordinator.GetActiveGraphqlEndpoints().GraphqlUrl).toBe('https://api.good.org/graphql');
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

        const loginSrc = readFileSync(resolve(__dirname, '../../app/login.tsx'), 'utf8');
        expect(loginSrc).toContain('{allowServerSwitching ? (');
        expect(loginSrc).toContain('refreshRuntimeBrandAndPolicy(validation.NormalizedUrl)');
    });

    it('resolves remote login tagline through FetchMobileLoginScreen (Design.Heading & Tagline survive SanitizePublicLoginScreen) (F-3)', async () => {
        const fetchedHeadingOnly = await FetchMobileLoginScreen('https://api.acme.org', 'acme-hub', {
            FetchImpl: (async () =>
                new Response(
                    JSON.stringify({
                        ThemeName: 'Acme Hub',
                        DisplayName: 'Acme Member Hub',
                        Design: {
                            Version: 1,
                            Layout: 'centered',
                            Alignment: 'center',
                            PanelWidth: 'md',
                            Heading: 'Welcome to Acme Member Hub',
                            Background: { Kind: 'solid', Color: '#ffffff', Color2: null, ImageURL: null, Overlay: 0 },
                            Tone: 'dark',
                            Colors: {},
                            CardRadius: 'md',
                            BannerShare: 'balanced',
                            Regions: { Top: [], Bottom: [], Banner: [] },
                        },
                        Seeds: null,
                        Logos: {},
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                )) as typeof fetch,
        });
        expect(fetchedHeadingOnly?.Design?.Heading).toBe('Welcome to Acme Member Hub');
        expect(ResolveLoginTagline({ RemoteLoginScreen: fetchedHeadingOnly })).toBe('Welcome to Acme Member Hub');

        const fetchedWithTagline = await FetchMobileLoginScreen('https://api.acme.org', 'acme-hub', {
            FetchImpl: (async () =>
                new Response(
                    JSON.stringify({
                        ThemeName: 'Acme Hub',
                        DisplayName: 'Acme Member Hub',
                        Design: {
                            Version: 1,
                            Heading: 'Sign in',
                            Tagline: 'Empowering every chapter member.',
                        },
                        Seeds: null,
                        Logos: {},
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                )) as typeof fetch,
        });
        expect(ResolveLoginTagline({ RemoteLoginScreen: fetchedWithTagline })).toBe(
            'Empowering every chapter member.',
        );
        expect(
            ResolveLoginTagline({
                BrandLoginTagline: 'Explicit Brand Tagline',
                RemoteLoginScreen: fetchedWithTagline,
            }),
        ).toBe('Explicit Brand Tagline');
    });

    it('hides developer .env instructions in production no-provider notice and wires Retry to refreshRuntimeBrandAndPolicy (F-5)', () => {
        const prodCopy = ResolveNoProviderNoticeCopy(false);
        expect(prodCopy.Message).not.toContain('EXPO_PUBLIC_');
        expect(prodCopy.Message).not.toContain('.env');
        expect(prodCopy.Message).toContain('Sign-in is unavailable');

        const devCopy = ResolveNoProviderNoticeCopy(true);
        expect(devCopy.Message).toContain('EXPO_PUBLIC_AUTH0_*');

        const loginSrc = readFileSync(resolve(__dirname, '../../app/login.tsx'), 'utf8');
        expect(loginSrc).toContain('ResolveNoProviderNoticeCopy(showDeveloperOptions)');
        expect(loginSrc).toContain('testID="login-retry-providers-button"');
        expect(loginSrc).toContain('await refreshRuntimeBrandAndPolicy()');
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
