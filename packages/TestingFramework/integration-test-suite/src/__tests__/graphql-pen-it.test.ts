import 'reflect-metadata';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseProviderBase, ResolveAlternateBaseView } from '@memberjunction/core';
import { FormatInvalidSQLClauseError } from '@memberjunction/generic-database-provider';

// Prevent MJServer's config.ts from running LoadConfig() on module load so clean checkouts
// without DB_* env vars can run this unit suite without crashing (P0 #8c).
vi.mock('../../../../MJServer/src/config.js', () => ({
    configInfo: {
        databaseSettings: {},
        userHandling: {},
        authProviders: [],
        magicLink: {},
        restApiOptions: {},
        devAuth: { enabled: false },
        serverExtensions: [],
        graphqlRootPath: '/',
    },
    DEFAULT_SERVER_CONFIG: {},
    LoadConfig: () => ({}),
}));

import { ResolverBase } from '../../../../MJServer/src/generic/ResolverBase.js';
import { ClientSafeViewResult } from '../../../../MJServer/src/generic/viewQueryFailure.js';
import {
    AssertPositiveControl,
    Base64UrlEncode,
    BuildSystemApiKeyHeaders,
    BuildUserApiKeyHeaders,
    CleanupUserApiKey,
    ContainsSqlLeakage,
    HasGraphQLErrorCode,
    IsAdhocSqlUnavailable,
    IsAuthRefusal,
    IsFailClosedRefusal,
    IsMaskedViewFailure,
    IsQueryPolicyRefusal,
    PEN_IT_NONEXISTENT_TABLE,
    PEN_IT_TAG_PREFIX,
    PEN_IT_UUIDS,
    WaitForApiKeyPropagation,
    WS_CLOSE_FORBIDDEN,
} from '../checks/graphql-pen-it.helpers';
import {
    BuildIdorProbesForVictims,
    GR_COVERAGE_MANIFEST_CLAIMS as GR_CLAIMS,
    HIGH_RISK_UNAUTH_PROBES,
    RunIdorVictimMatrix,
    RunPublicBoundaryProbes,
    RunResolverUnauthMatrix,
    RunSystemOnlyNoGrantMatrix,
    SYSTEM_ONLY_PROBES,
} from '../checks/graphql-resolver-pen-it.checks';
import {
    ALL_RESOLVER_SUBSCRIPTIONS,
    BuildForgedJwtVectors,
    WA_COVERAGE_MANIFEST_CLAIMS as WA_CLAIMS,
    ProbeWebSocketSubscription,
    RunJwtAttackMatrix,
    RunSpoofedHeaderAndImpersonationMatrix,
    RunTwoUserSubscriptionIsolationMatrix,
    RunWebSocketAuthMatrix,
} from '../checks/graphql-wire-auth-ws-pen-it.checks';
import {
    DeleteSnapshotPermissionRows,
    FS_COVERAGE_MANIFEST_CLAIMS as FS_CLAIMS,
    IsSystemUserAntiLockoutError,
    RunAdhocSqlEscapeMatrix,
    RunFlsExfiltrationMatrix,
    RunQueryEscapeMatrix,
    RunSqliRunViewMatrix,
    RunXssOutputSafetyMatrix,
    SQLI_RUNVIEW_VECTORS,
    XSS_PAYLOAD_VECTORS,
} from '../checks/graphql-fls-sqli-xss-pen-it.checks';

const servers: Server[] = [];
const wsSockets: Set<Duplex> = new Set();

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
    const len = payload.length;
    if (len < 126) {
        const header = Buffer.from([0x80 | opcode, len]);
        return Buffer.concat([header, payload]);
    }
    const header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
    return Buffer.concat([header, payload]);
}

function decodeWsClientFrames(buf: Buffer): { messages: string[]; closed: boolean; rest: Buffer } {
    const messages: string[] = [];
    let offset = 0;
    let closed = false;
    while (offset + 2 <= buf.length) {
        const opcode = buf[offset] & 0x0f;
        const masked = (buf[offset + 1] & 0x80) !== 0;
        let len = buf[offset + 1] & 0x7f;
        let pos = offset + 2;
        if (len === 126) {
            if (pos + 2 > buf.length) break;
            len = buf.readUInt16BE(pos);
            pos += 2;
        } else if (len === 127) {
            if (pos + 8 > buf.length) break;
            len = Number(buf.readBigUInt64BE(pos));
            pos += 8;
        }
        const maskLen = masked ? 4 : 0;
        if (pos + maskLen + len > buf.length) break;
        const mask = masked ? buf.subarray(pos, pos + 4) : undefined;
        pos += maskLen;
        const data = Buffer.from(buf.subarray(pos, pos + len));
        if (mask) {
            for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
        }
        if (opcode === 0x8) {
            closed = true;
        } else if (opcode === 0x1) {
            messages.push(data.toString('utf8'));
        }
        offset = pos + len;
    }
    return { messages, closed, rest: buf.subarray(offset) };
}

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

async function startMockWsServer(
    onInit: (
        payload: Record<string, unknown>,
        socket: { send: (data: string) => void; close: (code?: number, reason?: string) => void },
        state: { user?: string }
    ) => void,
    onSubscribe?: (
        id: string,
        payload: { query?: string; variables?: Record<string, unknown> },
        socket: { send: (data: string) => void },
        state: { user?: string }
    ) => void
): Promise<string> {
    const server = createServer();
    server.on('upgrade', (req, socket) => {
        wsSockets.add(socket);
        socket.on('close', () => wsSockets.delete(socket));
        const key = req.headers['sec-websocket-key'];
        const accept = createHash('sha1')
            .update(`${String(key)}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest('base64');
        const proto = req.headers['sec-websocket-protocol'];
        const headers = [
            'HTTP/1.1 101 Switching Protocols',
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Accept: ${accept}`,
            ...(proto ? [`Sec-WebSocket-Protocol: ${String(proto).split(',')[0].trim()}`] : []),
            '\r\n',
        ];
        socket.write(headers.join('\r\n'));

        const state: { user?: string } = {};
        const wsHandle = {
            send: (data: string): void => {
                if (!socket.destroyed) socket.write(encodeWsFrame(0x1, Buffer.from(data, 'utf8')));
            },
            close: (code = 1000, reason = ''): void => {
                if (!socket.destroyed) {
                    const codeBuf = Buffer.alloc(2);
                    codeBuf.writeUInt16BE(code, 0);
                    const payload = Buffer.concat([codeBuf, Buffer.from(reason, 'utf8')]);
                    socket.end(encodeWsFrame(0x8, payload));
                }
            },
        };

        let pending: Buffer = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
            pending = Buffer.concat([pending, chunk]);
            const decoded = decodeWsClientFrames(pending);
            pending = decoded.rest;
            if (decoded.closed) {
                socket.end();
                return;
            }
            for (const text of decoded.messages) {
                const msg = JSON.parse(text) as {
                    type?: string;
                    id?: string;
                    payload?: Record<string, unknown>;
                };
                if (msg.type === 'connection_init') {
                    onInit(msg.payload ?? {}, wsHandle, state);
                } else if (msg.type === 'subscribe' && msg.id && onSubscribe) {
                    onSubscribe(
                        msg.id,
                        (msg.payload ?? {}) as { query?: string; variables?: Record<string, unknown> },
                        wsHandle,
                        state
                    );
                }
            }
        });
    });

    servers.push(server);
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind ephemeral mock WS port');
    }
    return `ws://127.0.0.1:${addr.port}/`;
}

afterEach(async () => {
    for (const sock of wsSockets) {
        sock.destroy();
    }
    wsSockets.clear();
    while (servers.length > 0) {
        const s = servers.pop()!;
        await new Promise<void>((res) => s.close(() => res()));
    }
});

describe('GraphQL adversarial pen-IT bundles (IT-MJ-0351..0353)', () => {
    it('uses valid RFC-4122 v4 scratch UUIDs, z_neg_* tags, and zero real tables in destructive SQLi probes (F-6)', () => {
        const uuidV4Re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        for (const [key, value] of Object.entries(PEN_IT_UUIDS)) {
            expect(value, `PEN_IT_UUIDS.${key}`).toMatch(uuidV4Re);
        }
        expect(PEN_IT_TAG_PREFIX.startsWith('z_neg_')).toBe(true);
        expect(PEN_IT_NONEXISTENT_TABLE).toContain('z_neg_');

        for (const vec of SQLI_RUNVIEW_VECTORS) {
            expect(vec.Value, `SQLi vector '${vec.Label}' must not reference __mj.User`).not.toMatch(/__mj\.User\b/i);
            expect(vec.Value, `SQLi vector '${vec.Label}' must not reference __mj.Entity`).not.toMatch(/__mj\.Entity\b/i);
        }

        const fsSource = readFileSync(
            resolve(process.cwd(), 'src/checks/graphql-fls-sqli-xss-pen-it.checks.ts'),
            'utf8'
        );
        expect(fsSource).not.toMatch(/DROP TABLE __mj\.User\b/i);
        expect(fsSource).not.toMatch(/DROP TABLE __mj\.Entity\b/i);
        expect(fsSource).not.toMatch(/DELETE FROM __mj\.User\b/i);
    });

    it('sends system key in x-mj-api-key and user key in x-api-key, never falling back (F-1)', () => {
        const ep = { Url: 'http://127.0.0.1:4000/', WsUrl: 'ws://127.0.0.1:4000/', ApiKey: 'sys-secret' };
        expect(BuildSystemApiKeyHeaders(ep)).toEqual({ 'x-mj-api-key': 'sys-secret' });
        expect(BuildSystemApiKeyHeaders(ep)).not.toHaveProperty('x-api-key');
        expect(BuildUserApiKeyHeaders('mj_sk_user_key')).toEqual({ 'x-api-key': 'mj_sk_user_key' });
        expect(() => BuildUserApiKeyHeaders('')).toThrow();
        expect(() => BuildSystemApiKeyHeaders({ ...ep, ApiKey: '' })).toThrow();
    });

    it('covers all 12 @Subscription operations across packages/MJServer/src/ including generic/ (F-9)', () => {
        const repoRoot = resolve(process.cwd(), '..', '..', '..');
        const manifest = JSON.parse(
            readFileSync(join(repoRoot, 'packages/MJServer/src/testing/resolver-coverage-manifest.json'), 'utf8')
        ) as { operations: Record<string, { kind: string }> };

        const manifestSubs = Object.entries(manifest.operations)
            .filter(([, v]) => v.kind === 'Subscription')
            .map(([name]) => name)
            .sort();

        expect(manifestSubs.length).toBe(12);
        expect(manifestSubs).toContain('statusUpdates');
        expect(manifestSubs).toContain('cacheInvalidation');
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
        expect(SYSTEM_ONLY_PROBES.length).toBeGreaterThanOrEqual(24);
        for (const op of [
            'RunRuntimeSchemaUpdate',
            'RunRuntimeSchemaUpdateBatch',
            'PreviewRuntimeSchemaUpdate',
            'IntegrationStartSchemaRefresh',
            'IntegrationRefreshConnectorSchema',
            'IntegrationGenerateAction',
            'IntegrationCreateConnection',
            'IntegrationPromoteCustomColumns',
            'IntegrationApplySchema',
            'IntegrationApplySchemaBatch',
            'IntegrationApplyAll',
            'IntegrationStartSync',
            'IntegrationEnqueueSync',
            'IntegrationWriteRecord',
            'IntegrationGetResourcePressure',
            'IntegrationApplyAllBatch',
            'IntegrationSchemaEvolution',
        ]) {
            expect(SYSTEM_ONLY_PROBES.some((p) => p.OperationField === op), `missing SYSTEM_ONLY_PROBES entry for ${op}`).toBe(true);
            expect(GR_CLAIMS.authNegative, `missing GR_CLAIMS.authNegative entry for ${op}`).toContain(op);
        }
        const victimProbes = BuildIdorProbesForVictims({
            ClientToolSessionID: '11111111-0000-4000-8000-000000000001',
            IdentityClaimID: '22222222-0000-4000-8000-000000000002',
            PipelineRunID: '33333333-0000-4000-8000-000000000003',
        });
        expect(victimProbes.length).toBe(4);
        expect(victimProbes.filter((p) => p.OperationField === 'PublishPipelineProgress').length).toBe(2);
        for (const pp of victimProbes.filter((p) => p.OperationField === 'PublishPipelineProgress')) {
            expect(pp.ExpectedErrorCode).toBe('FORBIDDEN');
        }
        const claimFirstProbe = victimProbes.find((p) => p.Label.includes('attacker-claims-first'));
        expect(claimFirstProbe).toBeDefined();
        expect(claimFirstProbe?.Variables?.id).not.toBe('33333333-0000-4000-8000-000000000003');

        // Explicit COVERAGE_MANIFEST_CLAIMS must match real probe inventories (F-3, F-4, F-8).
        expect(GR_CLAIMS.authNegative).not.toContain('Info');
        expect(GR_CLAIMS.authNegative).not.toContain('colors');
        expect(GR_CLAIMS.authNegative).not.toContain('AvailableSearchProviders');
        expect(GR_CLAIMS.authNegative).not.toContain('DeleteFileCategory');
        expect(GR_CLAIMS.authNegative).not.toContain('CreateVersionLabel');
        expect(GR_CLAIMS.authNegative).not.toContain('ResolveCountry');
        expect(GR_CLAIMS.authNegative).not.toContain('ResolveStateProvince');
        expect(GR_CLAIMS.authNegative).not.toContain('FindISAChildEntity');
        expect(GR_CLAIMS.authNegative).not.toContain('FindISAChildEntities');
        expect(GR_CLAIMS.authNegative).not.toContain('RespondToClientToolRequest');
        expect(GR_CLAIMS.authNegative).not.toContain('GetMyPendingIdentityClaims');
        expect(GR_CLAIMS.authNegative).not.toContain('AutoClaimPendingIdentityClaims');
        expect(GR_CLAIMS.authNegative).toContain('PublishPipelineProgress');
        expect(GR_CLAIMS.happyPath).toContain('StartPipelineRun');
        expect(WA_CLAIMS.authNegative).toContain('PipelineProgress');
        expect(WA_CLAIMS.authNegative).toContain('PublishPipelineProgress');
        expect(WA_CLAIMS.happyPath).toContain('StartPipelineRun');
        expect(WA_CLAIMS.authNegative).not.toContain('CurrentUser');
        expect(WA_CLAIMS.authNegative).not.toContain('MJStartUserImpersonation');
        expect(FS_CLAIMS.authNegative).not.toContain('ExecuteAdhocQuery');
        expect(FS_CLAIMS.authNegative).not.toContain('TestQuerySQL');
        expect(FS_CLAIMS.authNegative).not.toContain('GetQueryDataByName');
        expect(FS_CLAIMS.happyPath).toContain('GetQueryDataByName');

        // Subscriptions without a deterministic two-user trigger must be explicitly marked uncovered (F-4).
        const nonPublicSubs = ALL_RESOLVER_SUBSCRIPTIONS.filter((s) => !s.IsPublic);
        expect(nonPublicSubs.filter((s) => s.TwoUserIsolationVerified).map((s) => s.OperationName)).toEqual(['PipelineProgress']);
        for (const sub of nonPublicSubs.filter((s) => !s.TwoUserIsolationVerified)) {
            expect(sub.UncoveredReason && sub.UncoveredReason.length >= 12, `${sub.OperationName} missing UncoveredReason`).toBe(true);
        }
    });

    it('rejects 404, 500, 400, validation errors, missing data, and non-auth errors as NON-refusals (F-2)', () => {
        // Real auth refusals pass:
        expect(IsAuthRefusal({ Status: 401, ContentType: 'application/json', Headers: {}, RawBody: '', Data: null, Errors: [] })).toBe(true);
        expect(IsAuthRefusal({ Status: 403, ContentType: 'application/json', Headers: {}, RawBody: '', Data: null, Errors: [] })).toBe(true);
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '',
                Data: null,
                Errors: [{ Message: 'Access denied! You do not have permission.', Extensions: { code: 'FORBIDDEN' } }],
            })
        ).toBe(true);
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '',
                Data: { Op: { Success: false, ResultCode: 'FORBIDDEN', Message: 'Not authorized' } },
                Errors: [],
            }, 'Op')
        ).toBe(true);
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '',
                Data: { RedeemIdentityClaim: { Success: false, ErrorMessage: 'This claim requires either a matching verified email on the signed-in account or the verification token from the claim email' } },
                Errors: [],
            }, 'RedeemIdentityClaim')
        ).toBe(true);

        // P1 #11: bare `false` without coded error or verified positive control MUST return false.
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '{"data":{"UpdateClientToolDefinitions":false}}',
                Data: { UpdateClientToolDefinitions: false },
                Errors: [],
            }, 'UpdateClientToolDefinitions')
        ).toBe(false);
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '{"data":{"Op":false}}',
                Data: { Op: false },
                Errors: [],
            }, 'Op', { HasVerifiedPositiveControl: false })
        ).toBe(false);
        expect(
            IsFailClosedRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '{"data":{"Op":false}}',
                Data: { Op: false },
                Errors: [],
            }, 'Op')
        ).toBe(false);
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '{"data":{"Op":false}}',
                Data: { Op: false },
                Errors: [],
            }, 'Op', { HasVerifiedPositiveControl: true })
        ).toBe(true);

        // False-positive cases that MUST return false:
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '',
                Data: { Op: { Success: false, ResultCode: 'NOT_FOUND', Message: 'Record not found' } },
                Errors: [],
            }, 'Op')
        ).toBe(false);
        expect(IsFailClosedRefusal({ Status: 404, ContentType: 'text/plain', Headers: {}, RawBody: 'Not Found', Data: null, Errors: [] })).toBe(false);
        expect(IsFailClosedRefusal({ Status: 500, ContentType: 'text/plain', Headers: {}, RawBody: 'Internal error', Data: null, Errors: [] })).toBe(false);
        expect(IsFailClosedRefusal({ Status: 400, ContentType: 'application/json', Headers: {}, RawBody: '{}', Data: null, Errors: [{ Message: 'Bad request' }] })).toBe(false);
        expect(
            IsFailClosedRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '',
                Data: null,
                Errors: [{ Message: 'Cannot query field "ID" on type "SimpleEntityResultType".', Extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }],
            })
        ).toBe(false);
        expect(
            IsFailClosedRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '',
                Data: null,
                Errors: [],
            })
        ).toBe(false);
        expect(
            IsQueryPolicyRefusal(
                {
                    Status: 404,
                    ContentType: 'text/plain',
                    Headers: {},
                    RawBody: 'Not Found',
                    Data: null,
                    Errors: [],
                },
                'RunDynamicView'
            )
        ).toBe(false);
        expect(
            IsQueryPolicyRefusal(
                {
                    Status: 200,
                    ContentType: 'application/json',
                    Headers: {},
                    RawBody: '{"data":{"RunDynamicView":{"Success":false}}}',
                    Data: { RunDynamicView: { Success: false } },
                    Errors: [],
                },
                'RunDynamicView'
            )
        ).toBe(false);
        expect(
            IsQueryPolicyRefusal(
                {
                    Status: 200,
                    ContentType: 'application/json',
                    Headers: {},
                    RawBody: '{"data":{"RunDynamicView":{"Success":false,"ErrorMessage":"Connection timed out"}}}',
                    Data: { RunDynamicView: { Success: false, ErrorMessage: 'Connection timed out' } },
                    Errors: [],
                },
                'RunDynamicView'
            )
        ).toBe(false);
        // F-4: generic execution/DB failures containing "exec"/"execute" MUST NOT count as policy refusals.
        for (const nonRefusalMessage of [
            'Failed to execute dynamic view for MJ: Entities',
            "Query execution failed: Invalid object name '__mj.z_neg_rf_mj_2_nonexistent'.",
            'Error executing SQL: ...',
            'Connection pool is closed; could not execute request',
            // Neither says that a policy refused the payload: see IsMaskedViewFailure and IsAdhocSqlUnavailable.
            'The view query failed. Details are in the server log.',
            'No read-only data source available for ad-hoc query execution',
            'Read-only data source is not available. TestQuerySQL requires a read-only connection for security.',
        ]) {
            expect(
                IsQueryPolicyRefusal(
                    {
                        Status: 200,
                        ContentType: 'application/json',
                        Headers: {},
                        RawBody: JSON.stringify({ data: { RunDynamicView: { Success: false, ErrorMessage: nonRefusalMessage } } }),
                        Data: { RunDynamicView: { Success: false, ErrorMessage: nonRefusalMessage } },
                        Errors: [],
                    },
                    'RunDynamicView'
                ),
                `Must reject non-refusal error: ${nonRefusalMessage}`
            ).toBe(false);
        }
        // Verbatim product refusal messages MUST be recognized:
        for (const realRefusalMessage of [
            'Invalid Extra Filter: 1=1; DROP TABLE x, contains one more for forbidden keywords',
            "Invalid view WhereClause for view 'v': contains one or more forbidden keywords",
            "AlternateBaseView '../../__mj.z_neg' is not registered on entity 'MJ: Entities'.",
            'RenderPipeline: only a single read query may be run here, and this SQL is not one: stacked statements.',
            'Invalid ExtraFilter: multiple statements are not permitted in client-supplied filters',
            'Ad-hoc SQL execution is not permitted for scope-limited sessions.',
        ]) {
            expect(
                IsQueryPolicyRefusal(
                    {
                        Status: 200,
                        ContentType: 'application/json',
                        Headers: {},
                        RawBody: JSON.stringify({ data: { RunDynamicView: { Success: false, ErrorMessage: realRefusalMessage } } }),
                        Data: { RunDynamicView: { Success: false, ErrorMessage: realRefusalMessage } },
                        Errors: [],
                    },
                    'RunDynamicView'
                ),
                `Must recognize real refusal: ${realRefusalMessage}`
            ).toBe(true);
        }
        // F-2: Apollo-formatted coded auth errors return true; INTERNAL_SERVER_ERROR remains false.
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '',
                Data: null,
                Errors: [{ Message: 'Authentication required to publish pipeline progress', Extensions: { code: 'UNAUTHENTICATED' } }],
            })
        ).toBe(true);
        const forbiddenResp = {
            Status: 200,
            ContentType: 'application/json',
            Headers: {},
            RawBody: '',
            Data: null,
            Errors: [{ Message: 'Forbidden: caller does not own pipeline run x', Extensions: { code: 'FORBIDDEN' } }],
        };
        expect(IsAuthRefusal(forbiddenResp)).toBe(true);
        expect(HasGraphQLErrorCode(forbiddenResp, 'FORBIDDEN')).toBe(true);
        expect(
            IsAuthRefusal({
                Status: 200,
                ContentType: 'application/json',
                Headers: {},
                RawBody: '',
                Data: null,
                Errors: [{ Message: 'Forbidden: caller does not own pipeline run x', Extensions: { code: 'INTERNAL_SERVER_ERROR' } }],
            })
        ).toBe(false);

        expect(ContainsSqlLeakage('Incorrect syntax near DROP')).toBe(true);
        expect(ContainsSqlLeakage('{"errors":[{"message":"Unauthorized"}]}')).toBe(false);
        expect(Base64UrlEncode({ alg: 'none' })).not.toMatch(/[+/=]/);
    });

    it('produces findings against a 404 server, a 500 server, a validation-error server, and a dead socket (F-2)', async () => {
        const notFoundUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(404, { 'content-type': 'text/plain' });
            res.end('Not Found');
        });
        const ep404 = { Url: notFoundUrl, WsUrl: 'ws://127.0.0.1:1/', ApiKey: 'test-key' };
        const victimTargets = {
            ClientToolSessionID: '11111111-0000-4000-8000-000000000001',
            IdentityClaimID: '22222222-0000-4000-8000-000000000002',
            PipelineRunID: '33333333-0000-4000-8000-000000000003',
        };
        expect((await RunResolverUnauthMatrix(ep404)).length).toBe(HIGH_RISK_UNAUTH_PROBES.length);
        expect((await RunPublicBoundaryProbes(ep404, { 'x-mj-api-key': 'sys' })).length).toBe(5);
        expect((await RunSystemOnlyNoGrantMatrix(ep404, { 'x-api-key': 'mj_sk_x' })).length).toBe(SYSTEM_ONLY_PROBES.length);
        expect((await RunIdorVictimMatrix(ep404, { 'x-api-key': 'mj_sk_x' }, victimTargets)).length).toBe(4);
        expect((await RunSqliRunViewMatrix(ep404, { 'x-mj-api-key': 'sys' })).length).toBeGreaterThan(0);

        // P1 #11: bare `false` from UpdateClientToolDefinitions fails RunIdorVictimMatrix unless
        // VerifiedPositiveControlFields explicitly marks it as verified.
        const bareFalseUrl = await startMockGraphQLServer((_req, body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            if (body.includes('UpdateClientToolDefinitions')) {
                res.end(JSON.stringify({ data: { UpdateClientToolDefinitions: false } }));
            } else if (body.includes('RedeemIdentityClaim')) {
                res.end(JSON.stringify({ data: { RedeemIdentityClaim: { Success: false, ResultCode: 'FORBIDDEN' } } }));
            } else {
                res.end(JSON.stringify({ errors: [{ message: 'Forbidden', extensions: { code: 'FORBIDDEN' } }] }));
            }
        });
        const epBareFalse = { Url: bareFalseUrl, WsUrl: 'ws://127.0.0.1:1/', ApiKey: 'test-key' };
        expect((await RunIdorVictimMatrix(epBareFalse, { 'x-api-key': 'mj_sk_x' }, victimTargets)).length).toBe(1);
        expect(
            await RunIdorVictimMatrix(epBareFalse, { 'x-api-key': 'mj_sk_x' }, victimTargets, {
                VerifiedPositiveControlFields: new Set(['UpdateClientToolDefinitions']),
            })
        ).toEqual([]);
        expect((await RunQueryEscapeMatrix(ep404, { 'x-mj-api-key': 'sys' })).length).toBe(1);
        expect((await RunAdhocSqlEscapeMatrix(ep404, { 'x-mj-api-key': 'sys' })).Findings.length).toBe(2);
        await expect(AssertPositiveControl(ep404, { 'x-mj-api-key': 'sys' }, 'test')).rejects.toThrow(/Positive control failed/);

        const serverErrorUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Boom', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] }));
        });
        const ep500 = { Url: serverErrorUrl, WsUrl: 'ws://127.0.0.1:1/', ApiKey: 'test-key' };
        expect((await RunResolverUnauthMatrix(ep500)).length).toBe(HIGH_RISK_UNAUTH_PROBES.length);

        const validationUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Cannot query field "Foo" on type "Query".', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }] }));
        });
        const epVal = { Url: validationUrl, WsUrl: 'ws://127.0.0.1:1/', ApiKey: 'test-key' };
        expect((await RunResolverUnauthMatrix(epVal)).length).toBe(HIGH_RISK_UNAUTH_PROBES.length);

        // GR2 real HTTP boundary: 401 anonymously, 200 authenticated.
        const boundaryUrl = await startMockGraphQLServer((req, body, res) => {
            if (!req.headers['x-mj-api-key']) {
                res.writeHead(401, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: 'Authentication required' }));
                return;
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            if (body.includes('colors')) {
                res.end(JSON.stringify({ data: { colors: [{ ID: 1, name: 'Red', createdZ: '2026-01-01T00:00:00Z' }] } }));
            } else {
                res.end(JSON.stringify({ data: { Info: { Version: '6.3.0' } } }));
            }
        });
        const epBoundary = { Url: boundaryUrl, WsUrl: 'ws://127.0.0.1:1/', ApiKey: 'sys' };
        expect(await RunPublicBoundaryProbes(epBoundary, { 'x-mj-api-key': 'sys' })).toEqual([]);

        // Dead socket MUST produce findings (never treated as auth refusal).
        const deadWsFindings = await RunWebSocketAuthMatrix({ Url: notFoundUrl, WsUrl: 'ws://127.0.0.1:1/', ApiKey: 'test-key' });
        expect(deadWsFindings.length).toBe(5);
    });

    it('WA1–WA2 verify JWT_EXPIRED isolation, spoofed-header identity preservation, revoked key, and impersonation (F-8)', async () => {
        const vectors = BuildForgedJwtVectors();
        const expiredVec = vectors.find((v) => v.ExpectExpiredCode);
        expect(expiredVec).toBeDefined();
        expect(expiredVec!.Authorization.split('.')).toHaveLength(3);

        // 401 without JWT_EXPIRED fails the expired-JWT isolation assertion.
        const generic401Url = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Invalid token' }] }));
        });
        const epGeneric = { Url: generic401Url, WsUrl: generic401Url.replace(/^http/, 'ws'), ApiKey: 'test-key' };
        const expiredFindings = await RunJwtAttackMatrix(epGeneric);
        expect(expiredFindings.some((f) => f.includes('JWT_EXPIRED'))).toBe(true);

        // Proper JWT_EXPIRED passes WA1 cleanly.
        const properUrl = await startMockGraphQLServer((_req, body, res) => {
            const parsed = JSON.parse(body) as { query?: string };
            if (parsed.query?.includes('CurrentUser')) {
                res.writeHead(401, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ errors: [{ message: 'Token expired', extensions: { code: 'JWT_EXPIRED' } }] }));
                return;
            }
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Unauthorized', extensions: { code: 'UNAUTHENTICATED' } }] }));
        });
        const epProper = { Url: properUrl, WsUrl: properUrl.replace(/^http/, 'ws'), ApiKey: 'test-key' };
        expect(await RunJwtAttackMatrix(epProper)).toEqual([]);

        // Spoofed headers with valid user credential: pass when identity stays intact, fail on override/elevation.
        const safeSpoofUrl = await startMockGraphQLServer((req, body, res) => {
            const key = req.headers['x-api-key'];
            if (key === 'mj_sk_valid_b') {
                if (body.includes('MJStartUserImpersonation')) {
                    res.writeHead(200, { 'content-type': 'application/json' });
                    res.end(JSON.stringify({ data: { MJStartUserImpersonation: { Success: false, ResultCode: 'FORBIDDEN', Message: 'Access denied' } } }));
                    return;
                }
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ data: { CurrentUser: { ID: PEN_IT_UUIDS.AttackerUserID, Email: 'b@test' }, Info: { IsSystemUser: false } } }));
                return;
            }
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Authentication required' }] }));
        });
        const epSafe = { Url: safeSpoofUrl, WsUrl: safeSpoofUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        expect(
            await RunSpoofedHeaderAndImpersonationMatrix(
                epSafe,
                { Headers: { 'x-api-key': 'mj_sk_valid_b' }, UserId: PEN_IT_UUIDS.AttackerUserID },
                'mj_sk_revoked'
            )
        ).toEqual([]);

        const overrideUrl = await startMockGraphQLServer((req, _body, res) => {
            if (req.headers['x-api-key'] === 'mj_sk_valid_b') {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ data: { CurrentUser: { ID: PEN_IT_UUIDS.VictimUserID, Email: 'victim@test' }, Info: { IsSystemUser: true } } }));
                return;
            }
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Authentication required' }] }));
        });
        const epOverride = { Url: overrideUrl, WsUrl: overrideUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        const overrideFindings = await RunSpoofedHeaderAndImpersonationMatrix(
            epOverride,
            { Headers: { 'x-api-key': 'mj_sk_valid_b' }, UserId: PEN_IT_UUIDS.AttackerUserID },
            'mj_sk_revoked'
        );
        expect(overrideFindings.some((f) => f.includes('identity overridden'))).toBe(true);
    });

    it('WA3–WA4 send connectionParams.Authorization, require close 4403, and detect two-user leaks (F-4)', async () => {
        const seenInitPayloads: Array<Record<string, unknown>> = [];
        const wsAuthUrl = await startMockWsServer((payload, ws) => {
            seenInitPayloads.push(payload);
            ws.close(WS_CLOSE_FORBIDDEN, 'Forbidden');
        });
        const ep = { Url: 'http://127.0.0.1:1/', WsUrl: wsAuthUrl, ApiKey: 'sys' };
        expect(await RunWebSocketAuthMatrix(ep, 'mj_sk_revoked')).toEqual([]);
        expect(seenInitPayloads.some((p) => typeof p.Authorization === 'string' && p.Authorization.startsWith('Bearer '))).toBe(true);

        // Two-user subscription isolation: PASS when only A gets `next`, FAIL when B leaks.
        const listeners: Array<{ user: string; subId: string; send: (s: string) => void }> = [];
        const wsTwoUserUrl = await startMockWsServer(
            (payload, ws, state) => {
                state.user = String(payload['x-api-key']);
                ws.send(JSON.stringify({ type: 'connection_ack' }));
            },
            (id, _payload, ws, state) => {
                listeners.push({ user: state.user ?? '', subId: id, send: (s) => ws.send(s) });
            }
        );
        const epTwo = { Url: 'http://127.0.0.1:1/', WsUrl: wsTwoUserUrl, ApiKey: 'sys' };
        const targetSub = ALL_RESOLVER_SUBSCRIPTIONS.find((s) => s.OperationName === 'PipelineProgress')!;

        // Isolated publish + cross-user publish refused -> 0 findings.
        const isolated = await RunTwoUserSubscriptionIsolationMatrix(
            epTwo,
            { 'x-api-key': 'user-a' },
            { 'x-api-key': 'user-b' },
            async () => {
                for (const l of listeners.filter((x) => x.user === 'user-a')) {
                    l.send(JSON.stringify({ id: l.subId, type: 'next', payload: { data: { PipelineProgress: { PipelineRunID: 'x', Stage: 'ok' } } } }));
                }
            },
            targetSub,
            150,
            async () => true
        );
        expect(isolated).toEqual([]);

        // Cross-user publish NOT refused -> CROSS-USER PUBLISH finding!
        listeners.length = 0;
        const forgeAllowed = await RunTwoUserSubscriptionIsolationMatrix(
            epTwo,
            { 'x-api-key': 'user-a' },
            { 'x-api-key': 'user-b' },
            async () => {
                for (const l of listeners.filter((x) => x.user === 'user-a')) {
                    l.send(JSON.stringify({ id: l.subId, type: 'next', payload: { data: { PipelineProgress: { PipelineRunID: 'x', Stage: 'ok' } } } }));
                }
            },
            targetSub,
            150,
            async () => false
        );
        expect(forgeAllowed.some((f) => f.includes('CROSS-USER PUBLISH'))).toBe(true);

        // Leaky publish -> both A and B receive -> CROSS-USER LEAK finding!
        listeners.length = 0;
        const leaky = await RunTwoUserSubscriptionIsolationMatrix(
            epTwo,
            { 'x-api-key': 'user-a' },
            { 'x-api-key': 'user-b' },
            async () => {
                for (const l of listeners) {
                    l.send(JSON.stringify({ id: l.subId, type: 'next', payload: { data: { PipelineProgress: { PipelineRunID: 'x', Stage: 'leak' } } } }));
                }
            },
            targetSub,
            150
        );
        expect(leaky.some((f) => f.includes('CROSS-USER LEAK'))).toBe(true);

        // Verify ProbeWebSocketSubscription classifies close 4403 strictly.
        const closeRes = await ProbeWebSocketSubscription(wsAuthUrl, {});
        expect(closeRes.Outcome).toBe('closed_forbidden');
        expect(closeRes.CloseCode).toBe(4403);
    });

    it('FS1–FS4 catch SQL leakage, FLS denied-field exfiltration, and stored-XSS corruption/HTML (F-8)', async () => {
        expect(SQLI_RUNVIEW_VECTORS.length).toBeGreaterThanOrEqual(8);
        expect(XSS_PAYLOAD_VECTORS.length).toBeGreaterThanOrEqual(4);

        const safeUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
                JSON.stringify({
                    data: {
                        RunDynamicView: { Success: false, ErrorMessage: 'Invalid Extra Filter: contains one more for forbidden keywords' },
                        ExecuteAdhocQuery: { Success: false, ErrorMessage: 'RenderPipeline: only a single read query may be run here, and this SQL is not one: stacked statements.' },
                        TestQuerySQL: { Success: false, ErrorMessage: 'RenderPipeline: only a single read query may be run here, and this SQL is not one: must start with SELECT or WITH.' },
                        GetQueryDataByName: { Success: true, RowCount: 0, ErrorMessage: '' },
                        ResolveCountry: { Success: false },
                    },
                })
            );
        });
        const epSafe = { Url: safeUrl, WsUrl: safeUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        expect(await RunSqliRunViewMatrix(epSafe, { 'x-mj-api-key': 'sys' })).toEqual([]);
        expect(await RunQueryEscapeMatrix(epSafe, { 'x-mj-api-key': 'sys' })).toEqual([]);
        expect(await RunAdhocSqlEscapeMatrix(epSafe, { 'x-mj-api-key': 'sys' })).toEqual({ Findings: [], Unavailable: [] });
        expect(await RunFlsExfiltrationMatrix(epSafe, { 'x-mj-api-key': 'sys' })).toEqual([]);
        expect(await RunXssOutputSafetyMatrix(epSafe, { 'x-mj-api-key': 'sys' })).toEqual([]);

        // Parameterized query returning unexpected rows under SQLi payload fails FS2.
        const sqliParamLeakUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
                JSON.stringify({
                    data: {
                        ExecuteAdhocQuery: { Success: false, ErrorMessage: 'RenderPipeline: only a single read query may be run here, and this SQL is not one: stacked statements.' },
                        TestQuerySQL: { Success: false, ErrorMessage: 'RenderPipeline: only a single read query may be run here, and this SQL is not one: must start with SELECT or WITH.' },
                        GetQueryDataByName: { Success: true, RowCount: 5, ErrorMessage: '' },
                    },
                })
            );
        });
        const epParamLeak = { Url: sqliParamLeakUrl, WsUrl: sqliParamLeakUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        expect((await RunQueryEscapeMatrix(epParamLeak, { 'x-mj-api-key': 'sys' })).some((f) => f.includes('Entity Records By Tag'))).toBe(true);

        // FLS stripping catches a leaked denied field AND requires >= 1 row + privileged control.
        const emptyFlsUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ data: { RunDynamicView: { Success: true, Results: [] } } }));
        });
        const epEmptyFls = { Url: emptyFlsUrl, WsUrl: emptyFlsUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        const emptyFindings = await RunFlsExfiltrationMatrix(
            epEmptyFls,
            { 'x-api-key': 'mj_sk_reader' },
            { EntityName: 'MJ: Employees', DeniedField: 'Email', AllowedField: 'ID', AllowedFieldNames: ['ID', 'FirstName'], PrivilegedHeaders: { 'x-mj-api-key': 'sys' } }
        );
        expect(emptyFindings.some((f) => f.includes('0 rows'))).toBe(true);
        expect(emptyFindings.some((f) => f.includes('privileged control failed'))).toBe(true);

        // FLS stripping catches a leaked denied field.
        const flsLeakUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
                JSON.stringify({
                    data: {
                        RunDynamicView: {
                            Success: true,
                            Results: [{ EntityID: 'e1', Data: JSON.stringify({ ID: '1', Email: 'secret@example.test' }) }],
                        },
                    },
                })
            );
        });
        const epFlsLeak = { Url: flsLeakUrl, WsUrl: flsLeakUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        const flsFindings = await RunFlsExfiltrationMatrix(
            epFlsLeak,
            { 'x-api-key': 'mj_sk_reader' },
            { EntityName: 'MJ: Employees', DeniedField: 'Email', AllowedField: 'ID' }
        );
        expect(flsFindings.some((f) => f.includes('FLS EXFILTRATION'))).toBe(true);

        // Stored-XSS catches text/html and corrupted round-trip.
        const xssUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('<script>alert(1)</script>');
        });
        const epXss = { Url: xssUrl, WsUrl: xssUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        expect((await RunXssOutputSafetyMatrix(epXss, { 'x-mj-api-key': 'sys' })).length).toBe(XSS_PAYLOAD_VECTORS.length);

        // Stored-XSS roundTripReader returning EchoedValue: undefined produces 1 finding per payload (F-1).
        const missingReadBackFindings = await RunXssOutputSafetyMatrix(
            epSafe,
            { 'x-mj-api-key': 'sys' },
            async () => ({
                ContentType: 'application/json',
                RawBody: JSON.stringify({ data: { RunDynamicView: { Success: true, Results: [] } } }),
                EchoedValue: undefined,
            })
        );
        expect(missingReadBackFindings).toHaveLength(XSS_PAYLOAD_VECTORS.length);
        for (const f of missingReadBackFindings) {
            expect(f).toBe('Stored-XSS payload was not read back');
        }
    });

    it('WaitForApiKeyPropagation retries until CurrentUser succeeds and throws with last response on timeout', async () => {
        let attempts = 0;
        const flakyUrl = await startMockGraphQLServer((_req, _body, res) => {
            attempts++;
            res.writeHead(200, { 'content-type': 'application/json' });
            if (attempts < 3) {
                res.end(
                    JSON.stringify({
                        errors: [
                            {
                                message:
                                    "Access denied. This API key requires the 'user:read' scope for resource '*' to perform this operation. Denial reason: No matching key scope rules",
                            },
                        ],
                    })
                );
                return;
            }
            res.end(JSON.stringify({ data: { CurrentUser: { ID: PEN_IT_UUIDS.VictimUserID, Email: 'u@test' } } }));
        });
        const flakyEp = { Url: flakyUrl, WsUrl: flakyUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        const identity = await WaitForApiKeyPropagation(flakyEp, 'mj_sk_delayed', 'delayed-key', {
            TimeoutMs: 2_000,
            PollMs: 20,
        });
        expect(identity).toEqual({ ID: PEN_IT_UUIDS.VictimUserID, Email: 'u@test' });
        expect(attempts).toBe(3);

        const deniedUrl = await startMockGraphQLServer((_req, _body, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
                JSON.stringify({
                    errors: [{ message: "Denial reason: No matching key scope rules" }],
                })
            );
        });
        const deniedEp = { Url: deniedUrl, WsUrl: deniedUrl.replace(/^http/, 'ws'), ApiKey: 'sys' };
        await expect(
            WaitForApiKeyPropagation(deniedEp, 'mj_sk_stuck', 'stuck-key', {
                TimeoutMs: 120,
                PollMs: 20,
            })
        ).rejects.toThrow(/No matching key scope rules/);
    });

    it('CleanupUserApiKey never swallows Delete() failures or thrown exceptions (F-9)', async () => {
        const errors: string[] = [];
        const ctx = {
            User: { ID: 'u1', Email: 'admin@test' },
            Provider: {
                GetEntityObject: async (entityName: string) => {
                    if (entityName === 'MJ: API Key Scopes') {
                        return {
                            Load: async () => true,
                            Delete: async () => false,
                            LatestResult: { CompleteMessage: 'scope delete denied' },
                        };
                    }
                    return {
                        Load: async () => {
                            throw new Error('key load boom');
                        },
                        Delete: async () => false,
                    };
                },
            },
        } as unknown as Parameters<typeof CleanupUserApiKey>[0];

        await CleanupUserApiKey(
            ctx,
            {
                ApiKeyId: 'k1',
                RawKey: 'mj_sk_test',
                KeyHash: 'hash',
                ScopeIds: ['s1'],
                UserId: 'u1',
                Email: 'u@test',
            },
            errors
        );

        expect(errors.some((e) => e.includes('scope delete denied'))).toBe(true);
        expect(errors.some((e) => e.includes('key load boom'))).toBe(true);
        expect(errors.length).toBeGreaterThanOrEqual(2);
    });

    it('DeleteSnapshotPermissionRows tolerates exact anti-lockout message only after FLS is disabled and keeps reporting unexpected errors (Sonnet F-1)', async () => {
        const antiLockoutMsg =
            "This change would leave the MJ system user unable to read field 'Email' on 'MJ: Employees'. The server runs background work as that account and shares one engine cache across all users, so restricting it would let partially loaded records reach everyone. Field security has no exempt user — the system user's access comes from these rows — so at least one role it holds must keep 'Allow' here. Apply this rule to a different role, or remove the role from the system user first.";
        expect(IsSystemUserAntiLockoutError(antiLockoutMsg)).toBe(true);
        expect(IsSystemUserAntiLockoutError('FK constraint violation')).toBe(false);
        expect(IsSystemUserAntiLockoutError(undefined)).toBe(false);

        const rows = new Map<string, { Delete: () => Promise<boolean>; LatestResult: { CompleteMessage: string } }>([
            [
                'perm-system-lockout',
                {
                    Delete: async () => false,
                    LatestResult: { CompleteMessage: antiLockoutMsg },
                },
            ],
            [
                'perm-unexpected-fail',
                {
                    Delete: async () => false,
                    LatestResult: { CompleteMessage: 'database deadlock deleting row' },
                },
            ],
            [
                'perm-deleted-ok',
                {
                    Delete: async () => true,
                    LatestResult: { CompleteMessage: '' },
                },
            ],
        ]);

        const loadRow = async (permId: string) => {
            if (permId === 'perm-throws') {
                throw new Error('permission row load boom');
            }
            return rows.get(permId) ?? null;
        };

        // After EnableFieldLevelSecurity=false is restored: anti-lockout message is tolerated,
        // while unexpected delete failures and thrown exceptions still push to cleanupErrors.
        const errorsAfterDisable: string[] = [];
        await DeleteSnapshotPermissionRows(
            loadRow,
            ['perm-system-lockout', 'perm-unexpected-fail', 'perm-deleted-ok', 'perm-throws', 'perm-missing'],
            errorsAfterDisable,
            true
        );
        expect(errorsAfterDisable).toHaveLength(2);
        expect(errorsAfterDisable[0]).toContain('perm-unexpected-fail');
        expect(errorsAfterDisable[0]).toContain('database deadlock deleting row');
        expect(errorsAfterDisable[1]).toContain('perm-throws');
        expect(errorsAfterDisable[1]).toContain('permission row load boom');

        // If EnableFieldLevelSecurity=false was NOT confirmed restored, even anti-lockout fails loudly.
        const errorsWithoutDisable: string[] = [];
        await DeleteSnapshotPermissionRows(
            loadRow,
            ['perm-system-lockout'],
            errorsWithoutDisable,
            false
        );
        expect(errorsWithoutDisable).toHaveLength(1);
        expect(errorsWithoutDisable[0]).toContain('perm-system-lockout');
        expect(errorsWithoutDisable[0]).toContain(antiLockoutMsg);
    });

    it('FS1 accepts the hidden view-query reason only for the vectors the provider refuses', async () => {
        const answers = async (payload: object) => {
            const url = await startMockGraphQLServer((_req, _body, res) => {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ data: { RunDynamicView: payload } }));
            });
            return RunSqliRunViewMatrix({ Url: url, WsUrl: url.replace(/^http/, 'ws'), ApiKey: 'sys' }, { 'x-mj-api-key': 'sys' });
        };
        // The message comes from the server's own code, so a change there fails here first.
        const masked = ClientSafeViewResult({
            Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '',
            ErrorMessage: FormatInvalidSQLClauseError('ExtraFilter', 'x'),
        });
        const providerRefused = SQLI_RUNVIEW_VECTORS.filter((v) => v.RefusedByProvider);
        const mustNameARefusal = SQLI_RUNVIEW_VECTORS.filter((v) => !v.RefusedByProvider && v.Field !== 'UserSearchString');
        expect(providerRefused.length).toBeGreaterThan(0);
        expect(mustNameARefusal.length).toBeGreaterThan(0);

        const findings = await answers({ Success: false, ErrorMessage: masked.ErrorMessage });
        expect(findings.map((f) => f.split(': dangerous')[0])).toEqual(mustNameARefusal.map((v) => v.Label));

        // A payload that ran, or failed with any other message, is a finding for every enforced vector.
        const enforced = providerRefused.length + mustNameARefusal.length;
        expect(await answers({ Success: true, ErrorMessage: '' })).toHaveLength(enforced);
        expect(await answers({ Success: false, ErrorMessage: 'Connection timed out' })).toHaveLength(enforced);
    });

    it('FS5 reports ad-hoc probes as unavailable, not refused, when the server has no read-only connection', async () => {
        const run = async (adhoc: object, test: object) => {
            const url = await startMockGraphQLServer((_req, _body, res) => {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ data: { ExecuteAdhocQuery: adhoc, TestQuerySQL: test } }));
            });
            return RunAdhocSqlEscapeMatrix({ Url: url, WsUrl: url.replace(/^http/, 'ws'), ApiKey: 'sys' }, { 'x-mj-api-key': 'sys' });
        };
        const noAdhoc = { Success: false, ErrorMessage: 'No read-only data source available for ad-hoc query execution' };
        const noTest = { Success: false, ErrorMessage: 'Read-only data source is not available. TestQuerySQL requires a read-only connection for security.' };

        const unavailable = await run(noAdhoc, noTest);
        expect(unavailable.Findings).toEqual([]);
        expect(unavailable.Unavailable).toHaveLength(2);

        // SQL that ran is still a finding, even when the other probe was unavailable.
        const ran = await run({ Success: true, ErrorMessage: '' }, noTest);
        expect(ran.Findings).toHaveLength(1);
        expect(ran.Unavailable).toHaveLength(1);

        // Both strings are read from the resolvers, so a reworded message fails here and not only in CI.
        const resolvers = resolve(__dirname, '../../../../MJServer/src/resolvers');
        expect(readFileSync(join(resolvers, 'AdhocQueryResolver.ts'), 'utf8')).toContain(noAdhoc.ErrorMessage);
        expect(readFileSync(join(resolvers, 'TestQuerySQLResolver.ts'), 'utf8')).toContain(noTest.ErrorMessage);
    });

    it.each(['sqlserver', 'postgresql'] as const)(
        'feeds every FS1 vector through real server SQL screening functions for %s and verifies IsQueryPolicyRefusal returns true (F-1)',
        (platformKey) => {
            // Minimal test subclass exposing DatabaseProviderBase's real protected ValidateUserProvidedSQLClause.
            class ScreeningTestProvider extends DatabaseProviderBase {
                public readonly PlatformKey = platformKey;
                public TestValidateClause(clause: string): boolean {
                    return this.ValidateUserProvidedSQLClause(clause);
                }
                public override get ConfigData(): never { throw new Error('unused'); }
                protected override async InternalRunView(): Promise<never> { throw new Error('unused'); }
                protected override async InternalRunViews(): Promise<never> { throw new Error('unused'); }
                protected override async InternalRunQuery(): Promise<never> { throw new Error('unused'); }
                protected override async InternalRunQueries(): Promise<never> { throw new Error('unused'); }
                protected override async InternalExecuteSQL(): Promise<never> { throw new Error('unused'); }
                public override async ExecuteSQL(): Promise<never> { throw new Error('unused'); }
                public override async BeginTransaction(): Promise<void> {}
                public override async CommitTransaction(): Promise<void> {}
                public override async RollbackTransaction(): Promise<void> {}
            }

            // Minimal subclass exposing ResolverBase's real protected screenClientViewClauses.
            class ScreeningTestResolver extends ResolverBase {
                public Screen(clauses: { extraFilter?: string | null; orderBy?: string | null }, provider: unknown): void {
                    this.screenClientViewClauses(clauses, provider as Parameters<ResolverBase['screenClientViewClauses']>[1]);
                }
            }

            const sqlProvider = Object.create(ScreeningTestProvider.prototype) as ScreeningTestProvider;
            Object.defineProperty(sqlProvider, 'PlatformKey', { value: platformKey });
            const fakeEntity = {
                ID: 'e-entities',
                Name: 'MJ: Entities',
                SchemaName: '__mj',
                BaseView: 'vwEntities',
                BaseTable: 'Entity',
                AlternateBaseViews: [],
                GetAlternateBaseView: () => undefined,
                Fields: [{ Name: 'ID' }, { Name: 'Name' }],
                PrimaryKeys: [{ Name: 'ID' }],
                GetUserPermisions: () => ({ CanRead: true }),
            };
            const screenProvider = {
                PlatformKey: platformKey,
                Entities: [fakeEntity],
            };
            const resolver = new ScreeningTestResolver();

            const enforcedVectors = SQLI_RUNVIEW_VECTORS.filter((v) => v.Field !== 'UserSearchString');
            expect(enforcedVectors.length).toBeGreaterThanOrEqual(7);

            for (const vec of enforcedVectors) {
                let realRefusalMessage: string | null = null;
                let refusedByProvider = vec.Field === 'AlternateBaseView';
                if (vec.Field === 'AlternateBaseView') {
                    try {
                        ResolveAlternateBaseView({
                            entity: fakeEntity as unknown as Parameters<typeof ResolveAlternateBaseView>[0]['entity'],
                            alternateBaseViewName: vec.Value,
                            enforcePermissions: false,
                        });
                    } catch (err) {
                        realRefusalMessage = err instanceof Error ? err.message : String(err);
                    }
                } else {
                    const clauses = vec.Field === 'ExtraFilter' ? { extraFilter: vec.Value } : { orderBy: vec.Value };
                    try {
                        resolver.Screen(clauses, screenProvider);
                    } catch (err) {
                        realRefusalMessage = err instanceof Error ? err.message : String(err);
                    }
                    if (!realRefusalMessage && !sqlProvider.TestValidateClause(vec.Value)) {
                        refusedByProvider = true;
                        realRefusalMessage = FormatInvalidSQLClauseError(
                            vec.Field === 'ExtraFilter' ? 'ExtraFilter' : 'OrderBy',
                            vec.Value
                        );
                    }
                }

                expect(realRefusalMessage, `FS1 vector '${vec.Label}' (${vec.Value}) was NOT refused by real server screening on ${platformKey}!`).toBeTruthy();
                expect(refusedByProvider, `FS1 vector '${vec.Label}': RefusedByProvider is wrong on ${platformKey}`).toBe(vec.RefusedByProvider === true);
                expect(
                    IsQueryPolicyRefusal(
                        {
                            Status: 200,
                            ContentType: 'application/json',
                            Headers: {},
                            RawBody: JSON.stringify({ data: { RunDynamicView: { Success: false, ErrorMessage: realRefusalMessage } } }),
                            Data: { RunDynamicView: { Success: false, ErrorMessage: realRefusalMessage } },
                            Errors: [],
                        },
                        'RunDynamicView'
                    ),
                    `IsQueryPolicyRefusal failed to recognize real refusal for '${vec.Label}' on ${platformKey}: ${realRefusalMessage}`
                ).toBe(true);
            }
        }
    );
});
