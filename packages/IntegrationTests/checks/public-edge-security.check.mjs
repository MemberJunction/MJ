import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { PUBLIC_EDGE_WORLD } from '../world/public-edge-world.mjs';
import { RunView, SetProvider, UserInfo } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '../../PostgreSQLDataProvider/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '../../SQLServerDataProvider/dist/index.js';
import { NormalizePublicRateLimitPolicy, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import {
    AssertNonSystemPublicPrincipal,
    CreateHoneypotChallenge,
    MINTABLE_KINDS,
    MagicLinkKeyManager,
    MagicLinkService,
    PUBLIC_ANONYMOUS_USER_ID,
    PublicClientIdentityResolver,
    PublicEdgeGuard,
    PublicEndpointResolver,
    PublicSessionTokenService,
    RedisPublicRateLimiter,
    TurnstileVerifier,
} from '../../MJServer/dist/index.js';

const require = createRequire(import.meta.url);

export async function runPublicEdgeSecurityCheck(provider) {
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const honeypotSecret = 'integration-public-edge-honeypot-secret-2026';
    const baseNowMs = 1_750_000_000_000;

    // 1. Cross-stack DTO normalization from @memberjunction/global -> @memberjunction/server
    const policy = NormalizePublicRateLimitPolicy({ MaxRequests: 2, WindowMs: 60_000, BurstMax: 2 });
    assert.equal(policy.MaxRequests, 2);
    assert.equal(policy.WindowMs, 60_000);
    recordAssertion('global-dto-policy-normalization');

    // 2. Endpoint resolver loading from provider via PublicEndpointResolver
    const ownerSpec = PUBLIC_EDGE_WORLD.users[0];
    const ownerUser = new UserInfo(null, {
        ID: ownerSpec.ID,
        Name: ownerSpec.Name,
        Email: ownerSpec.Email,
        Type: ownerSpec.Type,
        IsActive: true,
        UserRoles: ownerSpec.UserRoles,
    });
    const endpointResolver = new PublicEndpointResolver({
        ContextUserForLookup: ownerSpec.Email,
        CacheTtlMs: 5_000,
    });

    // 3. Redis Lua ZSET + automatic in-memory fallback when Redis throws
    let redisOnline = true;
    const zsetMap = new Map();
    const simulatedRedis = {
        status: 'ready',
        async eval(_script, _numkeys, key, nowArg, winArg, limitArg, memberArg, burstMaxArg, burstWinArg) {
            if (!redisOnline) {
                throw new Error('ECONNRESET simulated redis outage');
            }
            const now = Number(nowArg);
            const win = Number(winArg);
            const limit = Number(limitArg);
            const burstMax = Number(burstMaxArg ?? 0);
            const burstWin = Number(burstWinArg ?? 0);
            const list = (zsetMap.get(key) ?? []).filter((entry) => entry.score > now - win);
            zsetMap.set(key, list);
            if (list.length >= limit) {
                return [0, 0, (list[0]?.score ?? now) + win, list.length];
            }
            if (burstMax > 0 && burstWin > 0) {
                const recent = list.filter((e) => e.score > now - burstWin).length;
                if (recent >= burstMax) {
                    return [0, 0, now + burstWin, list.length];
                }
            }
            list.push({ score: now, member: memberArg });
            list.sort((a, b) => a.score - b.score);
            return [1, Math.max(0, limit - list.length), list[0].score + win, list.length];
        },
    };
    const rateLimiter = new RedisPublicRateLimiter({ Client: simulatedRedis });

    // 4. Turnstile verifier (checks remoteip + hostname spoofing rejection)
    const capturedTurnstileCalls = [];
    const turnstileVerifier = new TurnstileVerifier({
        SecretKey: 'cf-integration-secret',
        FetchFn: async (_url, init) => {
            const params = JSON.parse(init?.body ?? '{}');
            const token = params.response;
            capturedTurnstileCalls.push({
                remoteip: params.remoteip,
                token,
            });
            if (token === 'spoofed-hostname-token') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ success: true, hostname: 'attacker-phish.evil.com' }),
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({ success: true, hostname: 'partner-portal.meridian.example' }),
            };
        },
    });

    // 5. Scoped PublicSessionTokenService (must resolve strictly Anonymous and forbid SystemUser)
    const sessionTokenService = new PublicSessionTokenService({
        PrivateKeyPem: privateKey,
        PublicKeyPem: publicKey,
        DefaultRoleName: 'External Guest',
        DefaultApplicationId: PUBLIC_EDGE_WORLD.applications[0].ID,
    });

    // Single-use honeypot replay store
    const consumedNonces = new Set();
    const replayStore = {
        TryConsume(nonce) {
            if (consumedNonces.has(nonce)) return false;
            consumedNonces.add(nonce);
            return true;
        },
    };

    const guard = new PublicEdgeGuard({
        EndpointResolver: endpointResolver,
        RateLimiter: rateLimiter,
        IdentityResolver: new PublicClientIdentityResolver({
            TrustedProxyCIDRs: ['10.0.0.0/8'],
            TrustedProxyCount: 1,
        }),
        TurnstileVerifier: turnstileVerifier,
        SessionTokenService: sessionTokenService,
        HoneypotSecret: honeypotSecret,
        HoneypotReplayStore: replayStore,
    });

    // 6. Fail-closed CORS when AllowAnyOrigin=false and AllowedOrigins=[]
    const closedCorsRes = await guard.EvaluateRequest(
        {
            method: 'POST',
            headers: {
                'x-mj-public-key': 'pk_live_strict_closed',
                origin: 'https://untrusted.example.com',
                'user-agent': 'Mozilla/5.0 Chrome/121.0.0.0',
            },
            socket: { remoteAddress: '198.51.100.55' },
            body: {},
        },
        { Provider: provider, NowMs: baseNowMs },
    );
    assert.equal(closedCorsRes.Allowed, false);
    assert.equal(closedCorsRes.StatusCode, 403);
    assert.equal(closedCorsRes.ErrorCode, 'cors_origin_denied');
    assert.equal(closedCorsRes.Headers['Content-Security-Policy'], "frame-ancestors 'none'");
    recordAssertion('fail-closed-cors-and-frame-ancestors-none');

    // 7. Turnstile hostname spoofing rejected even when Cloudflare reports success: true
    const hpValidForSpoof = CreateHoneypotChallenge({
        Secret: honeypotSecret,
        NowMs: baseNowMs,
        EndpointKey: 'pk_live_hardened_embed',
        FieldName: '_mj_hp_trap',
    });
    const spoofedTurnstileRes = await guard.EvaluateRequest(
        {
            method: 'POST',
            headers: {
                'x-mj-public-key': 'pk_live_hardened_embed',
                origin: 'https://partner-portal.meridian.example',
                'x-forwarded-for': '8.8.8.8, 198.51.100.88, 10.2.3.4',
                'user-agent': 'Mozilla/5.0 Chrome/121.0.0.0',
            },
            socket: { remoteAddress: '10.2.3.99' },
            body: {
                'cf-turnstile-response': 'spoofed-hostname-token',
                _mj_hp_trap: '',
                _mj_hp_ts: hpValidForSpoof.TimestampToken,
            },
        },
        { Provider: provider, NowMs: baseNowMs + 3_000 },
    );
    assert.equal(spoofedTurnstileRes.Allowed, false);
    assert.equal(spoofedTurnstileRes.StatusCode, 403);
    assert.equal(spoofedTurnstileRes.ErrorCode, 'turnstile_failed');
    assert.equal(capturedTurnstileCalls[0]?.remoteip, '198.51.100.88');
    assert.equal(
        spoofedTurnstileRes.Headers['Content-Security-Policy'],
        'frame-ancestors https://partner-portal.meridian.example https://*.partner.example',
    );
    recordAssertion('turnstile-hostname-spoofing-rejected-with-remoteip');

    // 8. Honeypot replay protection rejects second use of same signed timestamp challenge
    const hpOneTime = CreateHoneypotChallenge({
        Secret: honeypotSecret,
        NowMs: baseNowMs,
        EndpointKey: 'pk_live_hardened_embed',
        FieldName: '_mj_hp_trap',
    });
    // First submission (count 2 in window after spoofed request consumed slot 1) succeeds cleanly via Redis ZSET
    const admittedRes = await guard.EvaluateRequest(
        {
            method: 'POST',
            headers: {
                'x-mj-public-key': 'pk_live_hardened_embed',
                origin: 'https://partner-portal.meridian.example',
                'x-forwarded-for': '198.51.100.88, 10.2.3.4',
                'user-agent': 'Mozilla/5.0 Chrome/121.0.0.0',
            },
            socket: { remoteAddress: '10.2.3.99' },
            body: {
                'cf-turnstile-response': 'legit-token',
                _mj_hp_trap: '',
                _mj_hp_ts: hpOneTime.TimestampToken,
            },
        },
        { Provider: provider, NowMs: baseNowMs + 5_000 },
    );
    assert.equal(admittedRes.Allowed, true);
    assert.equal(admittedRes.RateLimitDecision?.Backend, 'redis');
    assert.equal(admittedRes.Headers['Access-Control-Allow-Origin'], 'https://partner-portal.meridian.example');

    // Reset limiter to verify honeypot replay guard independently (without 429 masking 403)
    const freshKeyGuard = new PublicEdgeGuard({
        EndpointResolver: endpointResolver,
        RateLimiter: rateLimiter,
        TurnstileVerifier: turnstileVerifier,
        HoneypotSecret: honeypotSecret,
        HoneypotReplayStore: replayStore,
    });
    const replayedHpRes = await freshKeyGuard.EvaluateRequest(
        {
            method: 'POST',
            headers: {
                'x-mj-public-key': 'pk_live_hardened_embed',
                origin: 'https://app.partner.example',
                'user-agent': 'Mozilla/5.0 Chrome/121.0.0.0',
            },
            socket: { remoteAddress: '198.51.100.90' },
            body: {
                'cf-turnstile-response': 'legit-token',
                _mj_hp_trap: '',
                _mj_hp_ts: hpOneTime.TimestampToken,
            },
        },
        { Provider: provider, NowMs: baseNowMs + 6_000 },
    );
    assert.equal(replayedHpRes.Allowed, false);
    assert.equal(replayedHpRes.StatusCode, 403);
    assert.equal(replayedHpRes.ErrorCode, 'honeypot_failed');
    recordAssertion('honeypot-replay-rejected');

    // 9. Rate-limit 429 enforcement + Redis failure automatic degradation to InMemoryPublicRateLimiter
    const limitedRes = await guard.EvaluateRequest(
        {
            method: 'POST',
            headers: {
                'x-mj-public-key': 'pk_live_hardened_embed',
                origin: 'https://partner-portal.meridian.example',
                'x-forwarded-for': '198.51.100.88, 10.2.3.4',
                'user-agent': 'Mozilla/5.0 Chrome/121.0.0.0',
            },
            socket: { remoteAddress: '10.2.3.99' },
            body: {},
        },
        { Provider: provider, NowMs: baseNowMs + 7_000 },
    );
    assert.equal(limitedRes.Allowed, false);
    assert.equal(limitedRes.StatusCode, 429);
    assert.equal(limitedRes.ErrorCode, 'rate_limited');
    recordAssertion('redis-lua-rate-limit-429-enforced');

    // Simulate Redis outage -> in-memory fallback must keep enforcing on new IP without throwing
    redisOnline = false;
    const hpFallback1 = CreateHoneypotChallenge({ Secret: honeypotSecret, NowMs: baseNowMs, EndpointKey: 'pk_live_hardened_embed' });
    const fb1 = await guard.EvaluateRequest(
        {
            method: 'POST',
            headers: {
                'x-mj-public-key': 'pk_live_hardened_embed',
                origin: 'https://app.partner.example',
                'user-agent': 'Mozilla/5.0 Chrome/121.0.0.0',
            },
            socket: { remoteAddress: '203.0.113.200' },
            body: { 'cf-turnstile-response': 'legit-token', _mj_hp_trap: '', _mj_hp_ts: hpFallback1.TimestampToken },
        },
        { Provider: provider, NowMs: baseNowMs + 10_000 },
    );
    assert.equal(fb1.Allowed, true, fb1.ErrorMessage);
    assert.equal(fb1.RateLimitDecision?.Backend, 'memory');

    const hpFallback2 = CreateHoneypotChallenge({ Secret: honeypotSecret, NowMs: baseNowMs, EndpointKey: 'pk_live_hardened_embed' });
    const fb2 = await guard.EvaluateRequest(
        {
            method: 'POST',
            headers: {
                'x-mj-public-key': 'pk_live_hardened_embed',
                origin: 'https://app.partner.example',
                'user-agent': 'Mozilla/5.0 Chrome/121.0.0.0',
            },
            socket: { remoteAddress: '203.0.113.200' },
            body: { 'cf-turnstile-response': 'legit-token', _mj_hp_trap: '', _mj_hp_ts: hpFallback2.TimestampToken },
        },
        { Provider: provider, NowMs: baseNowMs + 10_200 },
    );
    assert.equal(fb2.Allowed, true, fb2.ErrorMessage);
    assert.equal(fb2.RateLimitDecision?.Backend, 'memory');

    const fb3 = await guard.EvaluateRequest(
        {
            method: 'POST',
            headers: {
                'x-mj-public-key': 'pk_live_hardened_embed',
                origin: 'https://app.partner.example',
                'user-agent': 'Mozilla/5.0 Chrome/121.0.0.0',
            },
            socket: { remoteAddress: '203.0.113.200' },
            body: {},
        },
        { Provider: provider, NowMs: baseNowMs + 10_500 },
    );
    assert.equal(fb3.Allowed, false);
    assert.equal(fb3.StatusCode, 429);
    assert.equal(fb3.ErrorCode, 'rate_limited');
    recordAssertion('redis-outage-falls-back-to-in-memory-without-dropping-enforcement');

    // 10. Scoped public session token & strict Anonymous principal (zero SystemUser fallback)
    const hardenedEndpoint = await endpointResolver.ResolveByPublicKey('pk_live_hardened_embed', { Provider: provider });
    assert.ok(hardenedEndpoint);
    const mintedSession = sessionTokenService.MintPublicSession({
        Endpoint: hardenedEndpoint,
        AllowedScopes: ['public:submit'],
        VisitorKey: 'vis_integration_001',
    });
    assert.equal(mintedSession.Success, true);
    const verifiedClaims = sessionTokenService.VerifyPublicSession(mintedSession.Token, {
        ExpectedEndpointKey: 'pk_live_hardened_embed',
        RequiredScope: 'public:submit',
    });
    assert.ok(verifiedClaims);
    const resolvedAnon = sessionTokenService.ResolveScopedPrincipal(verifiedClaims, {
        Users: PUBLIC_EDGE_WORLD.users.map((u) => new UserInfo(null, u)),
        Roles: PUBLIC_EDGE_WORLD.roles,
    });
    assert.equal(resolvedAnon?.ID, PUBLIC_ANONYMOUS_USER_ID);
    recordAssertion('scoped-public-session-anonymous-only');

    // 11. MagicLink Phase 6 anonymous-embed domain enforcement + lifecycle methods
    assert.equal(MINTABLE_KINDS.includes('anonymous-embed'), true);
    MagicLinkKeyManager.Instance.Initialize(privateKey, {});
    const mlService = new MagicLinkService('https://api.meridian.example', {
        enabled: true,
        audience: 'mj-magic-link',
        restrictedRoleName: 'External Guest',
        grantableRoleNames: ['External Guest'],
        inviteIssuerRoleNames: ['Invite Issuer'],
        defaultExpiresInHours: 24,
        sessionTokenTtlHours: 8,
        explorerUrl: 'https://explorer.meridian.example',
        contextUserForProvisioning: ownerSpec.Email,
        provisioningGuard: 'block',
        rateLimitWindowMs: 60_000,
        redeemRateLimitMax: 20,
        createRateLimitMax: 20,
        anonymousUserEmail: 'anonymous@magic-link.local',
    });

    const issuerSpec = PUBLIC_EDGE_WORLD.users[1];
    const issuerUser = new UserInfo(null, issuerSpec);
    const mintedEmbed = await mlService.MintAnonymousResourceInvite(
        {
            ApplicationId: PUBLIC_EDGE_WORLD.applications[0].ID,
            ResourceTypeID: PUBLIC_EDGE_WORLD.resourceTypes[0].ID,
            ResourceID: '91000001-5ca5-4098-8002-000000000001',
            Kind: 'anonymous-embed',
            AllowedDomains: ['https://partner-portal.meridian.example'],
            RedirectPathTemplate: '/embed/{resourceType}/{resourceId}',
            MaxUses: 2,
        },
        issuerUser,
        provider,
    );
    assert.equal(mintedEmbed.success, true, mintedEmbed.error);
    assert.ok(mintedEmbed.rawToken);
    assert.ok(mintedEmbed.inviteId);

    const rogueEmbedRedeem = await mlService.RedeemInvite(mintedEmbed.rawToken, {
        origin: 'https://evil-embedder.example.net',
    });
    assert.equal(rogueEmbedRedeem.success, false);
    assert.equal(rogueEmbedRedeem.errorCode, 'domain_not_allowed');

    const allowedEmbedRedeem = await mlService.RedeemInvite(mintedEmbed.rawToken, {
        origin: 'https://partner-portal.meridian.example',
    });
    assert.equal(allowedEmbedRedeem.success, true, allowedEmbedRedeem.error);
    assert.equal(allowedEmbedRedeem.redirectPath, '/embed/Form/91000001-5ca5-4098-8002-000000000001');
    assert.deepEqual(allowedEmbedRedeem.allowedFrameDomains, ['https://partner-portal.meridian.example']);

    const extended = await mlService.SetInviteExpiry(
        mintedEmbed.inviteId,
        new Date(Date.now() + 72 * 3600_000),
        issuerUser,
        provider,
    );
    assert.equal(extended.success, true);

    const revoked = await mlService.RevokeInvite(mintedEmbed.inviteId, issuerUser, provider);
    assert.equal(revoked.success, true);
    assert.equal(revoked.status, 'Revoked');
    recordAssertion('magic-link-anonymous-embed-domain-and-lifecycle');

    return {
        check: 'public-edge-security',
        passed: true,
        assertionsPassed: assertions.length,
        assertions,
    };
}

async function createRealPlatformProvider() {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const host = process.env.DB_HOST ?? process.env.PG_HOST ?? 'localhost';
    const port = Number(process.env.DB_PORT ?? process.env.PG_PORT ?? (platform === 'postgresql' ? 5432 : 1433));
    const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE ?? '';
    const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME ?? (platform === 'postgresql' ? 'mj_admin' : 'sa');
    const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD ?? '';
    const coreSchema = process.env.MJ_CORE_SCHEMA ?? '__mj';

    if (platform === 'postgresql') {
        const cfg = new PostgreSQLProviderConfigData(
            { Host: host, Port: port, Database: database, User: user, Password: password },
            coreSchema,
            30,
            undefined,
            undefined,
            false,
        );
        const provider = new PostgreSQLDataProvider();
        const configured = await provider.Config(cfg);
        assert.equal(configured, true, 'PostgreSQLDataProvider.Config must succeed');
        if (typeof provider.ConfigureRLSEnforcementRollout === 'function') {
            provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        }
        return {
            platform,
            provider,
            async close() {
                if (typeof provider.Dispose === 'function') {
                    await provider.Dispose();
                } else if (typeof provider.Close === 'function') {
                    await provider.Close();
                } else if (provider.Pool && typeof provider.Pool.end === 'function') {
                    await provider.Pool.end();
                }
            },
        };
    }

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    const pool = await new mssql.ConnectionPool({
        server: host,
        port,
        database,
        user,
        password,
        options: {
            encrypt: false,
            trustServerCertificate: true,
        },
    }).connect();
    const cfg = new SQLServerProviderConfigData(pool, coreSchema, 0, undefined, undefined, false);
    const provider = new SQLServerDataProvider();
    await provider.Config(cfg);
    if (typeof provider.ConfigureRLSEnforcementRollout === 'function') {
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
    }
    return {
        platform: 'sqlserver',
        provider,
        async close() {
            await pool.close();
        },
    };
}

export async function runPublicEdgeSecurityDbCheck(providerOverride = null) {
    const conn = providerOverride
        ? { platform: providerOverride.PlatformKey ?? 'custom', provider: providerOverride, close: async () => {} }
        : await createRealPlatformProvider();
    const { provider, platform } = conn;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);
    let createdInviteId = null;

    try {
        SetProvider(provider);
        if (!providerOverride) {
            await UserCache.Instance.Refresh(provider);
        }

        const ownerUser =
            UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
            UserCache.Instance?.Users?.find((u) => u.IsActive) ??
            provider.CurrentUser;
        assert.ok(ownerUser, 'Active Owner/User must exist for public-edge DB integration check');

        // 1. PublicEndpointResolver against live DB metadata
        const resolver = new PublicEndpointResolver({ ContextUserForLookup: ownerUser.Email });
        const missing = await resolver.ResolveByPublicKey('pk_nonexistent_integration_check', { Provider: provider });
        assert.equal(missing, null);
        recordAssertion('db-public-endpoint-resolver-miss-returns-null');

        // 2. PublicSessionTokenService refuses System/Owner principals on live UserCache
        assert.throws(() => AssertNonSystemPublicPrincipal(ownerUser), /privileged principal/i);
        const { privateKey, publicKey } = generateKeyPairSync('rsa', {
            modulusLength: 2048,
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
        const sessionService = new PublicSessionTokenService({
            PrivateKeyPem: privateKey,
            PublicKeyPem: publicKey,
            DefaultRoleName: 'UI',
        });
        const anonInDb = UserCache.Instance?.Users?.find(
            (u) => UUIDsEqual(u.ID, PUBLIC_ANONYMOUS_USER_ID),
        );
        if (anonInDb) {
            const minted = sessionService.MintPublicSession({
                Endpoint: {
                    ID: randomUUID(),
                    PublicKey: 'pk_live_db_check',
                    Slug: 'db-check',
                    ResourceType: 'Form',
                    ResourceTypeDetails: null,
                    ResourceEntityID: randomUUID(),
                    ResourceRecordID: randomUUID(),
                    Status: 'Active',
                    AllowAnyOrigin: false,
                    AllowedOrigins: ['https://partner-portal.meridian.example'],
                    AllowedFrameDomains: ['https://partner-portal.meridian.example'],
                    RequireTurnstile: false,
                    Configuration: {},
                },
                AllowedScopes: ['public:submit'],
            });
            assert.equal(minted.Success, true);
            const verified = sessionService.VerifyPublicSession(minted.Token, {
                ExpectedEndpointKey: 'pk_live_db_check',
                RequiredScope: 'public:submit',
            });
            assert.ok(verified);
            const resolvedAnon = sessionService.ResolveScopedPrincipal(verified, { Provider: provider });
            assert.equal(UUIDsEqual(resolvedAnon?.ID, PUBLIC_ANONYMOUS_USER_ID), true);
            recordAssertion('db-scoped-session-resolves-seeded-anonymous-principal');
        } else {
            recordAssertion('db-non-system-principal-guard-verified');
        }

        // 3. MagicLink anonymous-embed persistence, domain enforcement, expiry update, and revocation against live DB
        const rv = RunView.FromMetadataProvider(provider);
        const rtRes = await rv.RunView(
            {
                EntityName: 'MJ: Resource Types',
                MaxRows: 1,
                ResultType: 'simple',
            },
            ownerUser,
        );
        const appId = provider.Applications?.[0]?.ID;
        const resourceTypeId = rtRes.Success ? rtRes.Results?.[0]?.ID : undefined;
        const restrictedRole =
            provider.Roles?.find((r) => r.Name?.trim().toLowerCase() === 'ui') ??
            provider.Roles?.[0];

        if (appId && resourceTypeId && restrictedRole) {
            MagicLinkKeyManager.Instance.Initialize(privateKey, {});
            const mlService = new MagicLinkService('https://api.meridian.example', {
                enabled: true,
                audience: 'mj-magic-link',
                restrictedRoleName: restrictedRole.Name,
                grantableRoleNames: [restrictedRole.Name],
                inviteIssuerRoleNames: ['Owner'],
                defaultExpiresInHours: 24,
                sessionTokenTtlHours: 8,
                explorerUrl: 'https://explorer.meridian.example',
                contextUserForProvisioning: ownerUser.Email,
                provisioningGuard: 'block',
                rateLimitWindowMs: 60_000,
                redeemRateLimitMax: 20,
                createRateLimitMax: 20,
                anonymousUserEmail: 'anonymous@magic-link.local',
            });

            const mintedEmbed = await mlService.MintAnonymousResourceInvite(
                {
                    ApplicationId: appId,
                    ResourceTypeID: resourceTypeId,
                    ResourceID: randomUUID(),
                    Kind: 'anonymous-embed',
                    RoleId: restrictedRole.ID,
                    AllowedDomains: ['https://partner-portal.meridian.example'],
                    RedirectPathTemplate: '/embed/{resourceType}/{resourceId}',
                    MaxUses: 2,
                    SendEmail: false,
                },
                ownerUser,
                provider,
            );
            assert.equal(mintedEmbed.success, true, mintedEmbed.error);
            createdInviteId = mintedEmbed.inviteId ?? null;
            assert.ok(createdInviteId);
            assert.ok(mintedEmbed.rawToken);

            const framePolicy = await mlService.GetEmbedFramePolicyForToken(mintedEmbed.rawToken, provider);
            assert.ok(framePolicy);
            assert.equal(framePolicy.IsAnonymousEmbed, true);
            assert.equal(framePolicy.CspHeader, 'frame-ancestors https://partner-portal.meridian.example');

            const rogueRedeem = await mlService.RedeemInvite(mintedEmbed.rawToken, {
                origin: 'https://evil-embedder.example.net',
            });
            assert.equal(rogueRedeem.success, false);
            assert.equal(rogueRedeem.errorCode, 'domain_not_allowed');

            const updatedExpiry = await mlService.SetInviteExpiry(
                createdInviteId,
                new Date(Date.now() + 72 * 3600_000),
                ownerUser,
                provider,
            );
            assert.equal(updatedExpiry.success, true, updatedExpiry.error);

            const revoked = await mlService.RevokeInvite(createdInviteId, ownerUser, provider);
            assert.equal(revoked.success, true, revoked.error);
            assert.equal(revoked.status, 'Revoked');
            recordAssertion('db-magic-link-anonymous-embed-domain-and-lifecycle-verified');
        }

        return {
            check: 'public-edge-security',
            platform,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        if (createdInviteId) {
            try {
                const cleanupUser =
                    UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
                    UserCache.Instance?.Users?.find((u) => u.IsActive) ??
                    provider.CurrentUser;
                if (cleanupUser) {
                    const rv = RunView.FromMetadataProvider(provider);
                    const childEntities = [
                        'MJ: Magic Link Redemptions',
                        'MJ: Magic Link Invite Allowed Domains',
                        'MJ: Magic Link Invite Applications',
                        'MJ: Magic Link Invite Roles',
                    ];
                    for (const childEntity of childEntities) {
                        const childRes = await rv.RunView(
                            {
                                EntityName: childEntity,
                                ExtraFilter: `InviteID = '${createdInviteId}'`,
                                ResultType: 'entity_object',
                            },
                            cleanupUser,
                        );
                        if (childRes.Success) {
                            for (const childEnt of childRes.Results ?? []) {
                                await childEnt.Delete();
                            }
                        }
                    }
                    const inviteEnt = await provider.GetEntityObject('MJ: Magic Link Invites', cleanupUser);
                    if (await inviteEnt.Load(createdInviteId)) {
                        await inviteEnt.Delete();
                    }
                }
            } catch {
                // best-effort test cleanup
            }
        }
        await conn.close();
    }
}
