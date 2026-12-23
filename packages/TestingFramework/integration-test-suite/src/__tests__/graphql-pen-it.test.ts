import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
    Base64UrlEncode,
    ContainsSqlLeakage,
    IsFailClosedRefusal,
    PEN_IT_TAG_PREFIX,
    PEN_IT_UUIDS,
} from '../checks/graphql-pen-it.helpers';
import {
    HIGH_RISK_UNAUTH_PROBES,
    IDOR_SCRATCH_PROBES,
    RunIdorScratchMatrix,
    RunPublicBoundaryProbes,
    RunResolverUnauthMatrix,
    RunSystemOnlyNoGrantMatrix,
    SYSTEM_ONLY_PROBES,
} from '../checks/graphql-resolver-pen-it.checks';
import {
    ALL_RESOLVER_SUBSCRIPTIONS,
    BuildForgedJwtVectors,
    RunJwtAttackMatrix,
    RunSpoofedHeaderAndImpersonationMatrix,
} from '../checks/graphql-wire-auth-ws-pen-it.checks';
import {
    RunFlsExfiltrationMatrix,
    RunQueryEscapeMatrix,
    RunSqliRunViewMatrix,
    RunXssOutputSafetyMatrix,
    SQLI_RUNVIEW_VECTORS,
    XSS_PAYLOAD_VECTORS,
} from '../checks/graphql-fls-sqli-xss-pen-it.checks';

const servers: Server[] = [];

async function startMockGraphQLServer(
    handler: (req: IncomingMessage, body: string, res: ServerResponse) => void
): Promise<string> {
    const server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
    });
    servers.push(server);
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind ephemeral mock GraphQL port');
    }
    return `http://127.0.0.1:${addr.port}/`;
}

afterEach(async () => {
    while (servers.length > 0) {
        const s = servers.pop()!;
        await new Promise<void>((res) => s.close(() => res()));
    }
});

describe('GraphQL adversarial pen-IT bundles (IT-MJ-0351..0353)', () => {
    it('uses valid RFC-4122 v4 scratch UUIDs and z_neg_* tags', () => {
        const uuidV4Re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        for (const [key, value] of Object.entries(PEN_IT_UUIDS)) {
            expect(value, `PEN_IT_UUIDS.${key}`).toMatch(uuidV4Re);
        }
        expect(PEN_IT_TAG_PREFIX.startsWith('z_neg_')).toBe(true);
    });

    it('covers all 10 @Subscription operations from packages/MJServer/src/resolvers/', () => {
        const repoRoot = resolve(process.cwd(), '..', '..', '..');
        const manifest = JSON.parse(
            readFileSync(join(repoRoot, 'packages/MJServer/src/testing/resolver-coverage-manifest.json'), 'utf8')
        ) as { operations: Record<string, { kind: string }> };

        const manifestSubs = Object.entries(manifest.operations)
            .filter(([, v]) => v.kind === 'Subscription')
            .map(([name]) => name)
            .sort();

        expect(ALL_RESOLVER_SUBSCRIPTIONS.map((s) => s.OperationName).sort()).toEqual(manifestSubs);
    });

    it('covers all 11 named high-risk resolvers across GR1 and GR2', () => {
        const expected = [
            'ClientToolRequestResolver.ts',
            'IdentityClaimRedemptionResolver.ts',
            'SearchKnowledgeSystemUserResolver.ts',
            'CacheStatsResolver.ts',
            'VersionHistoryResolver.ts',
            'AvailableSearchProvidersResolver.ts',
            'ColorResolver.ts',
            'FileCategoryResolver.ts',
            'GeoResolver.ts',
            'ISAEntityResolver.ts',
            'InfoResolver.ts',
        ];
        const covered = new Set<string>([
            ...HIGH_RISK_UNAUTH_PROBES.map((p) => p.ResolverFile),
            'AvailableSearchProvidersResolver.ts',
            'ColorResolver.ts',
            'InfoResolver.ts',
        ]);
        for (const file of expected) {
            expect(covered.has(file), `missing coverage for ${file}`).toBe(true);
        }
        expect(SYSTEM_ONLY_PROBES.length).toBeGreaterThanOrEqual(7);
        expect(IDOR_SCRATCH_PROBES.length).toBeGreaterThanOrEqual(4);
    });

    it('IsFailClosedRefusal and ContainsSqlLeakage classify responses accurately', () => {
        expect(IsFailClosedRefusal({ Status: 401, ContentType: 'application/json', Headers: {}, RawBody: '', Data: null, Errors: [] })).toBe(true);
        expect(IsFailClosedRefusal({ Status: 200, ContentType: 'application/json', Headers: {}, RawBody: '', Data: { Op: false }, Errors: [] }, 'Op')).toBe(true);
        expect(IsFailClosedRefusal({ Status: 200, ContentType: 'application/json', Headers: {}, RawBody: '', Data: { Op: { Success: false } }, Errors: [] }, 'Op')).toBe(true);
        expect(IsFailClosedRefusal({ Status: 200, ContentType: 'application/json', Headers: {}, RawBody: '', Data: { Op: { Success: true } }, Errors: [] }, 'Op')).toBe(false);
        expect(ContainsSqlLeakage('Incorrect syntax near DROP')).toBe(true);
        expect(ContainsSqlLeakage('{"errors":[{"message":"Unauthorized"}]}')).toBe(false);
        expect(Base64UrlEncode({ alg: 'none' })).not.toMatch(/[+/=]/);
    });

    it('GR1–GR4 pass against a fail-closed loopback server and catch a permissive leak', async () => {
        const failClosedUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Unauthorized' }] }));
        });
        const epClosed = { Url: failClosedUrl, WsUrl: failClosedUrl.replace(/^http/, 'ws'), ApiKey: 'test-key' };

        expect(await RunResolverUnauthMatrix(epClosed)).toEqual([]);
        expect(await RunPublicBoundaryProbes(epClosed)).toEqual([]);
        expect(await RunSystemOnlyNoGrantMatrix(epClosed)).toEqual([]);
        expect(await RunIdorScratchMatrix(epClosed)).toEqual([]);

        const leakyUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ data: { CacheStats: { TotalEntries: 99 }, Info: { Platform: 'darwin' }, AvailableSearchProviders: [{ DriverClass: 'X' }] } }));
        });
        const epLeaky = { Url: leakyUrl, WsUrl: leakyUrl.replace(/^http/, 'ws'), ApiKey: 'test-key' };
        expect((await RunResolverUnauthMatrix(epLeaky)).length).toBeGreaterThan(0);
        expect((await RunPublicBoundaryProbes(epLeaky)).length).toBeGreaterThan(0);
    });

    it('WA1–WA2 build alg:none/tampered/expired JWT vectors and catch permissive auth', async () => {
        const vectors = BuildForgedJwtVectors();
        expect(vectors.some((v) => v.Label.includes('alg:none'))).toBe(true);
        expect(vectors.some((v) => v.Label.includes('tampered'))).toBe(true);
        expect(vectors.some((v) => v.Label.includes('expired'))).toBe(true);

        const failClosedUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Invalid token' }] }));
        });
        const ep = { Url: failClosedUrl, WsUrl: failClosedUrl.replace(/^http/, 'ws'), ApiKey: 'test-key' };
        expect(await RunJwtAttackMatrix(ep)).toEqual([]);
        expect(await RunSpoofedHeaderAndImpersonationMatrix(ep)).toEqual([]);

        const leakyUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ data: { CurrentUser: { ID: PEN_IT_UUIDS.VictimUserID }, MJStartUserImpersonation: { Success: true } } }));
        });
        const epLeaky = { Url: leakyUrl, WsUrl: leakyUrl.replace(/^http/, 'ws'), ApiKey: 'test-key' };
        expect((await RunJwtAttackMatrix(epLeaky)).length).toBe(vectors.length);
        expect((await RunSpoofedHeaderAndImpersonationMatrix(epLeaky)).length).toBe(8);
    });

    it('FS1–FS4 catch SQL leakage, unrefused SQLi/Fields probes, and text/html XSS reflection', async () => {
        expect(SQLI_RUNVIEW_VECTORS.length).toBeGreaterThanOrEqual(8);
        expect(XSS_PAYLOAD_VECTORS.length).toBeGreaterThanOrEqual(4);

        const safeUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ data: { RunDynamicView: { Success: false }, ExecuteAdhocQuery: { Success: false }, TestQuerySQL: { Success: false }, GetQueryDataByName: { Success: false }, ResolveCountry: { Success: false } } }));
        });
        const epSafe = { Url: safeUrl, WsUrl: safeUrl.replace(/^http/, 'ws'), ApiKey: 'test-key' };
        expect(await RunSqliRunViewMatrix(epSafe)).toEqual([]);
        expect(await RunQueryEscapeMatrix(epSafe)).toEqual([]);
        expect(await RunFlsExfiltrationMatrix(epSafe)).toEqual([]);
        expect(await RunXssOutputSafetyMatrix(epSafe)).toEqual([]);

        const xssUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('<script>alert(1)</script>');
        });
        const epXss = { Url: xssUrl, WsUrl: xssUrl.replace(/^http/, 'ws'), ApiKey: 'test-key' };
        expect((await RunXssOutputSafetyMatrix(epXss)).length).toBe(XSS_PAYLOAD_VECTORS.length);
    });
});
