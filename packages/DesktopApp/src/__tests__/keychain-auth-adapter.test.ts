import { describe, expect, it } from 'vitest';
import {
    BuildScopedKeychainSessionKey,
    CreatePkcePair,
    EncodeBase64Url,
    KeychainAuthAdapter,
    KeychainAuthError,
    SanitizeKeychainScopeKey,
    type ShellAuthSession,
} from '../adapters/keychain-auth-adapter.js';
import { InMemoryDesktopStateStore, NodeFsDesktopStateStore } from '../contracts/electron-host.js';
import { FakeSafeStorageHost } from './test-fakes.js';

describe('KeychainAuthAdapter (Electron safeStorage PKCE persistence, zero localStorage)', () => {
    it('encrypts PKCE sessions via safeStorage and restores them cleanly across adapter restarts', async () => {
        const safeStorage = new FakeSafeStorageHost(true);
        const stateStore = new InMemoryDesktopStateStore();
        let nowMs = 1_700_000_000_000;

        const adapter1 = new KeychainAuthAdapter({
            SafeStorage: safeStorage,
            StateStore: stateStore,
            Now: () => nowMs,
        });

        const session: ShellAuthSession = {
            AccessToken: 'eyJ.access.token',
            RefreshToken: 'refresh-secret-token',
            IdToken: 'id-token',
            ExpiresAtEpochMs: nowMs + 3_600_000,
            Provider: 'auth0',
            UserId: 'user-123',
            Email: 'alex@example.com',
        };
        await adapter1.SaveSession(session);

        // Stored value must be ciphertext, never plaintext JSON tokens
        const storedRaw = await stateStore.ReadItem('mj-desktop-auth-session');
        expect(storedRaw).toBeTruthy();
        expect(storedRaw).not.toContain('eyJ.access.token');
        expect(storedRaw).not.toContain('refresh-secret-token');

        // Simulate full app restart with a fresh adapter instance reading the same store
        const adapter2 = new KeychainAuthAdapter({
            SafeStorage: safeStorage,
            StateStore: stateStore,
            Now: () => nowMs,
        });
        expect(await adapter2.IsAuthenticated()).toBe(true);
        const restored = await adapter2.GetSession();
        expect(restored?.AccessToken).toBe('eyJ.access.token');
        expect(restored?.RefreshToken).toBe('refresh-secret-token');
        expect(restored?.Provider).toBe('auth0');

        // Expired sessions auto-clear and return null
        nowMs += 3_600_001;
        expect(await adapter2.GetSession()).toBeNull();
        expect(await adapter2.IsAuthenticated()).toBe(false);
    });

    it('fails closed when OS keychain safeStorage encryption is unavailable', async () => {
        const safeStorage = new FakeSafeStorageHost(false);
        const stateStore = new InMemoryDesktopStateStore();
        const adapter = new KeychainAuthAdapter({
            SafeStorage: safeStorage,
            StateStore: stateStore,
        });

        await expect(
            adapter.SaveSession({
                AccessToken: 'token',
                ExpiresAtEpochMs: Date.now() + 60_000,
                Provider: 'entra',
            })
        ).rejects.toThrow(KeychainAuthError);
        expect(stateStore.ListKeys()).toHaveLength(0);
    });

    it('generates RFC 7636 PKCE S256 verifier/challenge pairs and exchanges codes securely', async () => {
        const pair = CreatePkcePair();
        expect(pair.CodeVerifier.length).toBeGreaterThanOrEqual(43);
        expect(pair.CodeChallenge).not.toBe(pair.CodeVerifier);

        const safeStorage = new FakeSafeStorageHost(true);
        const stateStore = new InMemoryDesktopStateStore();
        const nowMs = 1_700_000_000_000;
        const adapter = new KeychainAuthAdapter({
            SafeStorage: safeStorage,
            StateStore: stateStore,
            Now: () => nowMs,
            HttpClient: async (_url, init) => {
                expect(init.Body).toContain('code_verifier=');
                return {
                    Ok: true,
                    Status: 200,
                    Json: async () => ({
                        access_token: 'pkce-access-token',
                        refresh_token: 'pkce-refresh-token',
                        expires_in: 7200,
                        token_type: 'Bearer',
                    }),
                };
            },
        });

        const authReq = await adapter.StartPkceLogin({
            AuthorizationEndpoint: 'https://login.example.com/authorize',
            ClientId: 'mj-desktop-client',
            RedirectUri: 'mj://auth/callback',
            Scope: 'openid profile email offline_access',
            Provider: 'auth0',
        });
        expect(authReq.AuthorizationUrl).toContain('code_challenge_method=S256');
        expect(authReq.AuthorizationUrl).toContain(`state=${encodeURIComponent(authReq.State)}`);

        // Mismatched state fails closed
        await expect(
            adapter.CompletePkceExchange({
                TokenEndpoint: 'https://login.example.com/oauth/token',
                ClientId: 'mj-desktop-client',
                RedirectUri: 'mj://auth/callback',
                Code: 'auth-code-1',
                CodeVerifier: authReq.CodeVerifier,
                ExpectedState: authReq.State,
                ReceivedState: 'tampered-state',
                Provider: 'auth0',
            })
        ).rejects.toThrow(KeychainAuthError);

        const exchanged = await adapter.CompletePkceExchange({
            TokenEndpoint: 'https://login.example.com/oauth/token',
            ClientId: 'mj-desktop-client',
            RedirectUri: 'mj://auth/callback',
            Code: 'auth-code-1',
            CodeVerifier: authReq.CodeVerifier,
            ExpectedState: authReq.State,
            ReceivedState: authReq.State,
            Provider: 'auth0',
        });
        expect(exchanged.AccessToken).toBe('pkce-access-token');
        expect(await adapter.IsAuthenticated()).toBe(true);

        await adapter.ClearSession();
        expect(await adapter.GetSession()).toBeNull();
    });

    it('encodes RFC 7636 base64url strings without trailing padding or unsafe characters', () => {
        // 1 byte -> base64 "QQ==" -> base64url "QQ" (2 padding chars stripped)
        expect(EncodeBase64Url(Uint8Array.from([0x41]))).toBe('QQ');
        // 2 bytes -> base64 "QUI=" -> base64url "QUI" (1 padding char stripped)
        expect(EncodeBase64Url(Uint8Array.from([0x41, 0x42]))).toBe('QUI');
        // 3 bytes with '+' and '/' -> base64 "+/8=" -> base64url "-_8" / 0xfb 0xff 0xbf -> "+/+/" -> "-_-_"
        expect(EncodeBase64Url(Uint8Array.from([0xfb, 0xff, 0xbf]))).toBe('-_-_');
        // Empty input -> ""
        expect(EncodeBase64Url(new Uint8Array(0))).toBe('');
    });

    it('persists validated ServerUrl with safeStorage sessions and rejects insecure non-loopback HTTP ServerUrl (P1-1)', async () => {
        const safeStorage = new FakeSafeStorageHost(true);
        const stateStore = new InMemoryDesktopStateStore();
        const nowMs = 1_700_000_000_000;
        const adapter = new KeychainAuthAdapter({ SafeStorage: safeStorage, StateStore: stateStore, Now: () => nowMs });

        await adapter.SaveSession({
            AccessToken: 'tok-https-1',
            ExpiresAtEpochMs: nowMs + 3_600_000,
            Provider: 'entra',
            ServerUrl: 'https://api.northstar.example/graphql',
        });

        const freshAdapter = new KeychainAuthAdapter({ SafeStorage: safeStorage, StateStore: stateStore, Now: () => nowMs });
        const restored = await freshAdapter.GetSession();
        expect(restored?.ServerUrl).toBe('https://api.northstar.example/graphql');

        await expect(
            adapter.SaveSession({
                AccessToken: 'tok-bad-url',
                ExpiresAtEpochMs: nowMs + 3_600_000,
                Provider: 'oidc',
                ServerUrl: 'http://remote.insecure.example/graphql',
            })
        ).rejects.toThrow(KeychainAuthError);
    });

    it('runs main-process OIDC discovery + PKCE S256 login, validates single-use state, and persists ServerUrl on callback (P1-2)', async () => {
        const safeStorage = new FakeSafeStorageHost(true);
        const stateStore = new InMemoryDesktopStateStore();
        const nowMs = 1_700_000_000_000;
        const discoveryUrls: string[] = [];
        const tokenPostBodies: string[] = [];

        const adapter = new KeychainAuthAdapter({
            SafeStorage: safeStorage,
            StateStore: stateStore,
            Now: () => nowMs,
            DiscoveryHttpClient: async (url) => {
                discoveryUrls.push(url);
                if (url.includes('entra-fallback.example')) {
                    return { Ok: false, Status: 404, Json: async () => ({}) };
                }
                return {
                    Ok: true,
                    Status: 200,
                    Json: async () => ({
                        authorization_endpoint: 'https://idp.example.com/oauth2/authorize',
                        token_endpoint: 'https://idp.example.com/oauth2/token',
                    }),
                };
            },
            HttpClient: async (url, init) => {
                expect(url).toBe('https://idp.example.com/oauth2/token');
                tokenPostBodies.push(init.Body);
                return {
                    Ok: true,
                    Status: 200,
                    Json: async () => ({
                        access_token: 'exchanged-pkce-token',
                        id_token: 'exchanged-id-token',
                        expires_in: 3600,
                    }),
                };
            },
        });

        const started = await adapter.BeginInteractivePkceLogin({
            ClientId: 'desktop-client-1',
            Issuer: 'https://idp.example.com',
            Provider: 'oidc',
            ServerUrl: 'https://api.northstar.example/graphql',
            Scope: 'openid profile email',
        });

        expect(discoveryUrls).toEqual(['https://idp.example.com/.well-known/openid-configuration']);
        const parsedAuthUrl = new URL(started.AuthorizationUrl);
        expect(parsedAuthUrl.origin + parsedAuthUrl.pathname).toBe('https://idp.example.com/oauth2/authorize');
        expect(parsedAuthUrl.searchParams.get('code_challenge_method')).toBe('S256');
        expect(parsedAuthUrl.searchParams.get('code_challenge')?.length).toBeGreaterThanOrEqual(43);
        const state = parsedAuthUrl.searchParams.get('state');
        expect(state).toBeTruthy();

        // Unknown CSRF state fails closed
        await expect(adapter.HandleAuthCallback({ Code: 'code-1', State: 'wrong-state' })).rejects.toThrow(KeychainAuthError);

        // Valid callback completes exchange, sends code_verifier, and persists ServerUrl in safeStorage
        const session = await adapter.HandleAuthCallback({ Code: 'auth-code-99', State: state! });
        expect(session.AccessToken).toBe('exchanged-pkce-token');
        expect(session.ServerUrl).toBe('https://api.northstar.example/graphql');
        expect(tokenPostBodies[0]).toContain('code=auth-code-99');
        expect(tokenPostBodies[0]).toContain('code_verifier=');

        // Replaying the same state is rejected (single-use)
        await expect(adapter.HandleAuthCallback({ Code: 'auth-code-99', State: state! })).rejects.toThrow(KeychainAuthError);

        // Entra v2.0 issuer falls back cleanly to /oauth2/v2.0/authorize when discovery is unavailable
        const entraStarted = await adapter.BeginInteractivePkceLogin({
            ClientId: 'entra-client',
            Issuer: 'https://entra-fallback.example/tenant-123/v2.0',
            Provider: 'entra',
            ServerUrl: 'https://api.northstar.example/graphql',
        });
        expect(entraStarted.AuthorizationUrl).toContain('https://entra-fallback.example/tenant-123/oauth2/v2.0/authorize?');
        expect(entraStarted.AuthorizationUrl).toContain('code_challenge_method=S256');
    });

    it('isolates OS keychain sessions per workspace partition and binds PKCE callbacks to the initiating workspace scope (C2)', async () => {
        const safeStorage = new FakeSafeStorageHost(true);
        const stateStore = new InMemoryDesktopStateStore();
        let nowMs = 1_700_000_000_000;
        const partitionA = 'persist:ws-aaaa1111';
        const partitionB = 'persist:ws-bbbb2222';

        // Scoped keys must be valid filesystem-safe NodeFsDesktopStateStore keys (no colons or path traversal)
        const keyA = BuildScopedKeychainSessionKey(partitionA);
        const keyB = BuildScopedKeychainSessionKey(partitionB);
        expect(SanitizeKeychainScopeKey(partitionA)).toBe('persist-ws-aaaa1111');
        expect(keyA).toBe('mj-desktop-auth-session.persist-ws-aaaa1111');
        expect(keyA).not.toBe(keyB);
        const fsStore = new NodeFsDesktopStateStore('/tmp/mj-desktop-c2-test');
        expect(() => fsStore.ResolveSafePath(keyA)).not.toThrow();
        expect(() => fsStore.ResolveSafePath(keyB)).not.toThrow();

        const adapter = new KeychainAuthAdapter({
            SafeStorage: safeStorage,
            StateStore: stateStore,
            Now: () => nowMs,
            HttpClient: async () => ({
                Ok: true,
                Status: 200,
                Json: async () => ({
                    access_token: 'pkce-ws-a-token',
                    expires_in: 3600,
                }),
            }),
        });

        // Save under workspace A; workspace B and unscoped legacy key must remain empty
        adapter.SetActiveScope(partitionA);
        await adapter.SaveSession({
            AccessToken: 'tok-workspace-a',
            ExpiresAtEpochMs: nowMs + 3_600_000,
            Provider: 'entra',
            ServerUrl: 'https://api-a.example.com/graphql',
        });
        expect(await adapter.GetSession()).toMatchObject({ AccessToken: 'tok-workspace-a' });
        expect(await adapter.GetSession(partitionB)).toBeNull();
        expect(await adapter.GetSession(null)).toBeNull();

        // Switching active scope to workspace B isolates credentials completely
        adapter.SetActiveScope(partitionB);
        expect(await adapter.IsAuthenticated()).toBe(false);
        expect(await adapter.GetSession()).toBeNull();

        await adapter.SaveSession({
            AccessToken: 'tok-workspace-b',
            ExpiresAtEpochMs: nowMs + 7_200_000,
            Provider: 'auth0',
            ServerUrl: 'https://api-b.example.com/graphql',
        });
        expect(await adapter.GetSession()).toMatchObject({ AccessToken: 'tok-workspace-b' });
        expect(await adapter.GetSession(partitionA)).toMatchObject({ AccessToken: 'tok-workspace-a' });

        // Clearing workspace A removes only workspace A's keychain entry
        await adapter.ClearSession(partitionA);
        expect(await adapter.GetSession(partitionA)).toBeNull();
        expect(await adapter.GetSession(partitionB)).toMatchObject({ AccessToken: 'tok-workspace-b' });

        // PKCE flow initiated in workspace A persists exchanged token strictly into workspace A even if user switches to B mid-flow
        const started = await adapter.BeginInteractivePkceLogin(
            {
                ClientId: 'ws-a-client',
                ServerUrl: 'https://api-a.example.com/graphql',
                Provider: 'entra',
                AuthorizationEndpoint: 'https://idp.example.com/authorize',
                TokenEndpoint: 'https://idp.example.com/token',
            },
            partitionA
        );
        const stateParam = new URL(started.AuthorizationUrl).searchParams.get('state')!;
        adapter.SetActiveScope(partitionB);
        await adapter.HandleAuthCallback({ Code: 'code-a', State: stateParam });
        expect(await adapter.GetSession(partitionA)).toMatchObject({ AccessToken: 'pkce-ws-a-token' });
        expect(await adapter.GetSession(partitionB)).toMatchObject({ AccessToken: 'tok-workspace-b' });

        // Expiring workspace A auto-clears only workspace A, leaving workspace B intact
        nowMs += 3_600_001;
        expect(await adapter.GetSession(partitionA)).toBeNull();
        expect(await adapter.GetSession(partitionB)).toMatchObject({ AccessToken: 'tok-workspace-b' });
    });
});
