/**
 * Security unit tests for hardened Turnstile verification, signed-timestamp honeypot
 * anti-replay/tamper checks, and scope-confined public session tokens without SystemUser fallback.
 */
import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { describe, it, expect, vi } from 'vitest';
import { UserInfo, type RoleInfo } from '@memberjunction/core';
import {
    AssertNonSystemPublicPrincipal,
    CreateHoneypotChallenge,
    DoesTurnstileHostnameMatch,
    InMemoryHoneypotReplayStore,
    PUBLIC_ANONYMOUS_USER_ID,
    PublicEdgeGuard,
    PublicSessionTokenService,
    TurnstileVerifier,
    VerifyHoneypot,
    type HoneypotReplayStore,
    type ResolvedPublicEndpoint,
    type TurnstileFetchFn,
} from '../../publicEdge/index.js';
import { MagicLinkKeyManager } from '../../auth/magicLink/MagicLinkKeys.js';

const { privateKey: TEST_PRIVATE_PEM, publicKey: TEST_PUBLIC_PEM } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const HONEYPOT_SECRET = 'test-hmac-secret-key-for-public-edge-honeypot-32bytes';
const NOW_MS = 1_700_000_000_000;

function makeEndpoint(overrides: Partial<ResolvedPublicEndpoint> = {}): ResolvedPublicEndpoint {
    return {
        ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        PublicKey: 'pk_live_sec_001',
        Slug: 'sec-form',
        ResourceType: 'Form',
        ResourceTypeDetails: null,
        ResourceEntityID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        ResourceRecordID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
        Status: 'Active',
        AllowAnyOrigin: false,
        AllowedOrigins: ['https://forms.example.com'],
        AllowedFrameDomains: ['https://forms.example.com'],
        RequireTurnstile: true,
        Configuration: {
            Honeypot: { Enabled: true, FieldName: '_hp_company', MinFillDurationMs: 1_500 },
        },
        ...overrides,
    };
}

function makeFakeUser(id: string, type: UserInfo['Type'], email: string): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Type: type,
        Email: email,
        Name: email,
        IsActive: true,
        UserRoles: [],
    });
}

describe('TurnstileVerifier', () => {
    it('forwards remoteip in URLSearchParams and rejects hostname mismatches against expectedHostnames', async () => {
        const capturedBodies: string[] = [];
        const fetchMock: TurnstileFetchFn = vi.fn(async (_url, init) => {
            capturedBodies.push(init?.body ?? '');
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    hostname: 'attacker.evil.com',
                    challenge_ts: new Date(NOW_MS - 10_000).toISOString(),
                    action: 'submit_form',
                }),
            };
        });

        const verifier = new TurnstileVerifier({
            SecretKey: 'cf-secret-123',
            FetchFn: fetchMock,
        });

        const rejected = await verifier.Verify({
            Token: 'turnstile-tok-xyz',
            RemoteIp: '198.51.100.25',
            ExpectedHostnames: ['https://forms.example.com', 'portal.example.org'],
            NowMs: NOW_MS,
        });

        expect(capturedBodies).toHaveLength(1);
        const sentParams = JSON.parse(capturedBodies[0]) as Record<string, string>;
        expect(sentParams.secret).toBe('cf-secret-123');
        expect(sentParams.response).toBe('turnstile-tok-xyz');
        expect(sentParams.remoteip).toBe('198.51.100.25');

        expect(rejected.Valid).toBe(false);
        expect(rejected.ErrorCode).toBe('hostname_mismatch');
    });

    it('accepts valid wildcard/exact expectedHostnames and fails closed on upstream network failure', async () => {
        expect(DoesTurnstileHostnameMatch('sub.partner.example.com', ['*.partner.example.com'])).toBe(true);
        expect(DoesTurnstileHostnameMatch('sub.partner.example.com', ['https://*.partner.example.com'])).toBe(true);
        expect(DoesTurnstileHostnameMatch('partner.example.com', ['*.partner.example.com'])).toBe(false);

        const okFetch: TurnstileFetchFn = async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                hostname: 'forms.example.com',
                action: 'lead_capture',
                challenge_ts: new Date(NOW_MS - 5_000).toISOString(),
            }),
        });
        const okVerifier = new TurnstileVerifier({ SecretKey: 'cf-secret-123', FetchFn: okFetch });
        const valid = await okVerifier.Verify({
            Token: 'valid-token',
            RemoteIp: '198.51.100.25',
            ExpectedHostnames: ['forms.example.com'],
            ExpectedAction: 'lead_capture',
            NowMs: NOW_MS,
        });
        expect(valid.Valid).toBe(true);
        expect(valid.Hostname).toBe('forms.example.com');

        const failingVerifier = new TurnstileVerifier({
            SecretKey: 'cf-secret-123',
            FetchFn: async () => {
                throw new Error('ECONNREFUSED');
            },
        });
        const unavailable = await failingVerifier.Verify({ Token: 'any', RemoteIp: '1.2.3.4' });
        expect(unavailable.Valid).toBe(false);
        expect(unavailable.ErrorCode).toBe('verification_unavailable');
    });
});

describe('VerifyHoneypot (signed timestamp + trap + anti-replay)', () => {
    it('accepts untouched trap field with authentic timestamp past MinFillDurationMs', async () => {
        const challenge = CreateHoneypotChallenge({
            Secret: HONEYPOT_SECRET,
            NowMs: NOW_MS,
            EndpointKey: 'pk_live_sec_001',
            FieldName: '_hp_company',
        });

        const seen = new Set<string>();
        const replayStore: HoneypotReplayStore = {
            TryConsume: (nonce) => {
                if (seen.has(nonce)) {
                    return false;
                }
                seen.add(nonce);
                return true;
            },
        };

        const valid = await VerifyHoneypot(
            { TrapValue: '', TimestampToken: challenge.TimestampToken, EndpointKey: 'pk_live_sec_001' },
            {
                Secret: HONEYPOT_SECRET,
                MinFillDurationMs: 1_500,
                NowMs: NOW_MS + 3_000,
                ExpectedEndpointKey: 'pk_live_sec_001',
                ReplayStore: replayStore,
            },
        );
        expect(valid.Valid).toBe(true);

        // Replaying the exact same signed honeypot token is rejected
        const replayed = await VerifyHoneypot(
            { TrapValue: '', TimestampToken: challenge.TimestampToken, EndpointKey: 'pk_live_sec_001' },
            {
                Secret: HONEYPOT_SECRET,
                MinFillDurationMs: 1_500,
                NowMs: NOW_MS + 4_000,
                ExpectedEndpointKey: 'pk_live_sec_001',
                ReplayStore: replayStore,
            },
        );
        expect(replayed.Valid).toBe(false);
        expect(replayed.Reason).toBe('replayed_token');
    });

    it('rejects filled traps, tampered signatures, instant bot posts, future timestamps, and expired tokens', async () => {
        const challenge = CreateHoneypotChallenge({
            Secret: HONEYPOT_SECRET,
            NowMs: NOW_MS,
            EndpointKey: 'pk_live_sec_001',
        });

        const filled = await VerifyHoneypot(
            { TrapValue: 'Acme Bot Corp', TimestampToken: challenge.TimestampToken },
            { Secret: HONEYPOT_SECRET, ExpectedEndpointKey: 'pk_live_sec_001', NowMs: NOW_MS + 5_000 },
        );
        expect(filled).toEqual({ Valid: false, Reason: 'trap_filled' });

        // Tamper signature byte
        const tamperedToken = `${challenge.TimestampToken.slice(0, -1)}${challenge.TimestampToken.endsWith('a') ? 'b' : 'a'}`;
        const tampered = await VerifyHoneypot(
            { TrapValue: '', TimestampToken: tamperedToken },
            { Secret: HONEYPOT_SECRET, ExpectedEndpointKey: 'pk_live_sec_001', NowMs: NOW_MS + 5_000 },
        );
        expect(tampered).toEqual({ Valid: false, Reason: 'invalid_signature' });

        // Cross-endpoint challenge token swap is rejected
        const wrongEndpoint = await VerifyHoneypot(
            { TrapValue: '', TimestampToken: challenge.TimestampToken },
            { Secret: HONEYPOT_SECRET, ExpectedEndpointKey: 'pk_live_other', NowMs: NOW_MS + 5_000 },
        );
        expect(wrongEndpoint).toMatchObject({ Valid: false, Reason: 'endpoint_mismatch' });

        // Submitted too fast (bot fills form in 150ms < 1500ms)
        const tooFast = await VerifyHoneypot(
            { TrapValue: '', TimestampToken: challenge.TimestampToken },
            { Secret: HONEYPOT_SECRET, ExpectedEndpointKey: 'pk_live_sec_001', MinFillDurationMs: 1_500, NowMs: NOW_MS + 150 },
        );
        expect(tooFast).toMatchObject({ Valid: false, Reason: 'submitted_too_fast' });

        // Future timestamp beyond skew tolerance
        const future = await VerifyHoneypot(
            { TrapValue: '', TimestampToken: challenge.TimestampToken },
            { Secret: HONEYPOT_SECRET, ExpectedEndpointKey: 'pk_live_sec_001', NowMs: NOW_MS - 30_000 },
        );
        expect(future).toMatchObject({ Valid: false, Reason: 'future_timestamp' });

        // Expired token past MaxAgeMs
        const expired = await VerifyHoneypot(
            { TrapValue: '', TimestampToken: challenge.TimestampToken },
            { Secret: HONEYPOT_SECRET, ExpectedEndpointKey: 'pk_live_sec_001', MaxAgeMs: 60_000, NowMs: NOW_MS + 120_000 },
        );
        expect(expired).toMatchObject({ Valid: false, Reason: 'expired_token' });
    });

    it('Finding 5: rejects unbound honeypot tokens when ExpectedEndpointKey is specified and bounds InMemoryHoneypotReplayStore', async () => {
        const unboundChallenge = CreateHoneypotChallenge({
            Secret: HONEYPOT_SECRET,
            NowMs: NOW_MS,
        });

        const unboundRejected = await VerifyHoneypot(
            { TrapValue: '', TimestampToken: unboundChallenge.TimestampToken },
            { Secret: HONEYPOT_SECRET, ExpectedEndpointKey: 'pk_live_sec_001', NowMs: NOW_MS + 5_000 },
        );
        expect(unboundRejected).toMatchObject({ Valid: false, Reason: 'endpoint_mismatch' });

        // Bounded InMemoryHoneypotReplayStore rejects replay within TTL and evicts expired/oldest entries
        const store = new InMemoryHoneypotReplayStore({ MaxEntries: 3 });
        expect(store.TryConsume('n1', 10_000, NOW_MS)).toBe(true);
        expect(store.TryConsume('n1', 10_000, NOW_MS + 1_000)).toBe(false);
        expect(store.TryConsume('n2', 10_000, NOW_MS + 1_000)).toBe(true);
        expect(store.TryConsume('n3', 10_000, NOW_MS + 1_000)).toBe(true);
        expect(store.TryConsume('n4', 10_000, NOW_MS + 1_000)).toBe(true);
        expect(store.Size).toBeLessThanOrEqual(3);
        // After expiry, same nonce can be pruned and store stays clean
        expect(store.TryConsume('n5', 10_000, NOW_MS + 20_000)).toBe(true);
        expect(store.Size).toBe(1);
    });
});

describe('PublicSessionTokenService & PublicEdgeGuard integration', () => {
    it('mints and verifies scope-confined tokens and rejects endpoint mismatches, privileged roles/scopes, and forged signatures', () => {
        const service = new PublicSessionTokenService({
            PrivateKeyPem: TEST_PRIVATE_PEM,
            PublicKeyPem: TEST_PUBLIC_PEM,
            DefaultRoleName: 'Public Guest',
            DefaultApplicationId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
        });

        const endpoint = makeEndpoint();
        const minted = service.MintPublicSession({
            Endpoint: endpoint,
            AllowedScopes: ['public:submit'],
            VisitorKey: 'vis_001',
        });

        expect(minted.Success).toBe(true);
        expect(minted.Token).toBeDefined();

        const verified = service.VerifyPublicSession(minted.Token, {
            ExpectedEndpointKey: 'pk_live_sec_001',
            ExpectedResourceId: endpoint.ResourceRecordID,
            RequiredScope: 'public:submit',
        });
        expect(verified).not.toBeNull();
        expect(verified?.mj_endpoint_key).toBe('pk_live_sec_001');
        expect(verified?.mj_visitor_key).toBe('vis_001');

        // Rejects cross-endpoint token reuse
        expect(
            service.VerifyPublicSession(minted.Token, { ExpectedEndpointKey: 'pk_live_other' }),
        ).toBeNull();

        // Rejects privileged roles or wildcards at mint time
        expect(service.MintPublicSession({ Endpoint: endpoint, RoleName: 'Owner' }).Success).toBe(false);
        expect(service.MintPublicSession({ Endpoint: endpoint, AllowedScopes: ['*'] }).Success).toBe(false);

        // Rejects forged JWT claiming mj_public_session without valid signature
        const { privateKey: ROGUE_PEM } = generateKeyPairSync('rsa', {
            modulusLength: 2048,
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
            publicKeyEncoding: { type: 'spki', format: 'pem' },
        });
        const forgedJwt = jwt.sign(
            { ...verified, mj_allowed_scopes: ['public:submit'] },
            ROGUE_PEM,
            { algorithm: 'RS256' },
        );
        expect(service.VerifyPublicSession(forgedJwt)).toBeNull();
    });

    it('resolves ONLY the Anonymous principal and refuses any SystemUser fallback', () => {
        const systemUser = makeFakeUser('ECAFCCEC-6A37-EF11-86D4-000D3A4E707E', 'Owner', 'system@local');
        expect(() => AssertNonSystemPublicPrincipal(systemUser)).toThrow(/privileged principal/i);
        expect(() => AssertNonSystemPublicPrincipal(null)).toThrow(/SystemUser fallback is forbidden/i);

        const service = new PublicSessionTokenService({
            PrivateKeyPem: TEST_PRIVATE_PEM,
            PublicKeyPem: TEST_PUBLIC_PEM,
        });
        const endpoint = makeEndpoint();
        const minted = service.MintPublicSession({ Endpoint: endpoint, AllowedScopes: ['public:submit'] });
        const claims = service.VerifyPublicSession(minted.Token)!;

        // When only SystemUser exists in cache (no Anonymous principal), fails closed returning null
        const deniedPrincipal = service.ResolveScopedPrincipal(claims, {
            Users: [systemUser],
        });
        expect(deniedPrincipal).toBeNull();

        const anonUser = makeFakeUser(PUBLIC_ANONYMOUS_USER_ID, 'User', 'anonymous@magic-link.local');
        const guestRole = { ID: '99999999-9999-9999-9999-999999999999', Name: 'Public Guest' } as RoleInfo;
        const resolved = service.ResolveScopedPrincipal(claims, {
            Users: [systemUser, anonUser],
            Roles: [guestRole],
        });
        expect(resolved).not.toBeNull();
        expect(resolved?.ID).toBe(PUBLIC_ANONYMOUS_USER_ID);
        expect(resolved?.UserRoles.map((r) => r.Role)).toEqual(['Public Guest']);
    });

    it('PublicEdgeGuard enforces Turnstile + Honeypot together on write routes', async () => {
        const turnstile = new TurnstileVerifier({
            SecretKey: 'cf-secret',
            FetchFn: async () => ({
                ok: true,
                status: 200,
                json: async () => ({ success: true, hostname: 'forms.example.com' }),
            }),
        });
        const guard = new PublicEdgeGuard({
            TurnstileVerifier: turnstile,
            HoneypotSecret: HONEYPOT_SECRET,
        });

        const endpoint = makeEndpoint();
        const hpChallenge = CreateHoneypotChallenge({
            Secret: HONEYPOT_SECRET,
            NowMs: NOW_MS,
            EndpointKey: endpoint.PublicKey,
            FieldName: '_hp_company',
        });

        // Missing turnstile token fails closed
        const missingTs = await guard.EvaluateRequest(
            {
                method: 'POST',
                headers: { origin: 'https://forms.example.com' },
                socket: { remoteAddress: '203.0.113.10' },
                body: { _hp_company: '', _mj_hp_ts: hpChallenge.TimestampToken },
            },
            { Endpoint: endpoint, NowMs: NOW_MS + 3_000 },
        );
        expect(missingTs.Allowed).toBe(false);
        expect(missingTs.ErrorCode).toBe('turnstile_failed');

        // Valid Turnstile + valid honeypot passes both checks
        const admitted = await guard.EvaluateRequest(
            {
                method: 'POST',
                headers: { origin: 'https://forms.example.com' },
                socket: { remoteAddress: '203.0.113.10' },
                body: {
                    'cf-turnstile-response': 'cf-ok',
                    _hp_company: '',
                    _mj_hp_ts: hpChallenge.TimestampToken,
                },
            },
            { Endpoint: endpoint, NowMs: NOW_MS + 3_000 },
        );
        expect(admitted.Allowed).toBe(true);
        expect(admitted.StatusCode).toBe(200);

        // Finding 5: Default in-memory replay store blocks reusing the exact same TimestampToken
        const replayed = await guard.EvaluateRequest(
            {
                method: 'POST',
                headers: { origin: 'https://forms.example.com' },
                socket: { remoteAddress: '203.0.113.10' },
                body: {
                    'cf-turnstile-response': 'cf-ok',
                    _hp_company: '',
                    _mj_hp_ts: hpChallenge.TimestampToken,
                },
            },
            { Endpoint: endpoint, NowMs: NOW_MS + 4_000 },
        );
        expect(replayed.Allowed).toBe(false);
        expect(replayed.StatusCode).toBe(403);
        expect(replayed.ErrorCode).toBe('honeypot_failed');

        // Finding 5: Trap filled in body[fieldName] OR body.Payload[fieldName] trips even when body.Honeypot.Value is empty
        const hpChallenge2 = CreateHoneypotChallenge({
            Secret: HONEYPOT_SECRET,
            NowMs: NOW_MS,
            EndpointKey: endpoint.PublicKey,
            FieldName: '_hp_company',
        });
        const topLevelTrap = await guard.EvaluateRequest(
            {
                method: 'POST',
                headers: { origin: 'https://forms.example.com' },
                socket: { remoteAddress: '203.0.113.11' },
                body: {
                    'cf-turnstile-response': 'cf-ok',
                    Honeypot: { Value: '', TimestampToken: hpChallenge2.TimestampToken },
                    _hp_company: 'bot-filled-top-level',
                },
            },
            { Endpoint: endpoint, NowMs: NOW_MS + 3_000 },
        );
        expect(topLevelTrap.Allowed).toBe(false);
        expect(topLevelTrap.ErrorCode).toBe('honeypot_failed');

        const payloadTrap = await guard.EvaluateRequest(
            {
                method: 'POST',
                headers: { origin: 'https://forms.example.com' },
                socket: { remoteAddress: '203.0.113.12' },
                body: {
                    'cf-turnstile-response': 'cf-ok',
                    Honeypot: { Value: '', TimestampToken: hpChallenge2.TimestampToken },
                    Payload: { _hp_company: 'bot-filled-nested-payload' },
                },
            },
            { Endpoint: endpoint, NowMs: NOW_MS + 3_000 },
        );
        expect(payloadTrap.Allowed).toBe(false);
        expect(payloadTrap.ErrorCode).toBe('honeypot_failed');
    });

    it('Finding 6: enforces explicit safe public role allowlist, fails closed on missing metadata role, compares resource IDs with UUIDsEqual, and blocks ephemeral RSA keys in production', () => {
        const service = new PublicSessionTokenService({
            PrivateKeyPem: TEST_PRIVATE_PEM,
            PublicKeyPem: TEST_PUBLIC_PEM,
        });
        const endpoint = makeEndpoint({
            ResourceRecordID: 'CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC',
        });

        // Rejects UI, Developer, Administrator, and unlisted custom roles
        expect(service.MintPublicSession({ Endpoint: endpoint, RoleName: 'UI' }).Success).toBe(false);
        expect(service.MintPublicSession({ Endpoint: endpoint, RoleName: 'Developer' }).Success).toBe(false);
        expect(service.MintPublicSession({ Endpoint: endpoint, RoleName: 'Administrator' }).Success).toBe(false);
        expect(service.MintPublicSession({ Endpoint: endpoint, RoleName: 'Custom Internal Role' }).Success).toBe(false);

        // Even explicit AllowedPublicRoleNames cannot unlock hardcoded privileged roles
        const misconfigured = new PublicSessionTokenService({
            PrivateKeyPem: TEST_PRIVATE_PEM,
            PublicKeyPem: TEST_PUBLIC_PEM,
            AllowedPublicRoleNames: ['Owner', 'Administrator', 'Custom Public Guest'],
        });
        expect(misconfigured.MintPublicSession({ Endpoint: endpoint, RoleName: 'Owner' }).Success).toBe(false);
        expect(misconfigured.MintPublicSession({ Endpoint: endpoint, RoleName: 'Administrator' }).Success).toBe(false);
        expect(misconfigured.MintPublicSession({ Endpoint: endpoint, RoleName: 'Custom Public Guest' }).Success).toBe(true);

        // UUIDsEqual matches uppercase vs lowercase ExpectedResourceId cleanly
        const minted = service.MintPublicSession({ Endpoint: endpoint, AllowedScopes: ['public:submit'] });
        expect(minted.Success).toBe(true);
        const verifiedCaseInsensitive = service.VerifyPublicSession(minted.Token, {
            ExpectedEndpointKey: endpoint.PublicKey,
            ExpectedResourceId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
            RequiredScope: 'public:submit',
        });
        expect(verifiedCaseInsensitive).not.toBeNull();

        // ResolveScopedPrincipal fails closed (returns null) when requested role does not exist in metadata
        const anonUser = makeFakeUser(PUBLIC_ANONYMOUS_USER_ID, 'User', 'anonymous@magic-link.local');
        const missingRolePrincipal = service.ResolveScopedPrincipal(verifiedCaseInsensitive!, {
            Users: [anonUser],
            Roles: [],
        });
        expect(missingRolePrincipal).toBeNull();

        // Explicit safe fallback role resolves ONLY when verified allowlisted and present in metadata
        const externalGuestRole = { ID: '88888888-8888-8888-8888-888888888888', Name: 'External Guest' } as RoleInfo;
        const fallbackPrincipal = service.ResolveScopedPrincipal(verifiedCaseInsensitive!, {
            Users: [anonUser],
            Roles: [externalGuestRole],
            FallbackRoleName: 'External Guest',
        });
        expect(fallbackPrincipal).not.toBeNull();
        expect(fallbackPrincipal?.UserRoles.map((r) => r.Role)).toEqual(['External Guest']);

        // Production RSA key guard refuses ephemeral MagicLinkKeyManager keypair when NODE_ENV=production
        MagicLinkKeyManager.Instance.Initialize(undefined, {});
        const prodService = new PublicSessionTokenService({
            Env: { NODE_ENV: 'production' },
        });
        expect(() => prodService.MintPublicSession({ Endpoint: endpoint, AllowedScopes: ['public:submit'] })).toThrow(
            /ephemeral RSA signing key in production/i,
        );
    });
});
