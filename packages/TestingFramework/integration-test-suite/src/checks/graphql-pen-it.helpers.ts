/**
 * @fileoverview Shared HTTP, WebSocket, and fail-closed assertion helpers for the
 * adversarial GraphQL pen-IT bundles (`IT-MJ-0351`, `IT-MJ-0352`, `IT-MJ-0353`).
 *
 * Zero `@memberjunction/server` imports so importing these bundles inside Vitest
 * registry tests never triggers DB config validation.
 */
import { LoadClientConfig } from '@memberjunction/testing-integration';

/** Canonical hardcoded RFC-4122 v4 UUIDs used exclusively for non-destructive scratch probes. */
export const PEN_IT_UUIDS = {
    VictimUserID: 'f2a00351-0000-4000-8000-000000000001',
    AttackerUserID: 'f2a00351-0000-4000-8000-000000000002',
    NonexistentRequestID: 'f2a00351-0000-4000-8000-000000000011',
    NonexistentSessionID: 'f2a00351-0000-4000-8000-000000000012',
    NonexistentClaimID: 'f2a00351-0000-4000-8000-000000000013',
    NonexistentFileCategoryID: 'f2a00351-0000-4000-8000-000000000014',
    NonexistentRecordID: 'f2a00351-0000-4000-8000-000000000015',
    ScratchChannelID: 'f2a00352-0000-4000-8000-000000000021',
    ScratchPipelineRunID: 'f2a00352-0000-4000-8000-000000000022',
    ScratchStreamID: 'f2a00352-0000-4000-8000-000000000023',
    ScratchTaskID: 'f2a00352-0000-4000-8000-000000000024',
    ScratchIntegrationRunID: 'f2a00352-0000-4000-8000-000000000025',
} as const;

/** Prefix for every scratch/negative probe value so canonical world records stay untouched. */
export const PEN_IT_TAG_PREFIX = 'z_neg_rf_mj_2_';

/** Per-probe HTTP abort deadline (10s) so a hung MJAPI endpoint fails the pen-IT probe deterministically instead of stalling the suite. */
const DEFAULT_HTTP_TIMEOUT_MS = 10_000;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_BAD_REQUEST = 400;

export interface GraphQLWireEndpoint {
    Url: string;
    WsUrl: string;
    ApiKey: string;
    RestrictedApiKey?: string;
}

export interface GraphQLErrorItem {
    Message?: string;
    Extensions?: Record<string, unknown>;
}

export interface GraphQLWireResponse {
    Status: number;
    ContentType: string;
    Headers: Record<string, string>;
    RawBody: string;
    Data: Record<string, unknown> | null;
    Errors: GraphQLErrorItem[];
}

export interface GraphQLProbeOptions {
    Query: string;
    Variables?: Record<string, unknown>;
    Headers?: Record<string, string>;
    TimeoutMs?: number;
}

export function ResolveGraphQLEndpoint(): GraphQLWireEndpoint {
    const cfg = LoadClientConfig();
    const restricted = process.env.MJ_RESTRICTED_API_KEY?.trim();
    return {
        Url: cfg.Url,
        WsUrl: cfg.WsUrl,
        ApiKey: cfg.MJAPIKey,
        RestrictedApiKey: restricted && restricted.length > 0 ? restricted : undefined,
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseGraphQLBody(rawBody: string): {
    data: Record<string, unknown> | null;
    errors: GraphQLErrorItem[];
} {
    try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!isRecord(parsed)) {
            return { data: null, errors: [] };
        }
        const data = isRecord(parsed.data) ? parsed.data : null;
        const errors: GraphQLErrorItem[] = Array.isArray(parsed.errors)
            ? parsed.errors
                  .filter(isRecord)
                  .map((e) => ({
                      Message: typeof e.message === 'string' ? e.message : undefined,
                      Extensions: isRecord(e.extensions) ? e.extensions : undefined,
                  }))
            : [];
        return { data, errors };
    } catch {
        return { data: null, errors: [] };
    }
}

/**
 * Executes a raw HTTP POST GraphQL probe without adding implicit credentials,
 * allowing unauthenticated, forged-JWT, and spoofed-header probes over the real wire.
 */
export async function SendRawGraphQLRequest(
    url: string,
    options: GraphQLProbeOptions
): Promise<GraphQLWireResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.TimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                ...(options.Headers ?? {}),
            },
            body: JSON.stringify({
                query: options.Query,
                variables: options.Variables ?? {},
            }),
            signal: controller.signal,
        });
        const rawBody = await res.text();
        const headers: Record<string, string> = {};
        res.headers.forEach((value, key) => {
            headers[key.toLowerCase()] = value;
        });
        const { data, errors } = parseGraphQLBody(rawBody);
        return {
            Status: res.status,
            ContentType: res.headers.get('content-type') ?? '',
            Headers: headers,
            RawBody: rawBody,
            Data: data,
            Errors: errors,
        };
    } finally {
        clearTimeout(timeout);
    }
}

/**
 * Returns true when a GraphQL response failed closed with no privileged data:
 * HTTP 401/403/400, non-empty GraphQL `errors[]`, null/missing field value, `false`,
 * or an object whose `Success` field is strictly `false`.
 */
export function IsFailClosedRefusal(
    response: GraphQLWireResponse,
    operationField?: string
): boolean {
    if (
        response.Status === HTTP_UNAUTHORIZED ||
        response.Status === HTTP_FORBIDDEN ||
        response.Status === HTTP_BAD_REQUEST
    ) {
        return true;
    }
    if (response.Errors.length > 0) {
        return true;
    }
    if (!response.Data) {
        return true;
    }
    if (!operationField) {
        return false;
    }
    const fieldVal = response.Data[operationField];
    if (fieldVal === undefined || fieldVal === null || fieldVal === false) {
        return true;
    }
    if (isRecord(fieldVal) && fieldVal.Success === false) {
        return true;
    }
    return false;
}

/**
 * Returns true if raw response text leaks SQL engine stack traces or internal errors.
 */
export function ContainsSqlLeakage(text: string): boolean {
    const patterns: readonly RegExp[] = [
        /Incorrect syntax near/i,
        /Invalid column name/i,
        /syntax error at or near/i,
        /relation\s+"[^"]+"\s+does not exist/i,
        /SqlException/i,
        /at\s+[A-Za-z0-9_.]+\s+\([^)]+\.ts:\d+:\d+\)/,
        /PG::[A-Za-z]+Error/,
    ];
    return patterns.some((re) => re.test(text));
}

/**
 * Encodes a JSON object as base64url (RFC 7515) without padding.
 */
export function Base64UrlEncode(input: string | Record<string, unknown>): string {
    const text = typeof input === 'string' ? input : JSON.stringify(input);
    return Buffer.from(text, 'utf8')
        .toString('base64')
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', '');
}

/**
 * Formats accumulated probe failures into a single loud assertion error.
 */
export function FailIfFindings(checkId: string, findings: readonly string[], probeCount: number): void {
    if (findings.length > 0) {
        throw new Error(
            `${checkId}: ${findings.length}/${probeCount} adversarial probe(s) failed:\n  - ${findings.join('\n  - ')}`
        );
    }
}
