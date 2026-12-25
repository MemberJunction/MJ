/**
 * Pure Node preflight helpers for the MobileApp live integration suite.
 *
 * Kept free of `react-native` and `@memberjunction/*` imports so Vitest's
 * `globalSetup` can validate credentials and MJAPI reachability immediately
 * (before loading test files or waiting on per-suite hook timeouts).
 */

export const DEFAULT_LIVE_API_PORT = '4000';
export const DEFAULT_PROBE_TIMEOUT_MS = 5000; // Fast preflight reachability timeout so missing MJAPI fails in <=5s

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export interface PreflightProbeResponse {
    readonly Status: number;
}

export type PreflightFetchFn = (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<PreflightProbeResponse>;

export interface LivePreflightResult {
    readonly Status: 'skipped' | 'ready';
    readonly GraphqlUrl: string;
    readonly Reason?: string;
}

function readTrimmed(env: EnvRecord, key: string): string {
    const raw = env[key];
    return typeof raw === 'string' ? raw.trim() : '';
}

/** True when `MJ_TEST_JWT` is present and non-whitespace. */
export function HasLiveTestToken(env: EnvRecord = process.env): boolean {
    return readTrimmed(env, 'MJ_TEST_JWT').length > 0;
}

/** True when `MJ_TEST_REQUIRE_LIVE` explicitly demands live execution (no silent skip). */
export function IsLiveRequired(env: EnvRecord = process.env): boolean {
    const val = readTrimmed(env, 'MJ_TEST_REQUIRE_LIVE').toLowerCase();
    return val === '1' || val === 'true' || val === 'yes';
}

/** Resolves the MJAPI GraphQL endpoint using the same env precedence as `src/config/env.ts`. */
export function ResolveLiveGraphqlUrl(env: EnvRecord = process.env): string {
    const explicit = readTrimmed(env, 'EXPO_PUBLIC_MJ_GRAPHQL_URL');
    if (explicit) return explicit;
    const host = readTrimmed(env, 'EXPO_PUBLIC_MJ_API_HOST') || 'localhost';
    const port = readTrimmed(env, 'EXPO_PUBLIC_MJ_API_PORT') || DEFAULT_LIVE_API_PORT;
    return `http://${host}:${port}/graphql`;
}

function formatProbeErrorMessage(graphqlUrl: string, detail: string, timeoutMs: number): string {
    return [
        `[mobile-integration] MJAPI is unreachable at ${graphqlUrl} (${detail}; timeout=${timeoutMs}ms).`,
        'Ensure MJAPI is running against a migrated database, or set EXPO_PUBLIC_MJ_GRAPHQL_URL to the active GraphQL endpoint.',
        'To skip live integration tests locally, unset MJ_TEST_JWT (and MJ_TEST_REQUIRE_LIVE).',
    ].join(' ');
}

/**
 * Probes `graphqlUrl` with a lightweight GraphQL `__typename` POST using an AbortController timeout.
 * HTTP 2xx–4xx responses prove an HTTP/GraphQL server is listening (auth/validation errors are
 * handled by the provider boot step). HTTP 502/503/504 or network/timeout errors fail fast.
 */
export async function CheckLiveApiReachable(
    graphqlUrl: string,
    options: { TimeoutMs?: number; FetchFn?: PreflightFetchFn; Token?: string } = {},
): Promise<void> {
    const timeoutMs = options.TimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const fetchFn = options.FetchFn ?? createDefaultFetchAdapter();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (options.Token) {
        headers.authorization = `Bearer ${options.Token}`;
    }

    try {
        const res = await fetchFn(graphqlUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({ query: '{ __typename }' }),
            signal: controller.signal,
        });
        if (res.Status === 502 || res.Status === 503 || res.Status === 504) {
            throw new Error(formatProbeErrorMessage(graphqlUrl, `HTTP ${res.Status}`, timeoutMs));
        }
    } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        if (rawMsg.startsWith('[mobile-integration]')) {
            throw err;
        }
        const isAbort = err instanceof Error && err.name === 'AbortError';
        const detail = isAbort ? 'request timed out' : rawMsg;
        throw new Error(formatProbeErrorMessage(graphqlUrl, detail, timeoutMs));
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Normalizes Node's lowercase `Response.status` to {@link PreflightProbeResponse}.
 */
function createDefaultFetchAdapter(): PreflightFetchFn {
    return async (url, init) => {
        const res = await globalThis.fetch(url, init);
        return { Status: res.status };
    };
}

/**
 * Runs integration suite preflight:
 * - No `MJ_TEST_JWT` + non-strict -> returns `skipped` cleanly.
 * - No `MJ_TEST_JWT` + `MJ_TEST_REQUIRE_LIVE=1` -> throws immediately with actionable diagnostic.
 * - `MJ_TEST_JWT` set -> verifies MJAPI is reachable within `timeoutMs`, else fails fast.
 */
export async function RunLivePreflight(
    env: EnvRecord = process.env,
    options: { TimeoutMs?: number; FetchFn?: PreflightFetchFn } = {},
): Promise<LivePreflightResult> {
    const graphqlUrl = ResolveLiveGraphqlUrl(env);
    const hasToken = HasLiveTestToken(env);
    const requireLive = IsLiveRequired(env);

    if (!hasToken) {
        if (requireLive) {
            throw new Error(
                `[mobile-integration] MJ_TEST_REQUIRE_LIVE is enabled, but MJ_TEST_JWT is unset or empty. ` +
                    `Mint a test JWT and set MJ_TEST_JWT (target MJAPI: ${graphqlUrl}).`,
            );
        }
        return {
            Status: 'skipped',
            GraphqlUrl: graphqlUrl,
            Reason: 'MJ_TEST_JWT is not set; skipping live MJAPI integration suites.',
        };
    }

    const token = readTrimmed(env, 'MJ_TEST_JWT');
    await CheckLiveApiReachable(graphqlUrl, {
        TimeoutMs: options.TimeoutMs,
        FetchFn: options.FetchFn ?? createDefaultFetchAdapter(),
        Token: token,
    });

    return { Status: 'ready', GraphqlUrl: graphqlUrl };
}
