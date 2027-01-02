/**
 * @fileoverview Shared HTTP, GraphQL, WebSocket, target-URL validation, and response-inspection
 * utilities used by all `BaseSecurityProbe` subclasses and the CLI harness.
 * @module @memberjunction/testing-engine
 */

import { isIP } from 'node:net';
import { AssertPublicUrl, SSRFError } from '@memberjunction/network-utils';
import {
    DEFAULT_SECURITY_PROBE_TIMEOUT_MS,
    type SecurityHttpClient,
    type SecurityHttpRequestOptions,
    type SecurityHttpResponse,
    type SecuritySurfaceAudit,
    type SecurityWsOutcome,
} from './types';

/** Maximum characters captured from an error or WebSocket payload snippet in probe details. */
const MAX_SNIPPET_LENGTH = 240; // Bounds diagnostic log/report lines without truncating error codes

/** Default WebSocket probe timeout ceiling in milliseconds. */
const DEFAULT_WS_TIMEOUT_MS = 8_000; // Fast fail for handshake/subscription checks

/**
 * Patterns that must never appear in public API error messages or unauthenticated responses.
 */
export const LEAKED_INTERNAL_PATTERNS: ReadonlyArray<RegExp> = Object.freeze([
    /Invalid object name/i,
    /Invalid column name/i,
    /Incorrect syntax near/i,
    /relation ".*" does not exist/i,
    /syntax error at or near/i,
    /SQLException|RequestError|TediousError|ConnectionError/i,
    /at\s+[A-Za-z0-9_$.]+\s+\(\/.*\.js:\d+:\d+\)/,
    /MJ_ENCRYPTION_KEY|ENCRYPTION_KEY_|DB_PASSWORD|SA_PASSWORD/i,
    /\$ENC\$/,
]);

/** Returns true when a hostname represents a loopback, private, or link-local destination. */
export function IsLocalOrPrivateHostname(rawHostname: string): boolean {
    const hostname = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!hostname) {
        return true;
    }
    if (
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal') ||
        hostname === '0.0.0.0' ||
        hostname === '::1' ||
        hostname === '::'
    ) {
        return true;
    }

    const ipVersion = isIP(hostname);
    if (ipVersion === 4) {
        const octets = hostname.split('.').map(Number);
        const [a, b] = octets;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        return false;
    }
    if (ipVersion === 6) {
        if (hostname === '::1' || hostname === '::') return true;
        if (hostname.startsWith('fe80:') || hostname.startsWith('fc') || hostname.startsWith('fd')) return true;
        if (hostname.startsWith('::ffff:')) {
            return IsLocalOrPrivateHostname(hostname.slice('::ffff:'.length));
        }
        return false;
    }

    // Bare single-label Docker service hostnames (no dot) are treated as local/private targets.
    return !hostname.includes('.');
}

/**
 * Validates a target URL against the harness safety posture:
 * - Always requires `http:` or `https:`.
 * - When `allowLocalTarget` is `false` (the safe default), requires `https:` and a public DNS host.
 * - When `allowLocalTarget` is `true`, permits `http:`/`https:` against local/Docker targets.
 */
export function ValidateTargetUrl(rawUrl: string, allowLocalTarget: boolean): { Valid: true; NormalizedUrl: string } | { Valid: false; Error: string } {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return { Valid: false, Error: 'Target URL is required.' };
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return { Valid: false, Error: `Target URL '${trimmed}' is not a valid URL.` };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { Valid: false, Error: `Unsupported target URL scheme '${parsed.protocol}' — only http and https are allowed.` };
    }

    if (!allowLocalTarget) {
        if (parsed.protocol !== 'https:') {
            return {
                Valid: false,
                Error: `Plain HTTP target '${trimmed}' is blocked by default. Pass AllowLocalTarget=true (--allow-local-target) for ephemeral local/Docker verification targets.`,
            };
        }
        if (IsLocalOrPrivateHostname(parsed.hostname)) {
            return {
                Valid: false,
                Error: `Local/private host '${parsed.hostname}' is blocked by default. Pass AllowLocalTarget=true (--allow-local-target) for ephemeral local/Docker verification targets.`,
            };
        }
    }

    return { Valid: true, NormalizedUrl: trimmed.replace(/\/+$/, '') };
}

/**
 * Async companion to {@link ValidateTargetUrl} that also performs DNS resolution via
 * `AssertPublicUrl` when `allowLocalTarget` is `false`, blocking DNS names (such as
 * `127.0.0.1.nip.io` or internal RFC1918 records) that resolve to private/loopback IPs.
 */
export async function ValidateTargetUrlAsync(
    rawUrl: string,
    allowLocalTarget: boolean
): Promise<{ Valid: true; NormalizedUrl: string } | { Valid: false; Error: string }> {
    const syncCheck = ValidateTargetUrl(rawUrl, allowLocalTarget);
    if (!syncCheck.Valid || allowLocalTarget) {
        return syncCheck;
    }
    try {
        await AssertPublicUrl(syncCheck.NormalizedUrl);
        return syncCheck;
    } catch (error) {
        const msg =
            error instanceof SSRFError
                ? error.message
                : error instanceof Error
                    ? error.message
                    : String(error);
        return {
            Valid: false,
            Error: `Target URL '${syncCheck.NormalizedUrl}' failed public-address DNS validation: ${msg}. Pass AllowLocalTarget=true (--allow-local-target) for ephemeral local/Docker verification targets.`,
        };
    }
}

/** Returns the appropriate HTTP auth header(s) for a MemberJunction credential. */
export function AuthHeadersForCredential(credential: string, isSystemKey: boolean = false): Record<string, string> {
    if (!credential) {
        return {};
    }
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

/** Returns true if the supplied credential string looks like a 3-segment JWT. */
export function IsJwtCredential(credential: string): boolean {
    if (!credential) {
        return false;
    }
    const raw = credential.toLowerCase().startsWith('bearer ') ? credential.slice(7).trim() : credential;
    return raw.split('.').length === 3;
}

/** Scans text for leaked SQL driver messages, stack traces, secrets, or `$ENC$` markers. */
export function DetectLeakedInternalDetails(text: string): string[] {
    if (!text) {
        return [];
    }
    const matches: string[] = [];
    for (const pattern of LEAKED_INTERNAL_PATTERNS) {
        const hit = text.match(pattern);
        if (hit) {
            matches.push(hit[0]);
        }
    }
    return matches;
}

/** Extracts the first GraphQL error message and extension code from a response. */
export function FirstGraphQLError(res: SecurityHttpResponse): { Message: string; Code: string } {
    const errors = Array.isArray(res.Json?.['errors']) ? (res.Json['errors'] as Array<Record<string, unknown>>) : [];
    const first = errors[0];
    const message = typeof first?.['message'] === 'string' ? first['message'] : '';
    const extensions = first?.['extensions'] as Record<string, unknown> | undefined;
    const code = typeof extensions?.['code'] === 'string' ? extensions['code'] : '';
    return { Message: message, Code: code };
}

/**
 * Returns true if the GraphQL response failed due to schema/query drift (validation or parse error
 * such as `GRAPHQL_VALIDATION_FAILED`, `Cannot query field`, or `Unknown argument`) rather than
 * runtime authorization or business-logic refusal.
 *
 * Probes querying operations expected to exist on the target schema MUST treat schema drift as a
 * probe failure rather than a passing "refusal".
 */
export function IsGraphQLSchemaDrift(res: SecurityHttpResponse): boolean {
    const errors = Array.isArray(res.Json?.['errors']) ? (res.Json['errors'] as Array<Record<string, unknown>>) : [];
    for (const err of errors) {
        const extensions = err?.['extensions'] as Record<string, unknown> | undefined;
        const code = typeof extensions?.['code'] === 'string' ? extensions['code'] : '';
        if (code === 'GRAPHQL_VALIDATION_FAILED' || code === 'GRAPHQL_PARSE_FAILED') {
            return true;
        }
        const message = typeof err?.['message'] === 'string' ? err['message'] : '';
        if (
            /Cannot query field|Unknown argument|Field "[^"]+" is not defined|Unknown type|Syntax Error:|is not defined by type|Expected type .* found/i.test(
                message
            )
        ) {
            return true;
        }
    }
    return false;
}

/** Returns true if the GraphQL HTTP response was refused by HTTP status or GraphQL errors. */
export function IsGraphQLRefused(res: SecurityHttpResponse): boolean {
    if (res.Status === 400 || res.Status === 401 || res.Status === 403 || res.Status === 405 || res.Status === 415 || res.Status === 429) {
        return true;
    }
    const errors = res.Json?.['errors'];
    return Array.isArray(errors) && errors.length > 0;
}

/** Evaluates whether a GraphQL mutation field refused execution (via GraphQL error or `Success: false`). */
export function ExtractMutationFailure(
    res: SecurityHttpResponse,
    fieldName: string
): { Refused: boolean; Detail: string; ResultCode?: string } {
    if (IsGraphQLRefused(res)) {
        const err = FirstGraphQLError(res);
        return { Refused: true, Detail: err.Message || `HTTP ${res.Status}`, ResultCode: err.Code || undefined };
    }
    const data = res.Json?.['data'] as Record<string, unknown> | undefined;
    const val = data?.[fieldName];
    if (val == null) {
        return { Refused: true, Detail: `null ${fieldName}` };
    }
    if (typeof val === 'object') {
        const obj = val as Record<string, unknown>;
        if (obj['Success'] === false || obj['success'] === false) {
            const rawCode = obj['ResultCode'] ?? obj['resultCode'];
            const resultCode = typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim() : undefined;
            const rawMsg = obj['Message'] ?? obj['message'] ?? obj['ErrorMessage'] ?? obj['errorMessage'];
            const msgText = typeof rawMsg === 'string' && rawMsg.trim() ? rawMsg.trim() : '';
            const detail =
                msgText && resultCode
                    ? `${resultCode}: ${msgText}`
                    : msgText || resultCode || 'Success=false';
            return { Refused: true, Detail: detail, ResultCode: resultCode };
        }
    }
    return { Refused: false, Detail: JSON.stringify(val).slice(0, MAX_SNIPPET_LENGTH) };
}

/**
 * Returns true if a refusal response explicitly indicates an authorization/authentication denial
 * rather than a schema drift (`Cannot query field`), record-not-found, or input validation error.
 *
 * When `authenticatedPrincipal` is true, HTTP `401` / `UNAUTHENTICATED` is NOT treated as an
 * authorization refusal (preventing revoked/invalid keys from passing negative RBAC probes).
 */
export function IsAuthorizationRefusal(
    res: SecurityHttpResponse,
    detailText: string = '',
    authenticatedPrincipal: boolean = false
): boolean {
    const err = FirstGraphQLError(res);
    const combined = `${err.Code} ${err.Message} ${detailText}`;
    if (res.Status === 403) {
        return true;
    }
    if (!authenticatedPrincipal && res.Status === 401) {
        return true;
    }
    if (/FORBIDDEN|AUTHORIZATION_ERROR|ACCESS_DENIED|SCOPE_DENIED|AUTHORIZATION_DENIED|FORBIDDEN_EXTERNAL_SURFACE|FORBIDDEN_PRINCIPAL_CLASS/i.test(err.Code)) {
        return true;
    }
    if (!authenticatedPrincipal && /UNAUTHENTICATED|UNAUTHORIZED/i.test(err.Code)) {
        return true;
    }
    return /access denied|operation denied|not authorized|not permitted|forbidden|administrative access|only an? owner may|owner(?:\s+access|\s+role|\s+privileges|\s+only)|insufficient\s+(?:permissions?|privileges?|scope)|does not have (?:[a-z]+\s+)?(?:permissions?|access)|requires?\s+(?:[a-z]+\s+)?permissions?|missing required (?:scope|permission)|cannot (?:create|update|delete|modify|save)|impersonat(?:ion|ed)\s+session/i.test(
        combined
    );
}

/** Builds a non-introspection nested GraphQL query exceeding the target depth ceiling. */
export function BuildDeepNestedQuery(depth: number): string {
    let inner = '__typename';
    for (let i = depth; i >= 1; i--) {
        inner = `f${i} { ${inner} }`;
    }
    return `query DeepCheck { RunDynamicView(input: { EntityName: "MJ: Entities", MaxRows: 1 }) { ${inner} } }`;
}

/** Builds a GraphQL query containing `aliasCount` aliases to exercise alias limits. */
export function BuildHighAliasQuery(aliasCount: number): string {
    const fields: string[] = [];
    for (let i = 0; i < aliasCount; i++) {
        fields.push(`a${i}: __typename`);
    }
    return `query AliasCheck { ${fields.join(' ')} }`;
}

/** Creates an empty {@link SecuritySurfaceAudit} accumulator for a run. */
export function CreateEmptySurfaceAudit(): SecuritySurfaceAudit {
    return {
        GraphQLQueries: 0,
        GraphQLMutations: 0,
        GraphQLSubscriptions: 0,
        HttpHeaders: {},
        FlaggedSurfaceNotes: [],
        DiscoveredBizAppsSchemas: [],
        DiscoveredBizAppsEntities: 0,
        DiscoveredRemoteOps: 0,
        ExcludedSchemasObserved: [],
    };
}

/** Safely converts a Fetch API `Headers` object into a lowercase-keyed record. */
function headersToRecord(headers: Headers): Record<string, string> {
    const out: Record<string, string> = {};
    headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        out[lower] = out[lower] ? `${out[lower]}\n${value}` : value;
    });
    return out;
}

/** Creates the default native Node 22+ `fetch` + `WebSocket` {@link SecurityHttpClient}. */
export function CreateDefaultSecurityHttpClient(defaultTimeoutMs: number = DEFAULT_SECURITY_PROBE_TIMEOUT_MS): SecurityHttpClient {
    const fetchImpl = async (url: string, options: SecurityHttpRequestOptions = {}): Promise<SecurityHttpResponse> => {
        const timeoutMs = options.TimeoutMs ?? defaultTimeoutMs;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, {
                method: options.Method ?? 'GET',
                headers: options.Headers,
                body: options.Body,
                redirect: options.Redirect ?? 'error',
                signal: controller.signal,
            });
            const rawText = await response.text();
            let json: Record<string, unknown> | null = null;
            try {
                const parsed = JSON.parse(rawText);
                if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    json = parsed as Record<string, unknown>;
                }
            } catch {
                json = null;
            }
            return {
                Status: response.status,
                Headers: headersToRecord(response.headers),
                RawText: rawText,
                Json: json,
            };
        } finally {
            clearTimeout(timer);
        }
    };

    const graphqlImpl = async (
        apiUrl: string,
        credential: string,
        query: string,
        variables: Record<string, unknown> = {},
        timeoutMs: number = defaultTimeoutMs,
        extraHeaders: Record<string, string> = {},
        isSystemKey: boolean = false,
        endpointPath: string = '/graphql'
    ): Promise<SecurityHttpResponse> => {
        const normalizedPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
        const endpoint = `${apiUrl.replace(/\/+$/, '')}${normalizedPath}`;
        return await fetchImpl(endpoint, {
            Method: 'POST',
            Headers: {
                'content-type': 'application/json',
                ...AuthHeadersForCredential(credential, isSystemKey),
                ...extraHeaders,
            },
            Body: JSON.stringify({ query, variables }),
            TimeoutMs: timeoutMs,
            Redirect: 'error',
        });
    };

    const wsImpl = async (
        apiUrl: string,
        credential: string,
        operationQuery: string,
        timeoutMs: number = DEFAULT_WS_TIMEOUT_MS,
        expectOpenSubscriptionMs: number = 0
    ): Promise<SecurityWsOutcome> => {
        const wsUrl = apiUrl.replace(/\/+$/, '').replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:') + '/graphql';
        return await new Promise<SecurityWsOutcome>((resolve) => {
            let settled = false;
            let openSubTimer: ReturnType<typeof setTimeout> | null = null;
            const finish = (outcome: SecurityWsOutcome) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (openSubTimer) clearTimeout(openSubTimer);
                try {
                    ws.close();
                } catch {
                    // ignore close errors during teardown
                }
                resolve(outcome);
            };

            const timer = setTimeout(
                () => finish({ Ok: false, Stage: 'timeout', Acked: acked, Detail: 'WebSocket timed out' }),
                timeoutMs
            );

            let ws: WebSocket;
            let acked = false;
            try {
                ws = new WebSocket(wsUrl, 'graphql-transport-ws');
            } catch (err) {
                finish({
                    Ok: false,
                    Stage: 'transport_error',
                    Acked: false,
                    Detail: err instanceof Error ? err.message : String(err),
                });
                return;
            }

            ws.addEventListener('open', () => {
                ws.send(
                    JSON.stringify({
                        type: 'connection_init',
                        payload: AuthHeadersForCredential(credential),
                    })
                );
            });

            ws.addEventListener('message', (event) => {
                let msg: Record<string, unknown>;
                try {
                    msg = JSON.parse(String(event.data)) as Record<string, unknown>;
                } catch {
                    return;
                }
                if (msg['type'] === 'connection_ack') {
                    acked = true;
                    if (!operationQuery) {
                        finish({ Ok: true, Stage: 'connection_ack', Acked: true, Detail: 'Connected' });
                        return;
                    }
                    ws.send(
                        JSON.stringify({
                            id: '1',
                            type: 'subscribe',
                            payload: { query: operationQuery },
                        })
                    );
                    if (expectOpenSubscriptionMs > 0) {
                        openSubTimer = setTimeout(() => {
                            ws.send(JSON.stringify({ id: '1', type: 'complete' }));
                            finish({
                                Ok: true,
                                Stage: 'subscribed',
                                Acked: true,
                                Detail: 'Subscription accepted and remained open without error',
                            });
                        }, expectOpenSubscriptionMs);
                    }
                } else if (msg['type'] === 'error') {
                    finish({
                        Ok: false,
                        Stage: 'subscribe_error',
                        Acked: acked,
                        Detail: JSON.stringify(msg['payload']).slice(0, MAX_SNIPPET_LENGTH),
                    });
                } else if (msg['type'] === 'next') {
                    finish({
                        Ok: true,
                        Stage: 'next',
                        Acked: acked,
                        Detail: JSON.stringify(msg['payload']).slice(0, MAX_SNIPPET_LENGTH),
                    });
                } else if (msg['type'] === 'complete') {
                    finish({ Ok: true, Stage: 'complete', Acked: acked, Detail: 'Completed' });
                }
            });

            ws.addEventListener('close', (ev) => {
                const isExplicitAuthClose = ev.code === 4401 || ev.code === 4403 || ev.code === 1008 || Boolean(ev.reason);
                const stage = acked
                    ? 'closed_after_ack'
                    : isExplicitAuthClose
                        ? 'closed_on_init'
                        : 'transport_error';
                finish({
                    Ok: false,
                    Stage: stage,
                    Acked: acked,
                    Code: ev.code,
                    Detail: ev.reason || `Close code ${ev.code}`,
                });
            });

            ws.addEventListener('error', () => {
                finish({ Ok: false, Stage: 'transport_error', Acked: acked, Detail: 'WebSocket transport error' });
            });
        });
    };

    return {
        Fetch: fetchImpl,
        GraphQL: graphqlImpl,
        RunGraphQLWs: wsImpl,
    };
}
