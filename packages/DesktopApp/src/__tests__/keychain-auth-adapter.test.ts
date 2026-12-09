import { describe, expect, it } from 'vitest';
import {
    CreatePkcePair,
    EncodeBase64Url,
    KeychainAuthAdapter,
    KeychainAuthError,
    type ShellAuthSession,
} from '../adapters/keychain-auth-adapter.js';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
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
});
