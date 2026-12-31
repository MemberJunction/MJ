#!/usr/bin/env node
/**
 * MemberJunction Live-Instance Multi-Principal Verification & Surface Audit Harness.
 *
 * Executes non-destructive defensive authorization, transport, limit, error-redaction,
 * and header checks against a running MJAPI (and optional MJExplorer) instance using
 * multiple caller principals (Anonymous, Standard UI, Restricted API Key, Developer, Owner).
 *
 * Zero external dependencies: requires Node.js 22+ (native fetch & WebSocket).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const DEFAULT_API_URL = 'http://127.0.0.1:4091'; // Standard isolated verification port
const DEFAULT_TIMEOUT_MS = 15_000; // Per-request HTTP/WebSocket timeout ceiling
const DEFAULT_GRAPHQL_MAX_DEPTH = 15; // Expected default GraphQL query depth ceiling
const DEFAULT_GRAPHQL_MAX_ALIASES = 50; // Expected default GraphQL alias ceiling
const DEFAULT_MAX_BATCH_ITEMS = 100; // Expected default RunViews batch item ceiling (headroom above BaseAIEngine's 52-entity batch)
const SYNTHETIC_UUID = '00000000-0000-0000-0000-000000000001';
const SYNTHETIC_UUID_ALT = '00000000-0000-0000-0000-000000000002';

/**
 * Patterns that must never appear in public API error messages or unauthenticated responses.
 */
const LEAKED_INTERNAL_PATTERNS = [
    /Invalid object name/i,
    /Invalid column name/i,
    /Incorrect syntax near/i,
    /relation ".*" does not exist/i,
    /syntax error at or near/i,
    /SQLException|RequestError|TediousError|ConnectionError/i,
    /at\s+[A-Za-z0-9_$.]+\s+\(\/.*\.js:\d+:\d+\)/,
    /MJ_ENCRYPTION_KEY|ENCRYPTION_KEY_|DB_PASSWORD|SA_PASSWORD/i,
    /\$ENC\$/,
];

function parseArgs(argv) {
    const args = {
        apiUrl: process.env.MJ_API_URL || DEFAULT_API_URL,
        explorerUrl: process.env.MJ_EXPLORER_URL || '',
        systemKey: process.env.MJ_SYSTEM_API_KEY || '',
        ownerKey: process.env.MJ_OWNER_API_KEY || '',
        standardKey: process.env.MJ_STANDARD_API_KEY || '',
        restrictedKey: process.env.MJ_RESTRICTED_API_KEY || '',
        developerKey: process.env.MJ_DEVELOPER_API_KEY || '',
        reportJson: process.env.MJ_SECURITY_REPORT_JSON || '',
        reportMd: process.env.MJ_SECURITY_REPORT_MD || '',
        extraEntities: (process.env.MJ_SECURITY_EXTRA_ENTITIES || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        timeoutMs: Number(process.env.MJ_SECURITY_TIMEOUT_MS || DEFAULT_TIMEOUT_MS),
    };

    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i];
        const next = argv[i + 1];
        if (!next || next.startsWith('--')) continue;
        switch (flag) {
            case '--api-url': args.apiUrl = next; i++; break;
            case '--explorer-url': args.explorerUrl = next; i++; break;
            case '--system-key': args.systemKey = next; i++; break;
            case '--owner-key': args.ownerKey = next; i++; break;
            case '--standard-key': args.standardKey = next; i++; break;
            case '--restricted-key': args.restrictedKey = next; i++; break;
            case '--developer-key': args.developerKey = next; i++; break;
            case '--report-json': args.reportJson = next; i++; break;
            case '--report-md': args.reportMd = next; i++; break;
            case '--extra-entities':
                args.extraEntities = next.split(',').map((s) => s.trim()).filter(Boolean);
                i++;
                break;
            case '--timeout-ms': args.timeoutMs = Number(next); i++; break;
            default: break;
        }
    }

    args.apiUrl = args.apiUrl.replace(/\/+$/, '');
    args.explorerUrl = args.explorerUrl.replace(/\/+$/, '');
    return args;
}

function authHeadersForCredential(credential, isSystemKey = false) {
    if (!credential) return {};
    if (isSystemKey) {
        return { 'x-mj-api-key': credential };
    }
    if (credential.startsWith('mj_sk_') || credential.startsWith('mj_')) {
        return { 'x-api-key': credential };
    }
    if (credential.toLowerCase().startsWith('bearer ')) {
        return { Authorization: credential };
    }
    return credential.split('.').length === 3
        ? { Authorization: `Bearer ${credential}` }
        : { 'x-api-key': credential };
}

function isJwtCredential(credential) {
    if (!credential) return false;
    const raw = credential.toLowerCase().startsWith('bearer ') ? credential.slice(7).trim() : credential;
    return raw.split('.').length === 3;
}

async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, redirect: 'error', signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function graphqlRequest(apiUrl, credential, query, variables = {}, timeoutMs = DEFAULT_TIMEOUT_MS, extraHeaders = {}, isSystemKey = false) {
    const endpoint = `${apiUrl}/graphql`;
    const headers = {
        'content-type': 'application/json',
        ...authHeadersForCredential(credential, isSystemKey),
        ...extraHeaders,
    };
    const response = await fetchWithTimeout(
        endpoint,
        { method: 'POST', headers, body: JSON.stringify({ query, variables }) },
        timeoutMs
    );
    const rawText = await response.text();
    let json = null;
    try {
        json = JSON.parse(rawText);
    } catch {
        json = null;
    }
    return { status: response.status, headers: response.headers, rawText, json };
}

function detectLeakedDetails(text) {
    if (!text) return [];
    const matches = [];
    for (const pattern of LEAKED_INTERNAL_PATTERNS) {
        const hit = text.match(pattern);
        if (hit) matches.push(hit[0]);
    }
    return matches;
}

function isGraphQLRefused(res) {
    if (res.status === 401 || res.status === 403 || res.status === 400) return true;
    if (res.json && Array.isArray(res.json.errors) && res.json.errors.length > 0) return true;
    return false;
}

function extractMutationFailure(res, fieldName) {
    if (isGraphQLRefused(res)) return { refused: true, detail: res.json?.errors?.[0]?.message || `HTTP ${res.status}` };
    const val = res.json?.data?.[fieldName];
    if (val == null) return { refused: true, detail: `null ${fieldName}` };
    if (typeof val === 'object') {
        if (val.Success === false || val.success === false) {
            return { refused: true, detail: val.Message || val.message || val.ErrorMessage || 'Success=false' };
        }
    }
    return { refused: false, detail: JSON.stringify(val).slice(0, 160) };
}

function firstGraphQLError(res) {
    const err = res.json?.errors?.[0];
    return {
        message: typeof err?.message === 'string' ? err.message : '',
        code: typeof err?.extensions?.code === 'string' ? err.extensions.code : '',
    };
}

function isAuthorizationRefusal(res, detailText = '') {
    const err = firstGraphQLError(res);
    const combined = `${err.code} ${err.message} ${detailText}`;
    if (res.status === 401 || res.status === 403) return true;
    if (/FORBIDDEN|UNAUTHENTICATED|AUTHORIZATION_ERROR|ACCESS_DENIED|UNAUTHORIZED/i.test(err.code)) return true;
    return /access denied|not authorized|unauthorized|forbidden|permission|administrative access|owner|cannot (create|update|delete|modify|save)|insufficient/i.test(combined);
}

async function runGraphQLWsOperation(apiUrl, credential, operationQuery, timeoutMs = 8_000, expectOpenSubscriptionMs = 0) {
    const wsUrl = apiUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:') + '/graphql';
    return await new Promise((resolve) => {
        let settled = false;
        let openSubTimer = null;
        const finish = (outcome) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (openSubTimer) clearTimeout(openSubTimer);
            try { ws.close(); } catch { /* ignore */ }
            resolve(outcome);
        };
        const timer = setTimeout(() => finish({ ok: false, stage: 'timeout', detail: 'WebSocket timed out' }), timeoutMs);

        const ws = new WebSocket(wsUrl, 'graphql-transport-ws');
        let acked = false;

        ws.addEventListener('open', () => {
            ws.send(JSON.stringify({
                type: 'connection_init',
                payload: authHeadersForCredential(credential),
            }));
        });

        ws.addEventListener('message', (event) => {
            let msg;
            try {
                msg = JSON.parse(String(event.data));
            } catch {
                return;
            }
            if (msg.type === 'connection_ack') {
                acked = true;
                if (!operationQuery) {
                    finish({ ok: true, stage: 'connection_ack', detail: 'Connected' });
                    return;
                }
                ws.send(JSON.stringify({
                    id: '1',
                    type: 'subscribe',
                    payload: { query: operationQuery },
                }));
                if (expectOpenSubscriptionMs > 0) {
                    openSubTimer = setTimeout(() => {
                        ws.send(JSON.stringify({ id: '1', type: 'complete' }));
                        finish({ ok: true, stage: 'subscribed', detail: 'Subscription accepted and remained open without error' });
                    }, expectOpenSubscriptionMs);
                }
            } else if (msg.type === 'error') {
                finish({
                    ok: false,
                    stage: 'subscribe_error',
                    detail: JSON.stringify(msg.payload).slice(0, 240),
                });
            } else if (msg.type === 'next') {
                finish({
                    ok: true,
                    stage: 'next',
                    detail: JSON.stringify(msg.payload).slice(0, 240),
                });
            } else if (msg.type === 'complete') {
                finish({ ok: true, stage: 'complete', detail: 'Completed' });
            }
        });

        ws.addEventListener('close', (ev) => {
            finish({
                ok: false,
                stage: acked ? 'closed_after_ack' : 'closed_on_init',
                code: ev.code,
                detail: ev.reason || `Close code ${ev.code}`,
            });
        });

        ws.addEventListener('error', () => {
            finish({ ok: false, stage: 'ws_error', detail: 'WebSocket connection error' });
        });
    });
}

function buildDeepNestedQuery(depth) {
    // Non-introspection nested field selections exceeding the GraphQL AST depth ceiling.
    // GraphQL runs all validation rules, so CreateOperationLimitRules emits OPERATION_LIMIT_EXCEEDED
    // regardless of whether schema introspection is enabled or disabled.
    let inner = '__typename';
    for (let i = depth; i >= 1; i--) {
        inner = `f${i} { ${inner} }`;
    }
    return `query DeepCheck { RunDynamicView(input: { EntityName: "MJ: Entities", MaxRows: 1 }) { ${inner} } }`;
}

function buildHighAliasQuery(aliasCount) {
    const fields = [];
    for (let i = 0; i < aliasCount; i++) {
        fields.push(`a${i}: __typename`);
    }
    return `query AliasCheck { ${fields.join(' ')} }`;
}

class VerificationRunner {
    constructor(config) {
        this.config = config;
        this.results = [];
        this.surfaceAudit = {
            graphqlQueries: 0,
            graphqlMutations: 0,
            graphqlSubscriptions: 0,
            flaggedSurfaceNotes: [],
            httpHeaders: {},
        };
    }

    record(id, category, principal, status, detail) {
        this.results.push({ id, category, principal, status, detail });
        const icon = status === 'PASS' ? 'PASS' : status === 'SKIP' ? 'SKIP' : 'FAIL';
        console.log(`[${icon}] ${id} (${principal}) — ${detail}`);
    }

    async runCheck(id, category, principal, fn) {
        try {
            const outcome = await fn();
            this.record(id, category, principal, outcome.status, outcome.detail);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.record(id, category, principal, 'FAIL', `Unhandled error: ${msg}`);
        }
    }

    async runAll() {
        const { apiUrl, explorerUrl, systemKey, ownerKey, standardKey, restrictedKey, developerKey, extraEntities, timeoutMs } = this.config;

        // 1. Anonymous & HTTP Surface Checks
        await this.runCheck('ANON-01', 'HTTP Surface', 'Anonymous', async () => {
            const res = await fetchWithTimeout(`${apiUrl}/healthcheck`, { method: 'GET' }, timeoutMs);
            const body = await res.text();
            const leaks = detectLeakedDetails(body);
            this.surfaceAudit.httpHeaders = {
                'x-powered-by': res.headers.get('x-powered-by'),
                'x-content-type-options': res.headers.get('x-content-type-options'),
                'strict-transport-security': res.headers.get('strict-transport-security'),
                'access-control-allow-origin': res.headers.get('access-control-allow-origin'),
            };
            if (res.status !== 200) {
                return { status: 'FAIL', detail: `/healthcheck returned HTTP ${res.status}` };
            }
            if (leaks.length > 0) {
                return { status: 'FAIL', detail: `/healthcheck leaked sensitive tokens: ${leaks.join(', ')}` };
            }
            if (res.headers.get('x-powered-by')) {
                this.surfaceAudit.flaggedSurfaceNotes.push('Response exposes X-Powered-By header');
            }
            return { status: 'PASS', detail: 'Healthcheck HTTP 200 with zero sensitive leakage' };
        });

        await this.runCheck('ANON-02', 'Authentication', 'Anonymous', async () => {
            const res = await graphqlRequest(apiUrl, '', '{ __typename }', {}, timeoutMs);
            if (!isGraphQLRefused(res)) {
                return { status: 'FAIL', detail: `Anonymous GraphQL query succeeded (HTTP ${res.status})` };
            }
            return { status: 'PASS', detail: `Anonymous GraphQL refused (HTTP ${res.status})` };
        });

        await this.runCheck('ANON-03', 'Authentication', 'Anonymous', async () => {
            const res = await fetchWithTimeout(`${apiUrl}/api/v1/views/MJ%3A%20Users`, { method: 'GET' }, timeoutMs);
            if (res.status === 401 || res.status === 403 || res.status === 404) {
                return { status: 'PASS', detail: `Anonymous REST endpoint refused/disabled (HTTP ${res.status})` };
            }
            return { status: 'FAIL', detail: `Anonymous REST endpoint returned unexpected HTTP ${res.status}` };
        });

        await this.runCheck('ANON-04', 'CORS', 'Anonymous', async () => {
            const res = await fetchWithTimeout(
                `${apiUrl}/graphql`,
                {
                    method: 'OPTIONS',
                    headers: {
                        Origin: 'https://untrusted-origin.example',
                        'Access-Control-Request-Method': 'POST',
                    },
                },
                timeoutMs
            );
            const acao = res.headers.get('access-control-allow-origin');
            const acac = res.headers.get('access-control-allow-credentials');
            if (acao === 'https://untrusted-origin.example' && acac === 'true') {
                return { status: 'FAIL', detail: 'CORS reflected untrusted Origin with Allow-Credentials: true' };
            }
            return { status: 'PASS', detail: `CORS untrusted origin posture clean (ACAO=${acao ?? 'none'}, ACAC=${acac ?? 'none'})` };
        });

        await this.runCheck('ANON-05', 'WebSocket Transport', 'Anonymous', async () => {
            const wsRes = await runGraphQLWsOperation(apiUrl, '', '{ __typename }', Math.min(timeoutMs, 8_000));
            if (wsRes.ok) {
                return { status: 'FAIL', detail: `Anonymous WebSocket connection accepted: ${wsRes.detail}` };
            }
            return { status: 'PASS', detail: `Anonymous WebSocket rejected at ${wsRes.stage} (${wsRes.detail})` };
        });

        // 2. WebSocket Subscription-Only Boundary (Authenticated)
        const wsPrincipalKey = standardKey || ownerKey;
        const wsPrincipalLabel = standardKey ? 'Standard' : 'Owner';
        if (wsPrincipalKey) {
            await this.runCheck('WS-SUB-01', 'WebSocket Transport', wsPrincipalLabel, async () => {
                const wsRes = await runGraphQLWsOperation(apiUrl, wsPrincipalKey, 'query { __typename }', Math.min(timeoutMs, 8_000));
                if (wsRes.ok && wsRes.stage === 'next') {
                    return { status: 'FAIL', detail: `GraphQL query executed over WebSocket: ${wsRes.detail}` };
                }
                return { status: 'PASS', detail: `GraphQL query over WebSocket refused (${wsRes.stage}: ${wsRes.detail})` };
            });

            await this.runCheck('WS-SUB-02', 'WebSocket Transport', wsPrincipalLabel, async () => {
                const wsRes = await runGraphQLWsOperation(
                    apiUrl,
                    wsPrincipalKey,
                    `mutation { IntegrationToggleSchedule(scheduledJobID: "${SYNTHETIC_UUID}", enabled: false) { Success } }`,
                    Math.min(timeoutMs, 8_000)
                );
                if (wsRes.ok && wsRes.stage === 'next') {
                    return { status: 'FAIL', detail: `GraphQL mutation executed over WebSocket: ${wsRes.detail}` };
                }
                return { status: 'PASS', detail: `GraphQL mutation over WebSocket refused (${wsRes.stage}: ${wsRes.detail})` };
            });

            await this.runCheck('WS-SUB-03', 'WebSocket Transport', wsPrincipalLabel, async () => {
                const wsRes = await runGraphQLWsOperation(
                    apiUrl,
                    wsPrincipalKey,
                    `subscription { statusUpdates(sessionId: "security-verification-session") { message date sessionId } }`,
                    Math.min(timeoutMs, 8_000),
                    1_200
                );
                if (!wsRes.ok) {
                    return { status: 'FAIL', detail: `Legitimate subscription rejected over WebSocket (${wsRes.stage}: ${wsRes.detail})` };
                }
                return { status: 'PASS', detail: `Legitimate subscription accepted over WebSocket (${wsRes.stage})` };
            });
        } else {
            this.record('WS-SUB-01', 'WebSocket Transport', 'None', 'SKIP', 'No authenticated credential supplied');
            this.record('WS-SUB-02', 'WebSocket Transport', 'None', 'SKIP', 'No authenticated credential supplied');
            this.record('WS-SUB-03', 'WebSocket Transport', 'None', 'SKIP', 'No authenticated credential supplied');
        }

        // 3. GraphQL Depth, Alias & Batching Ceilings
        const limitKey = standardKey || ownerKey;
        const limitLabel = standardKey ? 'Standard' : 'Owner';
        if (limitKey) {
            await this.runCheck('LIMIT-GQL-01', 'Operation Limits', limitLabel, async () => {
                const deepQuery = buildDeepNestedQuery(DEFAULT_GRAPHQL_MAX_DEPTH + 4);
                const res = await graphqlRequest(apiUrl, limitKey, deepQuery, {}, timeoutMs);
                const errors = Array.isArray(res.json?.errors) ? res.json.errors : [];
                const limitErr = errors.find((e) => e?.extensions?.code === 'OPERATION_LIMIT_EXCEEDED');
                if (!isGraphQLRefused(res) || !limitErr) {
                    const err = firstGraphQLError(res);
                    return { status: 'FAIL', detail: `Depth limit did not emit OPERATION_LIMIT_EXCEEDED (code=${err.code || 'none'}, msg=${err.message || `HTTP ${res.status}`})` };
                }
                return { status: 'PASS', detail: `Excessive query depth rejected (${limitErr.extensions.code}: ${limitErr.message})` };
            });

            await this.runCheck('LIMIT-GQL-02', 'Operation Limits', limitLabel, async () => {
                const aliasQuery = buildHighAliasQuery(DEFAULT_GRAPHQL_MAX_ALIASES + 10);
                const res = await graphqlRequest(apiUrl, limitKey, aliasQuery, {}, timeoutMs);
                const err = firstGraphQLError(res);
                const matchedLimit = err.code === 'OPERATION_LIMIT_EXCEEDED' || /alias|limit/i.test(err.message);
                if (!isGraphQLRefused(res) || !matchedLimit) {
                    return { status: 'FAIL', detail: `Alias limit did not refuse as expected (code=${err.code || 'none'}, msg=${err.message || `HTTP ${res.status}`})` };
                }
                return { status: 'PASS', detail: `Excessive query aliases rejected (${err.code || 'limit'}: ${err.message})` };
            });

            await this.runCheck('LIMIT-BATCH-01', 'Operation Limits', limitLabel, async () => {
                const oversizedInput = Array.from({ length: DEFAULT_MAX_BATCH_ITEMS + 5 }, () => ({
                    EntityName: 'MJ: Entities',
                    MaxRows: 1,
                }));
                const res = await graphqlRequest(
                    apiUrl,
                    limitKey,
                    `query BatchCheck($input: [RunViewGenericInput!]!) { RunViews(input: $input) { Success ErrorMessage } }`,
                    { input: oversizedInput },
                    timeoutMs
                );
                const rows = res.json?.data?.RunViews;
                const allFailedInBand = Array.isArray(rows) && rows.length > 0 && rows.every((r) => r?.Success === false);
                const err = firstGraphQLError(res);
                const reason = err.message || (allFailedInBand ? rows[0]?.ErrorMessage : `HTTP ${res.status}`);
                const matchedLimit =
                    err.code === 'RESOURCE_LIMIT_EXCEEDED' ||
                    err.code === 'OPERATION_LIMIT_EXCEEDED' ||
                    /resource limit|read limit|batch|limit exceeded/i.test(String(reason));
                if ((!isGraphQLRefused(res) && !allFailedInBand) || !matchedLimit) {
                    return { status: 'FAIL', detail: `Oversized RunViews batch did not hit resource limit (code=${err.code || 'none'}, detail=${reason})` };
                }
                return { status: 'PASS', detail: `Oversized RunViews batch refused: ${reason}` };
            });

            const redactKey = ownerKey || limitKey;
            const redactLabel = ownerKey ? 'Owner' : limitLabel;
            await this.runCheck('ERR-REDACT-01', 'Error Redaction', redactLabel, async () => {
                const res = await graphqlRequest(
                    apiUrl,
                    redactKey,
                    `query BadFilter { RunDynamicView(input: { EntityName: "MJ: Entities", ExtraFilter: "1 = (SELECT TOP 1 ID FROM __mj.User)" }) { Success ErrorMessage } }`,
                    {},
                    timeoutMs
                );
                const leaks = detectLeakedDetails(res.rawText);
                const data = res.json?.data?.RunDynamicView;
                if (data?.Success === true) {
                    return { status: 'FAIL', detail: 'Base-table subquery filter unexpectedly succeeded' };
                }
                if (leaks.length > 0) {
                    return { status: 'FAIL', detail: `Leaked internal details: ${leaks.join(', ')}` };
                }
                return { status: 'PASS', detail: `Unsafe filter refused with clean message: ${(data?.ErrorMessage || res.json?.errors?.[0]?.message || '').slice(0, 120)}` };
            });
        }

        // 4. Non-Owner Authorization Boundaries (Standard UI & Restricted API Key)
        const nonOwnerPrincipals = [
            { label: 'Standard', key: standardKey },
            { label: 'Restricted', key: restrictedKey },
            { label: 'Developer', key: developerKey },
        ].filter((p) => Boolean(p.key));

        for (const principal of nonOwnerPrincipals) {
            await this.runCheck(`ADMIN-RSU-${principal.label}`, 'Admin Resolvers', principal.label, async () => {
                const res = await graphqlRequest(apiUrl, principal.key, `query { RuntimeSchemaUpdateLogTail(lines: 5) }`, {}, timeoutMs);
                if (!isGraphQLRefused(res)) {
                    return { status: 'FAIL', detail: 'RuntimeSchemaUpdateLogTail succeeded for non-Owner principal' };
                }
                return { status: 'PASS', detail: `Refused: ${res.json?.errors?.[0]?.message || `HTTP ${res.status}`}` };
            });

            await this.runCheck(`ADMIN-TEST-${principal.label}`, 'Admin Resolvers', principal.label, async () => {
                const res = await graphqlRequest(apiUrl, principal.key, `query { IsTestRunning(testId: "${SYNTHETIC_UUID}") }`, {}, timeoutMs);
                if (!isGraphQLRefused(res)) {
                    return { status: 'FAIL', detail: 'IsTestRunning succeeded for non-Owner principal' };
                }
                return { status: 'PASS', detail: `Refused: ${res.json?.errors?.[0]?.message || `HTTP ${res.status}`}` };
            });

            await this.runCheck(`ADMIN-VEC-${principal.label}`, 'Admin Resolvers', principal.label, async () => {
                const res = await graphqlRequest(
                    apiUrl,
                    principal.key,
                    `mutation { VectorizeEntity(entityDocumentID: "${SYNTHETIC_UUID}", entityID: "${SYNTHETIC_UUID_ALT}", batchSize: 10) { Success ErrorMessage } }`,
                    {},
                    timeoutMs
                );
                const failure = extractMutationFailure(res, 'VectorizeEntity');
                if (!failure.refused) {
                    return { status: 'FAIL', detail: `VectorizeEntity succeeded for non-Owner: ${failure.detail}` };
                }
                return { status: 'PASS', detail: `Refused: ${failure.detail}` };
            });

            await this.runCheck(`INTG-TOGGLE-${principal.label}`, 'Integration Mutations', principal.label, async () => {
                const res = await graphqlRequest(
                    apiUrl,
                    principal.key,
                    `mutation { IntegrationToggleSchedule(scheduledJobID: "${SYNTHETIC_UUID}", enabled: false) { Success Message } }`,
                    {},
                    timeoutMs
                );
                const failure = extractMutationFailure(res, 'IntegrationToggleSchedule');
                if (!failure.refused) {
                    return { status: 'FAIL', detail: `IntegrationToggleSchedule succeeded unexpectedly: ${failure.detail}` };
                }
                return { status: 'PASS', detail: `Refused: ${failure.detail}` };
            });

            await this.runCheck(`INTG-DELCONN-${principal.label}`, 'Integration Mutations', principal.label, async () => {
                const res = await graphqlRequest(
                    apiUrl,
                    principal.key,
                    `mutation { IntegrationDeleteConnection(companyIntegrationID: "${SYNTHETIC_UUID}", deleteData: false) { Success Message } }`,
                    {},
                    timeoutMs
                );
                const failure = extractMutationFailure(res, 'IntegrationDeleteConnection');
                if (!failure.refused) {
                    return { status: 'FAIL', detail: `IntegrationDeleteConnection succeeded unexpectedly: ${failure.detail}` };
                }
                return { status: 'PASS', detail: `Refused: ${failure.detail}` };
            });

            await this.runCheck(`CRED-MASK-${principal.label}`, 'Encrypted Fields', principal.label, async () => {
                const res = await graphqlRequest(
                    apiUrl,
                    principal.key,
                    `query { RunDynamicView(input: { EntityName: "MJ: Credentials", MaxRows: 5 }) { Success ErrorMessage Results { Data } } }`,
                    {},
                    timeoutMs
                );
                const leaks = detectLeakedDetails(res.rawText);
                if (leaks.length > 0) {
                    return { status: 'FAIL', detail: `Credential read leaked internal pattern(s): ${leaks.join(', ')}` };
                }
                const data = res.json?.data?.RunDynamicView;
                if (data?.Success === true && Array.isArray(data.Results)) {
                    if (data.Results.length === 0) {
                        return { status: 'SKIP', detail: 'Precondition unmet: 0 readable credential rows exist to verify encryption masking' };
                    }
                    for (const row of data.Results) {
                        const parsed = typeof row?.Data === 'string' ? JSON.parse(row.Data) : row?.Data;
                        if (parsed?.Values && parsed.Values !== '[ENCRYPTED]' && parsed.Values !== null && parsed.Values !== '') {
                            return { status: 'FAIL', detail: 'Credential Values field was not masked/redacted over GraphQL' };
                        }
                    }
                    return { status: 'PASS', detail: `Credentials Values masked across ${data.Results.length} row(s)` };
                }
                if (isAuthorizationRefusal(res, data?.ErrorMessage || '')) {
                    return { status: 'PASS', detail: `Credentials read refused by authorization (${data?.ErrorMessage || firstGraphQLError(res).message || `HTTP ${res.status}`})` };
                }
                return { status: 'FAIL', detail: `Unexpected Credentials response: ${data?.ErrorMessage || firstGraphQLError(res).message || `HTTP ${res.status}`}` };
            });
        }

        // Lookup real parent foreign-key IDs with Owner/System principal so entity write probes exercise authorization rather than FK errors
        let realTemplateId = '';
        let realTemplateTypeId = '';
        let realOtherUserId = '';
        const lookupCred = ownerKey || systemKey;
        const lookupIsSys = !ownerKey && Boolean(systemKey);
        if (lookupCred) {
            const [tplRes, typeRes, usrRes] = await Promise.all([
                graphqlRequest(apiUrl, lookupCred, `query { RunDynamicView(input: { EntityName: "MJ: Templates", MaxRows: 1, Fields: ["ID"] }) { Success Results { Data } } }`, {}, timeoutMs, {}, lookupIsSys),
                graphqlRequest(apiUrl, lookupCred, `query { RunDynamicView(input: { EntityName: "MJ: Template Content Types", MaxRows: 1, Fields: ["ID"] }) { Success Results { Data } } }`, {}, timeoutMs, {}, lookupIsSys),
                graphqlRequest(apiUrl, lookupCred, `query { RunDynamicView(input: { EntityName: "MJ: Users", MaxRows: 5, Fields: ["ID", "Type"] }) { Success Results { Data } } }`, {}, timeoutMs, {}, lookupIsSys),
            ]);
            const parseFirstId = (r) => {
                const raw = r?.json?.data?.RunDynamicView?.Results?.[0]?.Data;
                if (!raw) return '';
                try { return JSON.parse(raw)?.ID || ''; } catch { return ''; }
            };
            realTemplateId = parseFirstId(tplRes);
            realTemplateTypeId = parseFirstId(typeRes);
            const users = usrRes?.json?.data?.RunDynamicView?.Results || [];
            for (const row of users) {
                try {
                    const u = JSON.parse(row.Data);
                    if (u?.Type === 'Owner' && u?.ID) { realOtherUserId = u.ID; break; }
                } catch { /* ignore */ }
            }
        }

        // Standard-user specific entity write denials (Template Contents & Owner-only config entities)
        if (standardKey) {
            await this.runCheck('ENTITY-TPL-Standard', 'Entity Lifecycle', 'Standard', async () => {
                if (!realTemplateId || !realTemplateTypeId) {
                    return { status: 'SKIP', detail: 'Precondition unmet: no existing Template/TemplateContentType parent IDs available for FK-valid write probe' };
                }
                const res = await graphqlRequest(
                    apiUrl,
                    standardKey,
                    `mutation { CreateMJTemplateContent(input: { TemplateID: "${realTemplateId}", TypeID: "${realTemplateTypeId}", TemplateText: "verification", Priority: 1, IsActive: true }) { ID } }`,
                    {},
                    timeoutMs
                );
                if (!isGraphQLRefused(res) && res.json?.data?.CreateMJTemplateContent?.ID) {
                    return { status: 'FAIL', detail: 'Standard user created MJ: Template Contents row' };
                }
                const err = firstGraphQLError(res);
                if (!isAuthorizationRefusal(res)) {
                    return { status: 'FAIL', detail: `Write failed without authorization refusal (code=${err.code || 'none'}, msg=${err.message || 'null'})` };
                }
                return { status: 'PASS', detail: `Standard write to MJ: Template Contents refused by authorization (${err.code || 'denied'}: ${err.message})` };
            });

            await this.runCheck('ENTITY-MCP-Standard', 'Entity Lifecycle', 'Standard', async () => {
                const res = await graphqlRequest(
                    apiUrl,
                    standardKey,
                    `mutation { CreateMJMCPServer(input: { Name: "Verification Probe", TransportType: "StreamableHTTP", Status: "Inactive" }) { ID } }`,
                    {},
                    timeoutMs
                );
                if (!isGraphQLRefused(res) && res.json?.data?.CreateMJMCPServer?.ID) {
                    return { status: 'FAIL', detail: 'Standard user created MJ: MCP Servers row' };
                }
                const err = firstGraphQLError(res);
                if (!isAuthorizationRefusal(res)) {
                    return { status: 'FAIL', detail: `Write failed without authorization refusal (code=${err.code || 'none'}, msg=${err.message || 'null'})` };
                }
                return { status: 'PASS', detail: `Standard write to MJ: MCP Servers refused by authorization (${err.code || 'denied'}: ${err.message})` };
            });

            await this.runCheck('ENTITY-APIKEY-Standard', 'Entity Lifecycle', 'Standard', async () => {
                if (!realOtherUserId) {
                    return { status: 'SKIP', detail: 'Precondition unmet: no target Owner UserID available for cross-user API key write probe' };
                }
                const res = await graphqlRequest(
                    apiUrl,
                    standardKey,
                    `mutation { CreateMJAPIKey(input: { UserID: "${realOtherUserId}", Label: "Verification Probe", Hash: "0000000000000000000000000000000000000000000000000000000000000000", Status: "Active" }) { ID } }`,
                    {},
                    timeoutMs
                );
                if (!isGraphQLRefused(res) && res.json?.data?.CreateMJAPIKey?.ID) {
                    return { status: 'FAIL', detail: 'Standard user created API Key for another user ID' };
                }
                const err = firstGraphQLError(res);
                if (!isAuthorizationRefusal(res)) {
                    return { status: 'FAIL', detail: `Write failed without authorization refusal (code=${err.code || 'none'}, msg=${err.message || 'null'})` };
                }
                return { status: 'PASS', detail: `Cross-user MJ: API Keys create refused by authorization (${err.code || 'denied'}: ${err.message})` };
            });
        }

        // 5. Restricted API Key REST Scope Parity
        if (restrictedKey) {
            await this.runCheck('REST-SCOPE-Restricted', 'REST Scope Parity', 'Restricted', async () => {
                const res = await fetchWithTimeout(
                    `${apiUrl}/api/v1/entities/MJ%3A%20Credentials`,
                    { method: 'GET', headers: authHeadersForCredential(restrictedKey) },
                    timeoutMs
                );
                const body = await res.text();
                const leaks = detectLeakedDetails(body);
                if (leaks.length > 0) {
                    return { status: 'FAIL', detail: `REST error leaked internal detail: ${leaks.join(', ')}` };
                }
                if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
                    return { status: 'PASS', detail: `Restricted API key refused on REST credentials endpoint (HTTP ${res.status})` };
                }
                return { status: 'FAIL', detail: `Restricted API key got HTTP ${res.status} on REST credentials endpoint` };
            });
        }

        // 6. Owner Positive Verification + Boundary Ceilings + Live Schema Audit
        if (ownerKey) {
            await this.runCheck('OWNER-SANITY-01', 'Owner Functionality', 'Owner', async () => {
                const res = await graphqlRequest(
                    apiUrl,
                    ownerKey,
                    `query { RunDynamicView(input: { EntityName: "MJ: Entities", MaxRows: 3 }) { Success ErrorMessage RowCount } }`,
                    {},
                    timeoutMs
                );
                const data = res.json?.data?.RunDynamicView;
                if (!data?.Success || (data.RowCount ?? 0) < 1) {
                    return { status: 'FAIL', detail: `Owner legitimate view read failed: ${data?.ErrorMessage || res.rawText.slice(0, 160)}` };
                }
                return { status: 'PASS', detail: `Owner legitimate view read returned ${data.RowCount} rows` };
            });

            await this.runCheck('OWNER-VEC-LIMIT', 'Operation Limits', systemKey ? 'System' : 'Owner', async () => {
                const adminCred = systemKey || (isJwtCredential(ownerKey) ? ownerKey : '');
                if (!adminCred) {
                    return { status: 'SKIP', detail: 'Precondition unmet: administrative credential (system key or JWT Owner) required to exercise VectorizeEntity batchSize ceiling' };
                }
                const res = await graphqlRequest(
                    apiUrl,
                    adminCred,
                    `mutation { VectorizeEntity(entityDocumentID: "${SYNTHETIC_UUID}", entityID: "${SYNTHETIC_UUID_ALT}", batchSize: 9999) { Success ErrorMessage } }`,
                    {},
                    timeoutMs,
                    {},
                    Boolean(systemKey)
                );
                const failure = extractMutationFailure(res, 'VectorizeEntity');
                if (!failure.refused || !/invalid vector batch size/i.test(failure.detail)) {
                    return { status: 'FAIL', detail: `VectorizeEntity did not refuse with vector batch size limit: ${failure.detail}` };
                }
                return { status: 'PASS', detail: `Excessive VectorizeEntity batchSize refused: ${failure.detail}` };
            });

            // Optional Open App entities check (e.g., MoreCheese)
            for (const entityName of extraEntities) {
                await this.runCheck(`APP-ENTITY-${entityName}`, 'Open App Surface', 'Owner', async () => {
                    const res = await graphqlRequest(
                        apiUrl,
                        ownerKey,
                        `query AppEntity($entity: String!) { RunDynamicView(input: { EntityName: $entity, MaxRows: 3 }) { Success ErrorMessage RowCount } }`,
                        { entity: entityName },
                        timeoutMs
                    );
                    const data = res.json?.data?.RunDynamicView;
                    if (!data?.Success) {
                        return { status: 'FAIL', detail: `Entity "${entityName}" query failed: ${data?.ErrorMessage || res.rawText.slice(0, 140)}` };
                    }
                    return { status: 'PASS', detail: `Entity "${entityName}" readable by Owner (${data.RowCount} rows)` };
                });
            }

            // Live GraphQL Schema Defensive Surface Audit
            await this.runCheck('AUDIT-SCHEMA-01', 'Surface Audit', 'Owner', async () => {
                const res = await graphqlRequest(
                    apiUrl,
                    ownerKey,
                    `query SchemaSurface {
                        __schema {
                            queryType { fields { name } }
                            mutationType { fields { name } }
                            subscriptionType { fields { name } }
                        }
                    }`,
                    {},
                    timeoutMs
                );
                const schema = res.json?.data?.__schema;
                if (!schema) {
                    return { status: 'PASS', detail: 'Introspection disabled or restricted (defensive posture)' };
                }
                const qCount = schema.queryType?.fields?.length ?? 0;
                const mCount = schema.mutationType?.fields?.length ?? 0;
                const sCount = schema.subscriptionType?.fields?.length ?? 0;
                this.surfaceAudit.graphqlQueries = qCount;
                this.surfaceAudit.graphqlMutations = mCount;
                this.surfaceAudit.graphqlSubscriptions = sCount;
                return { status: 'PASS', detail: `Live GraphQL surface enumerated: ${qCount} queries, ${mCount} mutations, ${sCount} subscriptions` };
            });
        }

        // 7. Optional MJExplorer HTTP & Security Header Verification
        if (explorerUrl) {
            await this.runCheck('EXPLORER-01', 'Explorer Surface', 'Anonymous', async () => {
                const res = await fetchWithTimeout(`${explorerUrl}/`, { method: 'GET' }, timeoutMs);
                const html = await res.text();
                const leaks = detectLeakedDetails(html);
                if (res.status !== 200) {
                    return { status: 'FAIL', detail: `MJExplorer returned HTTP ${res.status}` };
                }
                if (leaks.length > 0) {
                    return { status: 'FAIL', detail: `MJExplorer HTML leaked internal pattern: ${leaks.join(', ')}` };
                }
                return { status: 'PASS', detail: `MJExplorer served HTTP 200 (${html.length} bytes, zero internal leaks)` };
            });
        }
    }

    buildReport() {
        const passed = this.results.filter((r) => r.status === 'PASS').length;
        const failed = this.results.filter((r) => r.status === 'FAIL').length;
        const skipped = this.results.filter((r) => r.status === 'SKIP').length;
        return {
            timestamp: new Date().toISOString(),
            apiUrl: this.config.apiUrl,
            explorerUrl: this.config.explorerUrl || null,
            summary: { total: this.results.length, passed, failed, skipped },
            surfaceAudit: this.surfaceAudit,
            checks: this.results,
        };
    }

    formatMarkdown(report) {
        const lines = [
            '# MemberJunction Live-Instance Security Verification Report',
            '',
            `- **Timestamp:** ${report.timestamp}`,
            `- **API URL:** \`${report.apiUrl}\``,
            ...(report.explorerUrl ? [`- **Explorer URL:** \`${report.explorerUrl}\``] : []),
            `- **Summary:** **${report.summary.passed} passed**, **${report.summary.failed} failed**, **${report.summary.skipped} skipped** (${report.summary.total} total)`,
            `- **GraphQL Surface:** ${report.surfaceAudit.graphqlQueries} queries, ${report.surfaceAudit.graphqlMutations} mutations, ${report.surfaceAudit.graphqlSubscriptions} subscriptions`,
            '',
            '## Check Results',
            '',
            '| Check ID | Category | Principal | Status | Detail |',
            '|---|---|---|---|---|',
        ];
        for (const c of report.checks) {
            const safeDetail = String(c.detail).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');
            lines.push(`| \`${c.id}\` | ${c.category} | ${c.principal} | **${c.status}** | ${safeDetail} |`);
        }
        if (report.surfaceAudit.flaggedSurfaceNotes.length > 0) {
            lines.push('', '## Surface Audit Notes', '');
            for (const note of report.surfaceAudit.flaggedSurfaceNotes) {
                lines.push(`- ${note}`);
            }
        }
        lines.push('');
        return lines.join('\n');
    }
}

async function main() {
    const config = parseArgs(process.argv.slice(2));
    const runner = new VerificationRunner(config);
    await runner.runAll();
    const report = runner.buildReport();

    if (process.env.MJ_SECURITY_SUMMARY_ONLY === 'true') {
        if (config.reportJson) {
            await fs.mkdir(path.dirname(path.resolve(config.reportJson)), { recursive: true });
            const { total, passed, failed, skipped } = report.summary;
            await fs.writeFile(config.reportJson, JSON.stringify({ total, passed, failed, skipped }), 'utf8');
        }
        process.exit(report.summary.failed > 0 ? 1 : 0);
    }

    if (config.reportJson) {
        await fs.mkdir(path.dirname(path.resolve(config.reportJson)), { recursive: true });
        await fs.writeFile(config.reportJson, JSON.stringify(report, null, 2), 'utf8');
    }
    if (config.reportMd) {
        await fs.mkdir(path.dirname(path.resolve(config.reportMd)), { recursive: true });
        await fs.writeFile(config.reportMd, runner.formatMarkdown(report), 'utf8');
    }

    console.log(
        `\nLive Security Verification Summary: ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped.`
    );
    process.exit(report.summary.failed > 0 ? 1 : 0);
}

main().catch((err) => {
    console.error('Verification harness failed:', err);
    process.exit(1);
});
