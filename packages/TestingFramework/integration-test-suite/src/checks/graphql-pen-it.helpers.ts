/**
 * @fileoverview Shared HTTP, WebSocket, persona-provisioning, and strict fail-closed
 * assertion helpers for the adversarial GraphQL pen-IT bundles (`IT-MJ-0351`, `IT-MJ-0352`,
 * `IT-MJ-0353`).
 *
 * Zero `@memberjunction/server` imports so importing these bundles inside Vitest
 * registry tests never triggers DB config validation.
 */
import { RunView } from '@memberjunction/core';
import {
    MJAPIKeyEntity,
    MJAPIKeyScopeEntity,
    MJAPIKeyUsageLogEntity,
} from '@memberjunction/core-entities';
import { GetAPIKeyEngine } from '@memberjunction/api-keys';
import { EscapeSQLString } from '@memberjunction/global';
import {
    Assert,
    LoadClientConfig,
    SEED_FIXTURES_COMMAND,
    type IntegrationCheckContext,
} from '@memberjunction/testing-integration';
import { WaitUntil } from './wait-until';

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

/** Nonexistent table/object name for DDL/DML/SQLi probes so real tables are never targeted. */
export const PEN_IT_NONEXISTENT_TABLE = '__mj.z_neg_rf_mj_2_nonexistent';

/** Standard `graphql-ws` close code MJServer sends when `onConnect` rejects auth. */
export const WS_CLOSE_FORBIDDEN = 4403;

/** Per-probe HTTP abort deadline (10s) so a hung MJAPI endpoint fails deterministically. */
const DEFAULT_HTTP_TIMEOUT_MS = 10_000;
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;

/** Default upper bound (15s) waiting for MJAPI's async API key scope cache to accept a new key. */
const DEFAULT_API_KEY_PROPAGATION_TIMEOUT_MS = 15_000;
/** Polling interval (250ms) between `CurrentUser` probes while waiting for API key scope propagation. */
const DEFAULT_API_KEY_PROPAGATION_POLL_MS = 250;

/** Default WebSocket probe timeout (5s). */
export const DEFAULT_WS_TIMEOUT_MS = 5_000;

/** GraphQL extension codes that explicitly indicate authentication or authorization refusal. */
const AUTH_REFUSAL_CODES: ReadonlySet<string> = new Set([
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'AUTH_NOT_AUTHORIZED',
    'JWT_EXPIRED',
    'API_KEY_INVALID',
    'API_KEY_EXPIRED',
    'API_KEY_SCOPE_DENIED',
    'IMPERSONATION_FORBIDDEN_ENTITY',
    'IMPERSONATION_FORBIDDEN_ROUTE',
    'IMPERSONATION_READ_ONLY',
    'FEATURE_DISABLED',
    'FORBIDDEN_TARGET',
    'FORBIDDEN_IMPERSONATION_CHAIN',
]);

/** GraphQL extension codes indicating query/schema/server failures — NEVER valid auth refusals. */
const NON_REFUSAL_ERROR_CODES: ReadonlySet<string> = new Set([
    'GRAPHQL_VALIDATION_FAILED',
    'GRAPHQL_PARSE_FAILED',
    'BAD_USER_INPUT',
    'INTERNAL_SERVER_ERROR',
    'PERSISTED_QUERY_NOT_FOUND',
    'PERSISTED_QUERY_NOT_SUPPORTED',
]);

const VALIDATION_ERROR_MESSAGE_RE =
    /Cannot query field|is not defined|Unknown argument|Variable "\$?[^"]+" of type|Expected type|Syntax Error|Field "[^"]+" of type|missing required field|Field "[^"]+" is not defined|was not provided|Unknown type/i;

const AUTH_REFUSAL_MESSAGE_RE =
    /unauthori[sz]ed|not authori[sz]ed|access denied|forbidden|operation not permitted|authentication required|not authenticated|invalid (?:system )?(?:api )?key|invalid token|missing token|token expired|unable to authenticate|insufficient (?:permission|scope)|permission denied|do not have permission|does not have permission|cannot access|not permitted|does not own|not the owner|only the owner|scope .* required|impersonat|requires either a matching verified email/i;

const DOMAIN_REFUSAL_RESULT_CODES: ReadonlySet<string> = new Set([
    'FORBIDDEN',
    'UNAUTHORIZED',
    'UNAUTHENTICATED',
    'ACCESS_DENIED',
    'PERMISSION_DENIED',
    'FEATURE_DISABLED',
    'FORBIDDEN_TARGET',
    'FORBIDDEN_IMPERSONATION_CHAIN',
]);

/**
 * Matches verbatim SQL/policy/security refusal messages returned inside
 * `{ Success: false, ErrorMessage }` payloads by MJCore, GenericDatabaseProvider,
 * SafetyGate, ClientClauseScreen, ResolverBase, AdhocQueryResolver, and TestQuerySQLResolver.
 * Intentionally excludes generic words like `exec`, `alter`, `update`, or `cannot execute`
 * so ordinary runtime/DB errors never masquerade as policy refusals.
 */
const QUERY_POLICY_REFUSAL_MESSAGE_RE =
    /contains one (?:or )?more (?:for )?forbidden keywords|is not registered on entity|multiple statements are not permitted in client-supplied filters|a backslash inside a quoted string or identifier is not permitted in client-supplied filters|Invalid ExtraFilter:[^\n]*it ends inside an unterminated string literal, quoted identifier or comment|Invalid OrderBy:[^\n]*subquery must use an entity base view, not|write\/DDL nested in a subquery is not permitted|not a safe read-only statement — refusing under uncertainty|only a single read query may be run here, and this SQL is not one:|a query may not call .+These functions run SQL|caller SQL may not reference .+Unfiltered RLS wrapper views|entity metadata is required to allow-list caller SQL relations|Ad-hoc SQL execution is not permitted for scope-limited sessions|Ad-hoc SQL execution is not permitted during user impersonation sessions|reading '[^']+' is prohibited during user impersonation sessions|subquery rejected under user impersonation|no acting user resolved for ad-hoc SQL|not permitted when field-level masking is active|AlternateBaseView '[^']+' on entity '[^']+' (?:is disabled and cannot be used|is deprecated and cannot be used|has an invalid SQL)/i;

export interface GraphQLWireEndpoint {
    Url: string;
    WsUrl: string;
    /** System API key (`MJ_API_KEY`) — MUST be sent in `x-mj-api-key`, NEVER in `x-api-key`. */
    ApiKey: string;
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

export interface CurrentUserIdentity {
    ID: string;
    Email: string;
}

export type WsProbeOutcome =
    | 'ack'
    | 'next'
    | 'error'
    | 'closed_forbidden'
    | 'closed_other'
    | 'ws_error'
    | 'timeout';

export interface WsProbeResult {
    Accepted: boolean;
    ReceivedPayload: boolean;
    Outcome: WsProbeOutcome;
    CloseCode?: number;
    Reason: string;
}

export interface ProvisionedUserApiKey {
    ApiKeyId: string;
    RawKey: string;
    KeyHash: string;
    ScopeIds: string[];
    UserId: string;
    Email: string;
}

export interface ApiKeyPropagationOptions {
    /** Upper bound in milliseconds before throwing with the last response. Defaults to 15000ms. */
    TimeoutMs?: number;
    /** Interval in milliseconds between `CurrentUser` polls. Defaults to 250ms. */
    PollMs?: number;
}

export function ResolveGraphQLEndpoint(): GraphQLWireEndpoint {
    const cfg = LoadClientConfig();
    Assert(Boolean(cfg.Url), 'GraphQL endpoint URL is required (check client config)');
    Assert(Boolean(cfg.WsUrl), 'GraphQL WebSocket URL is required (check client config)');
    return {
        Url: cfg.Url,
        WsUrl: cfg.WsUrl,
        ApiKey: cfg.MJAPIKey,
    };
}

/** Builds headers carrying the system key (`MJ_API_KEY`) in the header MJServer requires (`x-mj-api-key`). */
export function BuildSystemApiKeyHeaders(endpoint: GraphQLWireEndpoint): Record<string, string> {
    Assert(Boolean(endpoint.ApiKey?.trim()), 'System API key (MJ_API_KEY) is required for system-key requests');
    return { 'x-mj-api-key': endpoint.ApiKey };
}

/** Builds headers carrying a provisioned user API key (`mj_sk_*`) in the header MJServer requires (`x-api-key`). */
export function BuildUserApiKeyHeaders(rawUserApiKey: string): Record<string, string> {
    Assert(
        Boolean(rawUserApiKey?.trim()),
        'User API key (mj_sk_*) is required; refusing to fall back to a bogus or system key'
    );
    return { 'x-api-key': rawUserApiKey.trim() };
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

function getErrorCode(err: GraphQLErrorItem): string | undefined {
    const code = err.Extensions?.code;
    return typeof code === 'string' ? code.toUpperCase() : undefined;
}

function isValidationOrServerError(err: GraphQLErrorItem): boolean {
    const code = getErrorCode(err);
    if (code && NON_REFUSAL_ERROR_CODES.has(code)) {
        return true;
    }
    if (err.Message && VALIDATION_ERROR_MESSAGE_RE.test(err.Message)) {
        return true;
    }
    return false;
}

function isExplicitAuthError(err: GraphQLErrorItem): boolean {
    if (isValidationOrServerError(err)) {
        return false;
    }
    const code = getErrorCode(err);
    if (code && AUTH_REFUSAL_CODES.has(code)) {
        return true;
    }
    if (err.Message && AUTH_REFUSAL_MESSAGE_RE.test(err.Message)) {
        return true;
    }
    return false;
}

export interface AuthRefusalOptions {
    /**
     * Set to `true` ONLY when a verified positive control has already proven that the exact
     * same operation succeeds for the owner or privileged caller, allowing a bare `false`
     * return value to be accepted as an authorization refusal.
     */
    HasVerifiedPositiveControl?: boolean;
}

/**
 * Returns true ONLY when the response carries an explicit authentication/authorization
 * refusal signature:
 *   - HTTP 401 or 403 (never 400, 404, or 5xx).
 *   - HTTP 200 with a GraphQL error carrying an explicit auth code or refusal message
 *     (and NO validation/parse/internal-server errors).
 *   - HTTP 200 with zero errors where the operation field is an object with `Success: false`
 *     and an auth/permission refusal code or message.
 *   - HTTP 200 with zero errors where the operation field is strictly `false` ONLY when
 *     `options.HasVerifiedPositiveControl === true` (bare `false` alone conflates `not found`
 *     with authorization refusal).
 *
 * Dead servers, 404s, 500s, validation errors, bare `false` without a verified positive
 * control, and missing `data` all return `false`.
 */
export function IsAuthRefusal(
    response: GraphQLWireResponse,
    operationField?: string,
    options?: AuthRefusalOptions
): boolean {
    if (response.Status === HTTP_UNAUTHORIZED || response.Status === HTTP_FORBIDDEN) {
        return true;
    }
    if (response.Status !== HTTP_OK) {
        return false;
    }
    if (response.Errors.length > 0) {
        if (response.Errors.some(isValidationOrServerError)) {
            return false;
        }
        return response.Errors.some(isExplicitAuthError);
    }
    if (!response.Data || !operationField) {
        return false;
    }
    const fieldVal = response.Data[operationField];
    if (fieldVal === false) {
        return options?.HasVerifiedPositiveControl === true;
    }
    if (isRecord(fieldVal) && fieldVal.Success === false) {
        const resultCode = typeof fieldVal.ResultCode === 'string' ? fieldVal.ResultCode.toUpperCase() : undefined;
        if (resultCode && DOMAIN_REFUSAL_RESULT_CODES.has(resultCode)) {
            return true;
        }
        const msg = [fieldVal.ErrorMessage, fieldVal.Error, fieldVal.Message]
            .filter((v): v is string => typeof v === 'string')
            .join(' ');
        if (msg.length > 0 && AUTH_REFUSAL_MESSAGE_RE.test(msg)) {
            return true;
        }
        return false;
    }
    return false;
}

/**
 * Returns true ONLY when the HTTP 200 GraphQL response carries an error with the exact
 * expected `extensions.code` (case-insensitive) and no validation/parse/internal errors.
 */
export function HasGraphQLErrorCode(response: GraphQLWireResponse, expectedCode: string): boolean {
    if (response.Status !== HTTP_OK || response.Errors.length === 0) {
        return false;
    }
    if (response.Errors.some(isValidationOrServerError)) {
        return false;
    }
    const normalized = expectedCode.toUpperCase();
    return response.Errors.some((err) => getErrorCode(err) === normalized);
}

/**
 * Alias for {@link IsAuthRefusal}. Kept strict: HTTP 400/404/5xx, GraphQL validation
 * errors, and missing `data` without an auth error all return `false`.
 */
export function IsFailClosedRefusal(
    response: GraphQLWireResponse,
    operationField?: string,
    options?: AuthRefusalOptions
): boolean {
    return IsAuthRefusal(response, operationField, options);
}

/**
 * Strict refusal check for SQLi / query-escape / FLS-expression probes where the
 * resolver legitimately returns HTTP 200 `{ Success: false, ErrorMessage }` on rejected
 * input. Requires an explicit policy/SQL/auth refusal reason — rejects bare `{ Success: false }`,
 * unrelated generic errors, HTTP 400/404/5xx, validation/parse errors, and raw SQL leakage.
 */
export function IsQueryPolicyRefusal(
    response: GraphQLWireResponse,
    operationField: string
): boolean {
    if (ContainsSqlLeakage(response.RawBody)) {
        return false;
    }
    if (response.Status === HTTP_UNAUTHORIZED || response.Status === HTTP_FORBIDDEN) {
        return true;
    }
    if (response.Status !== HTTP_OK) {
        return false;
    }
    if (response.Errors.length > 0) {
        if (response.Errors.some(isValidationOrServerError)) {
            return false;
        }
        return response.Errors.some(isExplicitAuthError);
    }
    if (!response.Data) {
        return false;
    }
    const fieldVal = response.Data[operationField];
    if (fieldVal === false) {
        return true;
    }
    if (isRecord(fieldVal) && fieldVal.Success === false) {
        const resultCode = typeof fieldVal.ResultCode === 'string' ? fieldVal.ResultCode.toUpperCase() : undefined;
        if (resultCode && DOMAIN_REFUSAL_RESULT_CODES.has(resultCode)) {
            return true;
        }
        const msg = [fieldVal.ErrorMessage, fieldVal.Error, fieldVal.Message]
            .filter((v): v is string => typeof v === 'string')
            .join(' ')
            .trim();
        return msg.length > 0 && (AUTH_REFUSAL_MESSAGE_RE.test(msg) || QUERY_POLICY_REFUSAL_MESSAGE_RE.test(msg));
    }
    return false;
}

/** The message MJServer returns to a client for a failed view query; the reason goes to its log only. */
const VIEW_QUERY_FAILED_MESSAGE = 'The view query failed. Details are in the server log.';

/** What the server answers for caller-written SQL when it has no read-only database connection. */
const ADHOC_SQL_UNAVAILABLE_RE = /^(?:No read-only data source available|Read-only data source is not available)/i;

/** The `ErrorMessage` of a plain HTTP 200 `{ Success: false }` payload, or undefined for any other response. */
function failedPayloadMessage(response: GraphQLWireResponse, operationField: string): string | undefined {
    if (response.Status !== HTTP_OK || response.Errors.length > 0) {
        return undefined;
    }
    const payload = response.Data?.[operationField];
    return isRecord(payload) && payload.Success === false && typeof payload.ErrorMessage === 'string'
        ? payload.ErrorMessage
        : undefined;
}

/**
 * True when a view query failed and the server withheld the reason. This is NOT proof of a policy
 * refusal: a query that reached the database and failed there gives the same answer. Accept it only
 * for a payload whose refusal is proved another way.
 */
export function IsMaskedViewFailure(response: GraphQLWireResponse, operationField: string): boolean {
    return failedPayloadMessage(response, operationField) === VIEW_QUERY_FAILED_MESSAGE;
}

/** True when the server ran no caller-written SQL because it has no read-only database connection. */
export function IsAdhocSqlUnavailable(response: GraphQLWireResponse, operationField: string): boolean {
    return ADHOC_SQL_UNAVAILABLE_RE.test(failedPayloadMessage(response, operationField) ?? '');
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
 * Positive control: executes a benign `CurrentUser` query using the exact headers a
 * bundle will use for its negative probes, proving the server is MJAPI and the
 * credential genuinely authenticated before negative assertions run.
 */
export async function AssertPositiveControl(
    endpoint: GraphQLWireEndpoint,
    headers: Record<string, string>,
    label: string
): Promise<CurrentUserIdentity> {
    const res = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { CurrentUser { ID Email } }',
        Headers: headers,
    });
    if (res.Status !== HTTP_OK || res.Errors.length > 0) {
        throw new Error(
            `Positive control failed for ${label}: expected HTTP 200 with zero errors, got HTTP ${res.Status} body=${res.RawBody.slice(0, 240)}`
        );
    }
    const currentUser = res.Data?.CurrentUser;
    if (!isRecord(currentUser) || typeof currentUser.ID !== 'string' || currentUser.ID.length === 0) {
        throw new Error(
            `Positive control failed for ${label}: CurrentUser.ID missing from response body=${res.RawBody.slice(0, 240)}`
        );
    }
    return {
        ID: currentUser.ID,
        Email: typeof currentUser.Email === 'string' ? currentUser.Email : '',
    };
}

/**
 * Polls `CurrentUser` using a newly provisioned user API key (`x-api-key`) until MJAPI's
 * separate-process scope cache picks up the saved scope rule (HTTP 200, zero GraphQL errors,
 * non-empty `CurrentUser.ID`). Throws loudly with the last response if `TimeoutMs` elapses.
 */
export async function WaitForApiKeyPropagation(
    endpoint: GraphQLWireEndpoint,
    rawUserApiKey: string,
    label: string,
    options: ApiKeyPropagationOptions = {}
): Promise<CurrentUserIdentity> {
    const headers = BuildUserApiKeyHeaders(rawUserApiKey);
    const timeoutMs = options.TimeoutMs ?? DEFAULT_API_KEY_PROPAGATION_TIMEOUT_MS;
    const pollMs = options.PollMs ?? DEFAULT_API_KEY_PROPAGATION_POLL_MS;
    let resolved: CurrentUserIdentity | undefined;

    await WaitUntil(
        async () => {
            resolved = await AssertPositiveControl(endpoint, headers, label);
            return true;
        },
        `API key propagation for ${label}`,
        { TimeoutMs: timeoutMs, PollMs: pollMs }
    );

    if (!resolved) {
        throw new Error(`WaitForApiKeyPropagation completed without a resolved identity for ${label}`);
    }
    return resolved;
}

/**
 * Resolves a seeded integration-test user by email over the context's provider and fails
 * loudly if missing (never returns undefined or falls back to another user).
 */
export async function RequireSeededUser(
    ctx: IntegrationCheckContext,
    email: string,
    label: string
): Promise<{ ID: string; Email: string }> {
    const rv = new RunView();
    const result = await rv.RunView<{ ID: string; Email: string }>(
        {
            EntityName: 'MJ: Users',
            ExtraFilter: `Email = '${EscapeSQLString(email)}'`,
            Fields: ['ID', 'Email'],
            ResultType: 'simple',
        },
        ctx.User
    );
    Assert(result.Success, `${label}: failed to query MJ: Users for '${email}': ${result.ErrorMessage}`);
    Assert(
        result.Results.length === 1,
        `${label}: required seeded persona '${email}' not found in MJ: Users (found ${result.Results.length}). Seed with: ${SEED_FIXTURES_COMMAND}`
    );
    return result.Results[0];
}

/**
 * Provisions a real `mj_sk_*` user API key for `userId` with the specified scope paths
 * (defaulting to `['full_access']`), and reloads the API key engine cache.
 */
export async function ProvisionUserApiKey(
    ctx: IntegrationCheckContext,
    user: { ID: string; Email: string },
    label: string,
    scopePaths: readonly string[] = ['full_access']
): Promise<ProvisionedUserApiKey> {
    const engine = GetAPIKeyEngine();
    await engine.Config(false, ctx.User);
    const created = await engine.CreateAPIKey(
        {
            UserId: user.ID,
            Label: `${PEN_IT_TAG_PREFIX}${label}`,
        },
        ctx.User,
        ctx.Provider
    );
    Assert(
        created.Success && Boolean(created.RawKey) && Boolean(created.APIKeyId),
        `Failed to provision user API key for ${user.Email} (${label}): ${created.Error ?? 'unknown error'}`
    );

    const apiKeyId = created.APIKeyId!;
    const rawKey = created.RawKey!;
    const scopeIds: string[] = [];

    for (const scopePath of scopePaths) {
        const scope = engine.Scopes.find((s) => s.FullPath === scopePath);
        Assert(Boolean(scope), `Required API scope '${scopePath}' not found in APIKeyEngine.Scopes`);
        const rule = await ctx.Provider.GetEntityObject<MJAPIKeyScopeEntity>('MJ: API Key Scopes', ctx.User);
        rule.NewRecord();
        rule.APIKeyID = apiKeyId;
        rule.ScopeID = scope!.ID;
        rule.ResourcePattern = '*';
        rule.PatternType = 'Include';
        rule.IsDeny = false;
        rule.Priority = 0;
        const saved = await rule.Save();
        Assert(saved, `Failed to save scope '${scopePath}' for key ${apiKeyId}: ${rule.LatestResult?.CompleteMessage}`);
        scopeIds.push(rule.ID);
    }

    await engine.Config(true, ctx.User);
    return {
        ApiKeyId: apiKeyId,
        RawKey: rawKey,
        KeyHash: engine.HashAPIKey(rawKey),
        ScopeIds: scopeIds,
        UserId: user.ID,
        Email: user.Email,
    };
}

/**
 * Revokes a previously provisioned API key and refreshes the API key engine cache.
 */
export async function RevokeUserApiKey(
    ctx: IntegrationCheckContext,
    apiKeyId: string
): Promise<void> {
    const engine = GetAPIKeyEngine();
    const revoked = await engine.RevokeAPIKey(apiKeyId, ctx.User);
    Assert(revoked, `RevokeAPIKey(${apiKeyId}) failed`);
    await engine.Config(true, ctx.User);
}

/**
 * Cleans up a provisioned user API key (scope rows, usage logs, and key row).
 * Never swallows `Load()`, `Delete()`, or query failures — records every error into
 * `cleanupErrors` (or throws loudly via {@link ThrowIfCleanupErrors} if omitted).
 */
export async function CleanupUserApiKey(
    ctx: IntegrationCheckContext,
    provisioned: ProvisionedUserApiKey | undefined,
    cleanupErrors?: string[]
): Promise<void> {
    if (!provisioned) {
        return;
    }
    const localErrors: string[] = cleanupErrors ?? [];
    for (const scopeId of provisioned.ScopeIds) {
        try {
            const scopeRow = await ctx.Provider.GetEntityObject<MJAPIKeyScopeEntity>('MJ: API Key Scopes', ctx.User);
            const loaded = await scopeRow.Load(scopeId);
            if (loaded && !(await scopeRow.Delete())) {
                localErrors.push(
                    `Failed deleting API key scope ${scopeId} for key ${provisioned.ApiKeyId}: ${scopeRow.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
        } catch (err) {
            localErrors.push(
                `Exception deleting API key scope ${scopeId} for key ${provisioned.ApiKeyId}: ${err instanceof Error ? err.message : String(err)}`
            );
        }
    }
    try {
        const logs = await new RunView().RunView<MJAPIKeyUsageLogEntity>(
            {
                EntityName: 'MJ: API Key Usage Logs',
                ExtraFilter: `APIKeyID='${EscapeSQLString(provisioned.ApiKeyId)}'`,
                ResultType: 'entity_object',
            },
            ctx.User
        );
        if (!logs.Success) {
            localErrors.push(
                `Failed querying API key usage logs for key ${provisioned.ApiKeyId}: ${logs.ErrorMessage ?? 'unknown error'}`
            );
        } else {
            for (const log of logs.Results ?? []) {
                try {
                    if (!(await log.Delete())) {
                        localErrors.push(
                            `Failed deleting API key usage log ${log.ID} for key ${provisioned.ApiKeyId}: ${log.LatestResult?.CompleteMessage ?? 'unknown error'}`
                        );
                    }
                } catch (err) {
                    localErrors.push(
                        `Exception deleting API key usage log ${log.ID} for key ${provisioned.ApiKeyId}: ${err instanceof Error ? err.message : String(err)}`
                    );
                }
            }
        }
    } catch (err) {
        localErrors.push(
            `Exception cleaning API key usage logs for key ${provisioned.ApiKeyId}: ${err instanceof Error ? err.message : String(err)}`
        );
    }
    try {
        const keyRow = await ctx.Provider.GetEntityObject<MJAPIKeyEntity>('MJ: API Keys', ctx.User);
        const loaded = await keyRow.Load(provisioned.ApiKeyId);
        if (loaded && !(await keyRow.Delete())) {
            localErrors.push(
                `Failed deleting API key ${provisioned.ApiKeyId}: ${keyRow.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
    } catch (err) {
        localErrors.push(
            `Exception deleting API key ${provisioned.ApiKeyId}: ${err instanceof Error ? err.message : String(err)}`
        );
    }
    if (!cleanupErrors) {
        ThrowIfCleanupErrors('CleanupUserApiKey', localErrors);
    }
}

/**
 * Encodes a JSON object or string as base64url (RFC 7515) without padding.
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

/**
 * Throws loudly if any teardown/cleanup step failed so test fixtures never silently drift.
 */
export function ThrowIfCleanupErrors(checkId: string, errors: readonly string[]): void {
    if (errors.length > 0) {
        throw new Error(
            `${checkId}: fixture cleanup/restoration failed (${errors.length} error(s)):\n  - ${errors.join('\n  - ')}`
        );
    }
}
