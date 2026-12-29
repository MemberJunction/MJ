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
    ClearAuth0Tokens,
    DoesAuth0TokenMatchServer,
    LoadAuth0Tokens,
    MergeMandatoryAuth0Scopes,
    PersistAuth0Tokens,
    RefreshAuth0Tokens,
    SignInWithAuth0Provider,
} from '@/auth/auth0';
import {
    ClearStoredTokens,
    DoesMsalTokenMatchServer,
    LoadStoredTokens,
    MergeMandatoryMsalScopes,
    PersistTokens,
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
        // and unioned mandatory native scopes (`openid`, `profile`, `offline_access`).
        expect(authSessionMocks.capturedAuthRequestConfigs[0]).toMatchObject({
            clientId: 'client-workspace-b',
            scopes: ['openid', 'email', 'offline_access', 'profile'],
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
        expect(loginSrc).toContain('disabled={busy}');
    });

    it('unions catalog scopes with mandatory native mobile scopes (openid, profile, offline_access) for both Auth0 and MSAL and persists them for refresh (Cycle 2 F-1)', async () => {
        const expFuture = Math.floor(Date.now() / 1000) + 3600;
        const idJwt = makeJwtWithExp(expFuture);

        // Pure helper de-duplication
        expect(MergeMandatoryAuth0Scopes(['openid', 'profile', 'email'])).toEqual([
            'openid',
            'profile',
            'email',
            'offline_access',
        ]);
        expect(MergeMandatoryMsalScopes(['User.Read'])).toEqual([
            'User.Read',
            'openid',
            'profile',
            'offline_access',
        ]);

        // 1. Auth0 catalog publishing Explorer-style ['openid', 'profile', 'email'] (no offline_access)
        authSessionMocks.promptAsyncSpy.mockResolvedValueOnce({
            type: 'success',
            params: { code: 'auth0-code-1' },
        });
        authSessionMocks.exchangeCodeAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'a0-access',
            refreshToken: 'a0-refresh',
        });

        const auth0Tokens = await SignInWithAuth0Provider(
            {
                Domain: 'acme.us.auth0.com',
                ClientId: 'native-auth0-client',
                Scopes: ['openid', 'profile', 'email'],
            },
            'https://api.acme.org/graphql',
        );
        expect(authSessionMocks.capturedAuthRequestConfigs[0]?.scopes).toEqual([
            'openid',
            'profile',
            'email',
            'offline_access',
        ]);
        expect(auth0Tokens.scopes).toEqual(['openid', 'profile', 'email', 'offline_access']);

        authSessionMocks.refreshAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'a0-access-2',
            refreshToken: 'a0-refresh-2',
        });
        await RefreshAuth0Tokens();
        expect(authSessionMocks.refreshAsync).toHaveBeenCalledWith(
            expect.objectContaining({
                scopes: ['openid', 'profile', 'email', 'offline_access'],
            }),
            expect.anything(),
        );

        // 2. Auth0 catalog publishing only ['User.Read'] still receives openid, profile, offline_access
        authSessionMocks.promptAsyncSpy.mockResolvedValueOnce({
            type: 'success',
            params: { code: 'auth0-code-2' },
        });
        authSessionMocks.exchangeCodeAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'a0-access-3',
            refreshToken: 'a0-refresh-3',
        });
        await SignInWithAuth0Provider(
            {
                Domain: 'acme.us.auth0.com',
                ClientId: 'native-auth0-client',
                Scopes: ['User.Read'],
            },
            'https://api.acme.org/graphql',
        );
        expect(authSessionMocks.capturedAuthRequestConfigs[1]?.scopes).toEqual([
            'User.Read',
            'openid',
            'profile',
            'offline_access',
        ]);

        // 3. MSAL catalog publishing only ['User.Read'] (risks missing idToken & refreshToken)
        authSessionMocks.promptAsyncSpy.mockResolvedValueOnce({
            type: 'success',
            params: { code: 'msal-code-1' },
        });
        authSessionMocks.exchangeCodeAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'ms-access',
            refreshToken: 'ms-refresh',
        });
        const msalTokens = await SignInWithMsalProvider(
            {
                Authority: 'https://login.microsoftonline.com/tenant-1/v2.0',
                ClientId: 'native-msal-client',
                Scopes: ['User.Read'],
            },
            'https://api.acme.org/graphql',
        );
        expect(authSessionMocks.capturedAuthRequestConfigs[2]?.scopes).toEqual([
            'User.Read',
            'openid',
            'profile',
            'offline_access',
        ]);
        expect(msalTokens.scopes).toEqual(['User.Read', 'openid', 'profile', 'offline_access']);

        authSessionMocks.refreshAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'ms-access-2',
            refreshToken: 'ms-refresh-2',
        });
        await RefreshTokens();
        expect(authSessionMocks.refreshAsync).toHaveBeenLastCalledWith(
            expect.objectContaining({
                scopes: ['User.Read', 'openid', 'profile', 'offline_access'],
            }),
            expect.anything(),
        );

        // 4. MSAL catalog publishing ['openid', 'profile', 'email'] also includes offline_access
        authSessionMocks.promptAsyncSpy.mockResolvedValueOnce({
            type: 'success',
            params: { code: 'msal-code-2' },
        });
        authSessionMocks.exchangeCodeAsync.mockResolvedValueOnce({
            idToken: idJwt,
            accessToken: 'ms-access-3',
            refreshToken: 'ms-refresh-3',
        });
        await SignInWithMsalProvider(
            {
                Authority: 'https://login.microsoftonline.com/tenant-1/v2.0',
                ClientId: 'native-msal-client',
                Scopes: ['openid', 'profile', 'email'],
            },
            'https://api.acme.org/graphql',
        );
        expect(authSessionMocks.capturedAuthRequestConfigs[3]?.scopes).toEqual([
            'openid',
            'profile',
            'email',
            'offline_access',
        ]);
    });

    it('prevents an in-flight Auth0 or MSAL refresh from re-persisting tokens after ClearAuth0Tokens / ClearStoredTokens (Cycle 2 F-2)', async () => {
        const expPast = Math.floor(Date.now() / 1000) - 600;
        const expFuture = Math.floor(Date.now() / 1000) + 3600;

        // Auth0: start refresh, clear tokens before refreshAsync resolves -> must reject and NOT persist
        await PersistAuth0Tokens({
            idToken: makeJwtWithExp(expPast),
            accessToken: 'old-a0',
            refreshToken: 'ref-a0',
            expiresAt: expPast * 1000,
            domain: 'workspace-b.us.auth0.com',
            clientId: 'client-b',
            serverUrl: 'https://api.workspace-b.org',
        });
        let resolveAuth0Refresh!: (resp: { idToken: string; accessToken: string; refreshToken: string }) => void;
        let markAuth0RefreshStarted!: () => void;
        const auth0RefreshStarted = new Promise<void>((resolve) => {
            markAuth0RefreshStarted = resolve;
        });
        authSessionMocks.refreshAsync.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveAuth0Refresh = resolve;
                    markAuth0RefreshStarted();
                }),
        );
        const auth0RefreshPromise = RefreshAuth0Tokens();
        await auth0RefreshStarted;
        await ClearAuth0Tokens();
        resolveAuth0Refresh({
            idToken: makeJwtWithExp(expFuture),
            accessToken: 'stale-new-a0',
            refreshToken: 'stale-ref-a0',
        });
        await expect(auth0RefreshPromise).rejects.toThrow(/cleared during token refresh/i);
        expect(await LoadAuth0Tokens()).toBeNull();

        // MSAL: start refresh, clear tokens before refreshAsync resolves -> must reject and NOT persist
        await PersistTokens({
            idToken: makeJwtWithExp(expPast),
            accessToken: 'old-ms',
            refreshToken: 'ref-ms',
            expiresAt: expPast * 1000,
            authority: 'https://login.microsoftonline.com/tenant-b',
            clientId: 'ms-client-b',
            serverUrl: 'https://api.workspace-b.org',
        });
        let resolveMsalRefresh!: (resp: { idToken: string; accessToken: string; refreshToken: string }) => void;
        let markMsalRefreshStarted!: () => void;
        const msalRefreshStarted = new Promise<void>((resolve) => {
            markMsalRefreshStarted = resolve;
        });
        authSessionMocks.refreshAsync.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveMsalRefresh = resolve;
                    markMsalRefreshStarted();
                }),
        );
        const msalRefreshPromise = RefreshTokens();
        await msalRefreshStarted;
        await ClearStoredTokens();
        resolveMsalRefresh({
            idToken: makeJwtWithExp(expFuture),
            accessToken: 'stale-new-ms',
            refreshToken: 'stale-ref-ms',
        });
        await expect(msalRefreshPromise).rejects.toThrow(/cleared during token refresh/i);
        expect(await LoadStoredTokens()).toBeNull();
    });

    it('prefers Env native clientId for same-tenant catalog rows, falls back to Env on incomplete default-workspace rows, and never applies Env clientIds to a different tenant (Cycle 2 F-5)', () => {
        // 1. Same tenant as Env: prefers Env native clientId over Explorer's web SPA clientId
        const sameTenantOptions = ResolveLoginAuthOptions({
            DiscoveredProviders: [
                {
                    name: 'auth0',
                    driverClass: 'Auth0AuthProvider',
                    displayName: 'Acme Auth0',
                    sequence: 10,
                    isDefault: true,
                    domain: 'acme.us.auth0.com',
                    clientId: 'explorer-web-spa-client-id',
                    scopes: ['openid', 'profile', 'email'],
                },
                {
                    name: 'entra',
                    driverClass: 'MSALAuthProvider',
                    displayName: 'Acme Entra',
                    sequence: 20,
                    isDefault: false,
                    issuer: 'https://login.microsoftonline.com/TENANT-ACME/v2.0',
                    clientId: 'explorer-web-msal-client-id',
                },
            ],
            Auth0Configured: true,
            Auth0Ready: true,
            MsalConfigured: true,
            MsalReady: true,
            AppleSignInEnabled: false,
            EnvAuth0Domain: 'acme.us.auth0.com',
            EnvAuth0ClientId: 'mobile-native-auth0-client-id',
            EnvMsalAuthority: 'https://login.microsoftonline.com/tenant-acme',
            EnvMsalClientId: 'mobile-native-msal-client-id',
            IsDefaultWorkspace: true,
        });
        expect(sameTenantOptions).toEqual([
            expect.objectContaining({
                Kind: 'auth0',
                Ready: true,
                FromCatalog: true,
                Domain: 'acme.us.auth0.com',
                ClientId: 'mobile-native-auth0-client-id',
            }),
            expect.objectContaining({
                Kind: 'msal',
                Ready: true,
                FromCatalog: true,
                Issuer: 'https://login.microsoftonline.com/TENANT-ACME',
                ClientId: 'mobile-native-msal-client-id',
            }),
        ]);

        // 2. Incomplete catalog row (omits domain/issuer & clientId) on default workspace -> falls back to Env
        const incompleteDefaultOptions = ResolveLoginAuthOptions({
            DiscoveredProviders: [
                {
                    name: 'auth0',
                    driverClass: 'Auth0AuthProvider',
                    displayName: 'Auth0',
                    sequence: 10,
                    isDefault: true,
                },
                {
                    name: 'entra',
                    driverClass: 'MSALAuthProvider',
                    displayName: 'Microsoft',
                    sequence: 20,
                    isDefault: false,
                },
            ],
            Auth0Configured: true,
            Auth0Ready: true,
            MsalConfigured: true,
            MsalReady: true,
            AppleSignInEnabled: false,
            EnvAuth0Domain: 'acme.us.auth0.com',
            EnvAuth0ClientId: 'mobile-native-auth0-client-id',
            EnvMsalAuthority: 'https://login.microsoftonline.com/tenant-acme',
            EnvMsalClientId: 'mobile-native-msal-client-id',
            IsDefaultWorkspace: true,
        });
        expect(incompleteDefaultOptions).toEqual([
            expect.objectContaining({
                Kind: 'auth0',
                Ready: true,
                Domain: 'acme.us.auth0.com',
                ClientId: 'mobile-native-auth0-client-id',
            }),
            expect.objectContaining({
                Kind: 'msal',
                Ready: true,
                Issuer: 'https://login.microsoftonline.com/tenant-acme',
                ClientId: 'mobile-native-msal-client-id',
            }),
        ]);

        // 3. Incomplete catalog row on a SWITCHED workspace -> stays Ready: false (never leaks default Env)
        const incompleteSwitchedOptions = ResolveLoginAuthOptions({
            DiscoveredProviders: [
                {
                    name: 'auth0',
                    driverClass: 'Auth0AuthProvider',
                    displayName: 'Auth0',
                    sequence: 10,
                    isDefault: true,
                },
            ],
            Auth0Configured: true,
            Auth0Ready: true,
            MsalConfigured: false,
            MsalReady: false,
            AppleSignInEnabled: false,
            EnvAuth0Domain: 'acme.us.auth0.com',
            EnvAuth0ClientId: 'mobile-native-auth0-client-id',
            IsDefaultWorkspace: false,
        });
        expect(incompleteSwitchedOptions[0]?.Ready).toBe(false);
        expect(incompleteSwitchedOptions[0]?.ClientId).toBeUndefined();

        // 4. Different tenant -> NEVER applies Env native clientId (neither when complete nor when incomplete)
        const differentTenantOptions = ResolveLoginAuthOptions({
            DiscoveredProviders: [
                {
                    name: 'other-auth0-complete',
                    driverClass: 'Auth0AuthProvider',
                    displayName: 'Partner Auth0',
                    sequence: 10,
                    isDefault: true,
                    domain: 'partner.us.auth0.com',
                    clientId: 'partner-client-id',
                },
                {
                    name: 'other-auth0-missing-client',
                    driverClass: 'Auth0AuthProvider',
                    displayName: 'Partner Auth0 Incomplete',
                    sequence: 15,
                    isDefault: false,
                    domain: 'partner2.us.auth0.com',
                },
                {
                    name: 'other-msal-complete',
                    driverClass: 'MSALAuthProvider',
                    displayName: 'Partner Entra',
                    sequence: 20,
                    isDefault: false,
                    issuer: 'https://login.microsoftonline.com/partner-tenant/v2.0',
                    clientId: 'partner-msal-id',
                },
                {
                    name: 'other-msal-missing-client',
                    driverClass: 'MSALAuthProvider',
                    displayName: 'Partner Entra Incomplete',
                    sequence: 25,
                    isDefault: false,
                    issuer: 'https://login.microsoftonline.com/partner-tenant-2/v2.0',
                },
            ],
            Auth0Configured: true,
            Auth0Ready: true,
            MsalConfigured: true,
            MsalReady: true,
            AppleSignInEnabled: false,
            EnvAuth0Domain: 'acme.us.auth0.com',
            EnvAuth0ClientId: 'mobile-native-auth0-client-id',
            EnvMsalAuthority: 'https://login.microsoftonline.com/tenant-acme',
            EnvMsalClientId: 'mobile-native-msal-client-id',
            IsDefaultWorkspace: true,
        });
        expect(differentTenantOptions).toEqual([
            expect.objectContaining({
                Kind: 'auth0',
                Ready: true,
                Domain: 'partner.us.auth0.com',
                ClientId: 'partner-client-id',
            }),
            expect.objectContaining({
                Kind: 'auth0',
                Ready: false,
                Domain: 'partner2.us.auth0.com',
            }),
            expect.objectContaining({
                Kind: 'msal',
                Ready: true,
                Issuer: 'https://login.microsoftonline.com/partner-tenant',
                ClientId: 'partner-msal-id',
            }),
            expect.objectContaining({
                Kind: 'msal',
                Ready: false,
                Issuer: 'https://login.microsoftonline.com/partner-tenant-2',
            }),
        ]);
        expect(differentTenantOptions[1]?.ClientId).toBeUndefined();
        expect(differentTenantOptions[3]?.ClientId).toBeUndefined();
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
