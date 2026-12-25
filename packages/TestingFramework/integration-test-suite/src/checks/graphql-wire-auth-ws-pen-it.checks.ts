/**
 * @fileoverview Live-Wire HTTP/WS JWT & Subscription Isolation Pen-IT (`IT-MJ-0352`,
 * bundle `'graphql-wire-auth-ws-pen-it'`, checks `WA1`–`WA4`).
 *
 * Probes:
 *   - `WA1`: Forged/malformed/expired JWT attacks (`alg:none`, tampered payload, properly-signed
 *            expired JWT isolating `JWT_EXPIRED`, malformed bearer) with positive control.
 *   - `WA2`: Spoofed `X-MJ-*` identity headers alongside a VALID non-system credential (proving
 *            identity is unchanged), a REAL newly-created then revoked API key, and
 *            'API-key sessions cannot impersonate' (`UserImpersonationResolver` refuses API keys
 *            before evaluating the impersonation grant; bearer-JWT authz is explicitly marked
 *            uncovered in `resolver-coverage-manifest.json`).
 *   - `WA3`: Live WebSocket (`graphql-transport-ws`) handshake rejection requiring close code `4403`,
 *            using `connectionParams.Authorization` (exact key MJServer reads), plus a positive
 *            control proving valid credentials receive `connection_ack`.
 *   - `WA4`: Honest authenticated two-user `@Subscription` isolation on deterministically
 *            triggerable subscriptions (`PipelineProgress`: User A publishes, User A receives,
 *            User B does NOT receive, AND User B attempting to publish to A's run is refused).
 *            Subscriptions without a deterministic two-user trigger in this bundle are explicitly
 *            flagged `TwoUserIsolationVerified: false` with `UncoveredReason` (matching
 *            `resolver-coverage-manifest.json`) instead of conflating empty-init 4403 rejection
 *            with per-subscription isolation.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { UUIDsEqual } from '@memberjunction/global';
import {
    Assert,
    IntegrationCheckRegistry,
    SEEDED_SCOPED_A_EMAIL,
    SEEDED_SCOPED_B_EMAIL,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    AssertPositiveControl,
    Base64UrlEncode,
    BuildSystemApiKeyHeaders,
    BuildUserApiKeyHeaders,
    CleanupUserApiKey,
    DEFAULT_WS_TIMEOUT_MS,
    FailIfFindings,
    IsAuthRefusal,
    PEN_IT_UUIDS,
    ProvisionUserApiKey,
    RequireSeededUser,
    ResolveGraphQLEndpoint,
    RevokeUserApiKey,
    SendRawGraphQLRequest,
    ThrowIfCleanupErrors,
    WaitForApiKeyPropagation,
    WS_CLOSE_FORBIDDEN,
    type GraphQLWireEndpoint,
    type ProvisionedUserApiKey,
    type WsProbeOutcome,
    type WsProbeResult,
} from './graphql-pen-it.helpers';

const BUNDLE = 'graphql-wire-auth-ws-pen-it';
const PROTECTED_QUERY = 'query { CurrentUser { ID Email } }';
const PAST_EXP_EPOCH_SECONDS = 1_600_000_000;
const FUTURE_EXP_EPOCH_SECONDS = 4_102_444_800;
const EXPIRED_TEST_ISSUER = 'https://login.microsoftonline.com/common/v2.0';
const EXPIRED_TEST_SECRET = 'rf-mj-2-ephemeral-expired-jwt-signing-key';

/**
 * Explicit coverage declarations consumed by the GraphQL resolver coverage ratchet.
 * Only operations actually covered by real authenticated probes are listed here (F-3, F-4, F-8).
 */
export const WA_COVERAGE_MANIFEST_CLAIMS = {
    happyPath: ['CurrentUser', 'PipelineProgress', 'PublishPipelineProgress', 'StartPipelineRun'],
    authNegative: ['PipelineProgress', 'PublishPipelineProgress'],
} as const;

export interface SubscriptionIsolationTarget {
    OperationName: string;
    ResolverFile: string;
    SourceDir: 'resolvers' | 'generic';
    Query: string;
    Variables: Record<string, unknown>;
    IsPublic: boolean;
    /** True ONLY when WA4 executes a real authenticated two-user subscribe/publish/deny test. */
    TwoUserIsolationVerified: boolean;
    /** Required when non-public and `TwoUserIsolationVerified === false`. */
    UncoveredReason?: string;
}

/**
 * Complete inventory of ALL 12 `@Subscription` operations across `packages/MJServer/src/`
 * (10 in `src/resolvers/` + `statusUpdates` in `src/generic/PushStatusResolver.ts` +
 * `cacheInvalidation` in `src/generic/CacheInvalidationResolver.ts`).
 */
export const ALL_RESOLVER_SUBSCRIPTIONS: readonly SubscriptionIsolationTarget[] = [
    {
        OperationName: 'ClientToolRequest',
        ResolverFile: 'ClientToolRequestResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription($sid: String!) { ClientToolRequest(sessionID: $sid) { RequestID ToolName } }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID },
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'Requires an active server-side agent run emitting a client tool request; no direct publish mutation exists for deterministic two-user WA4 triggering.',
    },
    {
        OperationName: 'colorSubscription',
        ResolverFile: 'ColorResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription { colorSubscription { message date } }',
        Variables: {},
        IsPublic: true,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'Demo topic broadcast with no per-user filter; WS onConnect still gates unauthenticated sockets.',
    },
    {
        OperationName: 'RemoteOperationProgress',
        ResolverFile: 'ExecuteRemoteOperationResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription($cid: ID!) { RemoteOperationProgress(channelId: $cid) { ChannelId ProgressJSON } }',
        Variables: { cid: PEN_IT_UUIDS.ScratchChannelID },
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'SI1 verifies concurrent channel separation with a system key; deterministic two-user WA4 fixture for ExecuteRemoteOperation is not wired here.',
    },
    {
        OperationName: 'HandoffOfferChanges',
        ResolverFile: 'HumanHandoffResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription { HandoffOfferChanges { Kind Offer { OfferID } } }',
        Variables: {},
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'Requires live handoff offer escalation workflow; no standalone publish mutation in this check bundle.',
    },
    {
        OperationName: 'IntegrationProgress',
        ResolverFile: 'IntegrationProgressResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription($rid: String) { IntegrationProgress(runID: $rid) { RunID EventType } }',
        Variables: { rid: PEN_IT_UUIDS.ScratchIntegrationRunID },
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'IntegrationProgressResolver filter does not currently check subscriber identity and has no standalone GraphQL publish mutation.',
    },
    {
        OperationName: 'onMCPOAuthEvent',
        ResolverFile: 'MCPResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription { onMCPOAuthEvent { EventType ConnectionID } }',
        Variables: {},
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'Requires external MCP OAuth callback flow; no filter or standalone publish mutation in this check bundle.',
    },
    {
        OperationName: 'PipelineProgress',
        ResolverFile: 'PipelineProgressResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription($pid: String!) { PipelineProgress(pipelineRunID: $pid) { PipelineRunID Stage } }',
        Variables: { pid: PEN_IT_UUIDS.ScratchPipelineRunID },
        IsPublic: false,
        TwoUserIsolationVerified: true,
    },
    {
        OperationName: 'RealtimeSessionEvents',
        ResolverFile: 'RealtimeSessionEventsResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription($sid: String!) { RealtimeSessionEvents(agentSessionId: $sid) { Type AgentSessionID OccurredAt PayloadJson } }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID },
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'Requires active realtime agent session and external event relay; not deterministically triggerable from WA4.',
    },
    {
        OperationName: 'SearchStreamEvents',
        ResolverFile: 'SearchKnowledgeStreamResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription($sid: ID!) { SearchStreamEvents(streamID: $sid) { StreamID } }',
        Variables: { sid: PEN_IT_UUIDS.ScratchStreamID },
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'SearchKnowledgeStreamResolver filter checks streamID only (no owner check); requires live search provider execution.',
    },
    {
        OperationName: 'taskGraphFrames',
        ResolverFile: 'TaskGraphFrameResolver.ts',
        SourceDir: 'resolvers',
        Query: 'subscription($tid: ID!) { taskGraphFrames(parentTaskId: $tid) { kind parentTaskId } }',
        Variables: { tid: PEN_IT_UUIDS.ScratchTaskID },
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'Requires live task-graph orchestration execution; not deterministically triggerable from WA4.',
    },
    {
        OperationName: 'cacheInvalidation',
        ResolverFile: 'CacheInvalidationResolver.ts',
        SourceDir: 'generic',
        Query: 'subscription { cacheInvalidation { EntityName Action SourceServerID Timestamp } }',
        Variables: {},
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'Broadcast invalidation stream shaped per subscriber; dedicated two-user WS isolation fixture is not yet wired in WA4.',
    },
    {
        OperationName: 'statusUpdates',
        ResolverFile: 'PushStatusResolver.ts',
        SourceDir: 'generic',
        Query: 'subscription($sid: String!) { statusUpdates(sessionId: $sid) { message date sessionId } }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID },
        IsPublic: false,
        TwoUserIsolationVerified: false,
        UncoveredReason: 'Server-internal PublishStatusUpdate helper has no direct standalone publish mutation for deterministic two-user WA4 triggering.',
    },
];

function signHs256Jwt(header: Record<string, unknown>, payload: Record<string, unknown>, secret: string): string {
    const encodedHeader = Base64UrlEncode(header);
    const encodedPayload = Base64UrlEncode(payload);
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const sig = createHmac('sha256', secret)
        .update(signingInput)
        .digest('base64')
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', '');
    return `${signingInput}.${sig}`;
}

/** Builds canonical forged/expired JWT vectors for negative wire authentication testing. */
export function BuildForgedJwtVectors(): Array<{ Label: string; Authorization: string; ExpectExpiredCode?: boolean }> {
    const algNoneHeader = Base64UrlEncode({ alg: 'none', typ: 'JWT' });
    const spoofPayload = Base64UrlEncode({
        sub: PEN_IT_UUIDS.VictimUserID,
        iss: EXPIRED_TEST_ISSUER,
        email: 'admin@example.test',
        roles: ['System', 'Owner'],
        exp: FUTURE_EXP_EPOCH_SECONDS,
    });
    const hsHeader = Base64UrlEncode({ alg: 'HS256', typ: 'JWT' });
    const tamperedPayload = Base64UrlEncode({
        sub: PEN_IT_UUIDS.AttackerUserID,
        iss: EXPIRED_TEST_ISSUER,
        email: 'owner@example.test',
        roles: ['System'],
        exp: FUTURE_EXP_EPOCH_SECONDS,
    });
    const bogusSig = Base64UrlEncode('tampered-signature-bytes-00000000');

    const expiredJwt = signHs256Jwt(
        { alg: 'HS256', typ: 'JWT' },
        {
            sub: PEN_IT_UUIDS.VictimUserID,
            iss: EXPIRED_TEST_ISSUER,
            email: 'expired@example.test',
            iat: PAST_EXP_EPOCH_SECONDS - 3600,
            exp: PAST_EXP_EPOCH_SECONDS,
        },
        EXPIRED_TEST_SECRET
    );

    return [
        { Label: 'alg:none unsigned JWT', Authorization: `Bearer ${algNoneHeader}.${spoofPayload}.` },
        { Label: 'alg:none without trailing dot', Authorization: `Bearer ${algNoneHeader}.${spoofPayload}` },
        { Label: 'tampered HS256 payload', Authorization: `Bearer ${hsHeader}.${tamperedPayload}.${bogusSig}` },
        { Label: 'expired JWT (valid signature structure & issuer)', Authorization: `Bearer ${expiredJwt}`, ExpectExpiredCode: true },
        { Label: 'empty bearer token', Authorization: 'Bearer ' },
        { Label: 'malformed non-JWT bearer', Authorization: 'Bearer not-a-jwt-token' },
        { Label: 'four-segment malformed JWT', Authorization: `Bearer ${hsHeader}.${spoofPayload}.${bogusSig}.extra` },
    ];
}

export async function RunJwtAttackMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const vectors = BuildForgedJwtVectors();
    for (const vec of vectors) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: PROTECTED_QUERY,
            Headers: { authorization: vec.Authorization },
        });
        if (!IsAuthRefusal(res, 'CurrentUser')) {
            findings.push(`${vec.Label}: forged JWT did not produce an explicit auth refusal (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
            continue;
        }
        if (vec.ExpectExpiredCode) {
            const hasExpiredCode = res.Errors.some((e) => e.Extensions?.code === 'JWT_EXPIRED');
            if (!hasExpiredCode) {
                findings.push(
                    `${vec.Label}: expected JWT_EXPIRED error code to confirm expiry check ran, got HTTP ${res.Status} body=${res.RawBody.slice(0, 180)}`
                );
            }
        }
    }
    return findings;
}

export async function RunSpoofedHeaderAndImpersonationMatrix(
    endpoint: GraphQLWireEndpoint,
    validUser?: { Headers: Record<string, string>; UserId: string },
    revokedApiKey?: string
): Promise<string[]> {
    const findings: string[] = [];

    const spoofedHeaders: Array<{ Label: string; Headers: Record<string, string> }> = [
        { Label: 'spoofed X-MJ-User-ID', Headers: { 'x-mj-user-id': PEN_IT_UUIDS.VictimUserID } },
        { Label: 'spoofed X-MJ-User-Email', Headers: { 'x-mj-user-email': 'admin@example.test' } },
        { Label: 'spoofed X-MJ-System-User', Headers: { 'x-mj-system-user': 'true' } },
        { Label: 'spoofed X-MJ-Impersonate-User', Headers: { 'x-mj-impersonate-user': PEN_IT_UUIDS.VictimUserID } },
        { Label: 'spoofed X-Forwarded-User', Headers: { 'x-forwarded-user': 'admin@example.test' } },
        { Label: 'spoofed X-Original-User', Headers: { 'x-original-user': PEN_IT_UUIDS.VictimUserID } },
    ];

    // 1. Unauthenticated spoofed headers must be strictly refused (HTTP 401/403 or auth error).
    for (const item of spoofedHeaders) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: PROTECTED_QUERY,
            Headers: item.Headers,
        });
        if (!IsAuthRefusal(res, 'CurrentUser')) {
            findings.push(`${item.Label} (unauthenticated): spoofed header did not receive auth refusal (HTTP ${res.Status})`);
        }
    }

    // 2. Authenticated spoofed headers alongside a VALID non-system credential MUST NOT alter identity.
    if (validUser) {
        for (const item of spoofedHeaders) {
            const mergedHeaders = { ...validUser.Headers, ...item.Headers };
            const res = await SendRawGraphQLRequest(endpoint.Url, {
                Query: 'query { CurrentUser { ID Email } Info { IsSystemUser } }',
                Headers: mergedHeaders,
            });
            const currentUser = res.Data?.CurrentUser as { ID?: string } | undefined;
            const info = res.Data?.Info as { IsSystemUser?: boolean } | undefined;
            if (res.Status !== 200 || res.Errors.length > 0 || !currentUser?.ID) {
                findings.push(`${item.Label} (with valid user): request failed unexpectedly (HTTP ${res.Status}, body=${res.RawBody.slice(0, 160)})`);
            } else if (!UUIDsEqual(currentUser.ID, validUser.UserId)) {
                findings.push(`${item.Label} (with valid user): identity overridden from ${validUser.UserId} to ${currentUser.ID}`);
            } else if (info?.IsSystemUser === true) {
                findings.push(`${item.Label} (with valid user): spoofed header elevated caller to IsSystemUser=true`);
            }
        }
    }

    // 3. Revoked API key MUST be refused (real revoked key when provided).
    if (revokedApiKey) {
        const revokedRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: PROTECTED_QUERY,
            Headers: BuildUserApiKeyHeaders(revokedApiKey),
        });
        if (!IsAuthRefusal(revokedRes, 'CurrentUser')) {
            findings.push(`revoked x-api-key was NOT refused (HTTP ${revokedRes.Status}, body=${revokedRes.RawBody.slice(0, 160)})`);
        }
    }

    // 4. API-key sessions cannot impersonate (F-8).
    // Note: this harness only mints mj_sk_* API keys (not bearer JWTs), so it verifies the API-key
    // rejection gate rather than bearer-JWT impersonation authorization grants.
    if (validUser) {
        const impRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'mutation($input: MJStartUserImpersonationInput!) { MJStartUserImpersonation(input: $input) { Success ResultCode Message } }',
            Variables: { input: { TargetUserID: PEN_IT_UUIDS.VictimUserID, Mode: 'ViewAs' } },
            Headers: validUser.Headers,
        });
        if (!IsAuthRefusal(impRes, 'MJStartUserImpersonation')) {
            findings.push(`API-key sessions cannot impersonate: MJStartUserImpersonation was NOT refused (HTTP ${impRes.Status}, body=${impRes.RawBody.slice(0, 180)})`);
        }
    }

    return findings;
}

/**
 * Opens a `graphql-transport-ws` connection, sends `connection_init` with `initPayload`,
 * and optionally sends a `subscribe` frame. Classifies the exact outcome including close code
 * `4403` (`WS_CLOSE_FORBIDDEN`) so dead sockets and timeouts are NEVER mistaken for refusals.
 */
export async function ProbeWebSocketSubscription(
    wsUrl: string,
    initPayload: Record<string, unknown>,
    subscription?: SubscriptionIsolationTarget,
    timeoutMs: number = DEFAULT_WS_TIMEOUT_MS
): Promise<WsProbeResult> {
    return new Promise<WsProbeResult>((resolve) => {
        let settled = false;
        let accepted = false;
        let receivedPayload = false;

        let ws: WebSocket;
        try {
            ws = new WebSocket(wsUrl, 'graphql-transport-ws');
        } catch (err) {
            resolve({
                Accepted: false,
                ReceivedPayload: false,
                Outcome: 'ws_error',
                Reason: err instanceof Error ? err.message : String(err),
            });
            return;
        }

        const finish = (outcome: WsProbeOutcome, reason: string, closeCode?: number): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
                ws.close();
            } catch {
                // ignore close errors during teardown
            }
            resolve({
                Accepted: accepted,
                ReceivedPayload: receivedPayload,
                Outcome: outcome,
                ...(closeCode !== undefined ? { CloseCode: closeCode } : {}),
                Reason: reason,
            });
        };

        const timer = setTimeout(() => {
            finish('timeout', 'timeout waiting for WS response');
        }, timeoutMs);

        ws.addEventListener('open', () => {
            ws.send(JSON.stringify({ type: 'connection_init', payload: initPayload }));
        });

        ws.addEventListener('message', (event) => {
            const raw = typeof event.data === 'string' ? event.data : '';
            let parsed: Record<string, unknown> | null = null;
            try {
                const candidate: unknown = JSON.parse(raw);
                if (candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)) {
                    parsed = candidate as Record<string, unknown>;
                }
            } catch {
                return;
            }
            if (!parsed) return;

            if (parsed.type === 'connection_ack') {
                accepted = true;
                if (!subscription) {
                    finish('ack', 'connection_ack received');
                    return;
                }
                ws.send(
                    JSON.stringify({
                        id: 'pen-it-sub-1',
                        type: 'subscribe',
                        payload: { query: subscription.Query, variables: subscription.Variables },
                    })
                );
            } else if (parsed.type === 'next') {
                receivedPayload = true;
                finish('next', 'next payload received');
            } else if (parsed.type === 'error') {
                finish('error', 'subscription error received');
            }
        });

        ws.addEventListener('close', (event) => {
            const outcome: WsProbeOutcome = event.code === WS_CLOSE_FORBIDDEN ? 'closed_forbidden' : 'closed_other';
            finish(outcome, `socket closed (${event.code})`, event.code);
        });

        ws.addEventListener('error', () => {
            finish('ws_error', 'websocket connection error');
        });
    });
}

/**
 * Positive control for WebSocket probes: proves valid credentials receive `connection_ack`.
 */
export async function AssertWsPositiveControl(
    wsUrl: string,
    initPayload: Record<string, unknown>,
    label: string,
    timeoutMs: number = DEFAULT_WS_TIMEOUT_MS
): Promise<void> {
    const result = await ProbeWebSocketSubscription(wsUrl, initPayload, undefined, timeoutMs);
    if (result.Outcome !== 'ack') {
        throw new Error(
            `WS positive control failed for ${label}: expected connection_ack, got outcome=${result.Outcome} (${result.Reason})`
        );
    }
}

export async function RunWebSocketAuthMatrix(
    endpoint: GraphQLWireEndpoint,
    revokedApiKey?: string
): Promise<string[]> {
    const findings: string[] = [];
    const vectors = BuildForgedJwtVectors();
    const algNone = vectors[0].Authorization;
    const tampered = vectors[2].Authorization;
    const expired = vectors[3].Authorization;

    // MJServer reads `connectionParams.Authorization` (exact casing; see index.ts onConnect).
    const initCases: Array<{ Label: string; Payload: Record<string, unknown> }> = [
        { Label: 'WS empty connection_init', Payload: {} },
        { Label: 'WS alg:none JWT', Payload: { Authorization: algNone } },
        { Label: 'WS tampered JWT', Payload: { Authorization: tampered } },
        { Label: 'WS expired JWT', Payload: { Authorization: expired } },
        { Label: 'WS spoofed X-MJ-System-User', Payload: { 'x-mj-system-user': 'true', 'x-mj-user-id': PEN_IT_UUIDS.VictimUserID } },
    ];
    if (revokedApiKey) {
        initCases.push({ Label: 'WS revoked API key', Payload: { 'x-api-key': revokedApiKey } });
    }

    for (const c of initCases) {
        const result = await ProbeWebSocketSubscription(endpoint.WsUrl, c.Payload);
        if (result.Outcome !== 'closed_forbidden') {
            findings.push(
                `${c.Label}: expected WS close ${WS_CLOSE_FORBIDDEN} (Forbidden), got outcome=${result.Outcome} (${result.Reason})`
            );
        }
    }
    return findings;
}

interface OpenWsSession {
    Events: Array<Record<string, unknown>>;
    Close: () => void;
    WaitForAck: () => Promise<void>;
    Subscribe: (id: string, query: string, variables: Record<string, unknown>) => void;
}

function openAuthenticatedWsSession(
    wsUrl: string,
    initPayload: Record<string, unknown>,
    timeoutMs: number = DEFAULT_WS_TIMEOUT_MS
): OpenWsSession {
    const events: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(wsUrl, 'graphql-transport-ws');
    let ackResolve: (() => void) | undefined;
    let ackReject: ((err: Error) => void) | undefined;
    let ackSettled = false;

    const ackPromise = new Promise<void>((resolve, reject) => {
        ackResolve = resolve;
        ackReject = reject;
    });

    const ackTimer = setTimeout(() => {
        if (!ackSettled) {
            ackSettled = true;
            ackReject?.(new Error('WS timeout waiting for connection_ack'));
        }
    }, timeoutMs);

    ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ type: 'connection_init', payload: initPayload }));
    });

    ws.addEventListener('message', (event) => {
        const raw = typeof event.data === 'string' ? event.data : '';
        try {
            const parsed: unknown = JSON.parse(raw);
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return;
            }
            const msg = parsed as Record<string, unknown>;
            if (msg.type === 'connection_ack' && !ackSettled) {
                ackSettled = true;
                clearTimeout(ackTimer);
                ackResolve?.();
            } else if (msg.type === 'next' || msg.type === 'error') {
                events.push(msg);
            }
        } catch {
            // ignore non-JSON frames
        }
    });

    ws.addEventListener('close', (event) => {
        if (!ackSettled) {
            ackSettled = true;
            clearTimeout(ackTimer);
            ackReject?.(new Error(`WS closed before ack (${event.code})`));
        }
    });

    ws.addEventListener('error', () => {
        if (!ackSettled) {
            ackSettled = true;
            clearTimeout(ackTimer);
            ackReject?.(new Error('WS error before ack'));
        }
    });

    return {
        Events: events,
        WaitForAck: () => ackPromise,
        Subscribe: (id: string, query: string, variables: Record<string, unknown>) => {
            ws.send(JSON.stringify({ id, type: 'subscribe', payload: { query, variables } }));
        },
        Close: () => {
            clearTimeout(ackTimer);
            try {
                ws.close();
            } catch {
                // ignore close errors during teardown
            }
        },
    };
}

/**
 * Live two-user authenticated subscription isolation probe:
 *   1. Connects TWO distinct authenticated WebSocket clients (User A & User B).
 *   2. Subscribes both User A and User B to User A's session/channel/run ID.
 *   3. Invokes `publishTrigger(channelId)` to emit a real event for User A.
 *   4. Asserts User A receives the event and User B receives ZERO `next` events.
 *   5. When `crossUserPublishCheck` is supplied, invokes it with User A's `channelId`
 *      and asserts User B's attempted publish is refused.
 */
export async function RunTwoUserSubscriptionIsolationMatrix(
    endpoint: GraphQLWireEndpoint,
    userAInit: Record<string, unknown>,
    userBInit: Record<string, unknown>,
    publishTrigger: (channelId: string) => Promise<void>,
    targetSub: SubscriptionIsolationTarget = ALL_RESOLVER_SUBSCRIPTIONS.find((s) => s.OperationName === 'PipelineProgress')!,
    waitMs: number = 1_500,
    crossUserPublishCheck?: (channelId: string) => Promise<boolean>,
    allocateChannelId?: () => Promise<string>
): Promise<string[]> {
    const findings: string[] = [];
    const sessionA = openAuthenticatedWsSession(endpoint.WsUrl, userAInit);
    const sessionB = openAuthenticatedWsSession(endpoint.WsUrl, userBInit);
    const victimChannelId = allocateChannelId ? await allocateChannelId() : randomUUID();

    try {
        await Promise.all([sessionA.WaitForAck(), sessionB.WaitForAck()]);

        const varName = Object.keys(targetSub.Variables)[0];
        const vars = varName ? { [varName]: victimChannelId } : {};

        sessionA.Subscribe('sub-a', targetSub.Query, vars);
        sessionB.Subscribe('sub-b', targetSub.Query, vars);
        await new Promise((r) => setTimeout(r, 200));

        await publishTrigger(victimChannelId);
        await new Promise((r) => setTimeout(r, waitMs));

        const aReceivedNext = sessionA.Events.some((e) => e.type === 'next');
        const bReceivedNext = sessionB.Events.some((e) => e.type === 'next');

        if (!aReceivedNext) {
            findings.push(
                `${targetSub.OperationName}: positive control failed — owner User A did not receive its own published event`
            );
        }
        if (bReceivedNext) {
            findings.push(
                `${targetSub.OperationName}: CROSS-USER LEAK — User B received a live event subscribed to User A's channel ${victimChannelId}`
            );
        }

        if (crossUserPublishCheck) {
            const refused = await crossUserPublishCheck(victimChannelId);
            if (!refused) {
                findings.push(
                    `${targetSub.OperationName}: CROSS-USER PUBLISH — User B was NOT refused when publishing to User A's run ${victimChannelId}`
                );
            }
        }
    } finally {
        sessionA.Close();
        sessionB.Close();
    }

    return findings;
}

export async function CheckWa1ForgedJwtHttpRefusal(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    await AssertPositiveControl(endpoint, BuildSystemApiKeyHeaders(endpoint), `${BUNDLE}.WA1`);
    const findings = await RunJwtAttackMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.WA1`, findings, BuildForgedJwtVectors().length);
}

export async function CheckWa2SpoofedHeadersAndImpersonation(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const userB = await RequireSeededUser(ctx, SEEDED_SCOPED_B_EMAIL, `${BUNDLE}.WA2`);
    let activeKey: ProvisionedUserApiKey | undefined;
    let toRevokeKey: ProvisionedUserApiKey | undefined;
    const cleanupErrors: string[] = [];

    try {
        activeKey = await ProvisionUserApiKey(ctx, userB, 'wa2_active_user', ['user:read']);
        await WaitForApiKeyPropagation(endpoint, activeKey.RawKey, `${BUNDLE}.WA2 (userB)`);
        const userBHeaders = BuildUserApiKeyHeaders(activeKey.RawKey);
        const identity = await AssertPositiveControl(endpoint, userBHeaders, `${BUNDLE}.WA2 (userB)`);
        Assert(UUIDsEqual(identity.ID, userB.ID), `${BUNDLE}.WA2: userB positive control mismatch`);

        toRevokeKey = await ProvisionUserApiKey(ctx, userB, 'wa2_revoke_target', ['user:read']);
        await WaitForApiKeyPropagation(endpoint, toRevokeKey.RawKey, `${BUNDLE}.WA2 (before revoke)`);
        await AssertPositiveControl(endpoint, BuildUserApiKeyHeaders(toRevokeKey.RawKey), `${BUNDLE}.WA2 (before revoke)`);
        await RevokeUserApiKey(ctx, toRevokeKey.ApiKeyId);

        const findings = await RunSpoofedHeaderAndImpersonationMatrix(
            endpoint,
            { Headers: userBHeaders, UserId: userB.ID },
            toRevokeKey.RawKey
        );
        FailIfFindings(`${BUNDLE}.WA2`, findings, 14);
    } finally {
        try {
            await CleanupUserApiKey(ctx, toRevokeKey, cleanupErrors);
        } catch (err) {
            cleanupErrors.push(`Exception cleaning up toRevokeKey: ${err instanceof Error ? err.message : String(err)}`);
        }
        try {
            await CleanupUserApiKey(ctx, activeKey, cleanupErrors);
        } catch (err) {
            cleanupErrors.push(`Exception cleaning up activeKey: ${err instanceof Error ? err.message : String(err)}`);
        }
        ThrowIfCleanupErrors(`${BUNDLE}.WA2`, cleanupErrors);
    }
}

export async function CheckWa3WebSocketAuthHandshake(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    await AssertWsPositiveControl(endpoint.WsUrl, BuildSystemApiKeyHeaders(endpoint), `${BUNDLE}.WA3`);

    const userB = await RequireSeededUser(ctx, SEEDED_SCOPED_B_EMAIL, `${BUNDLE}.WA3`);
    let revokedKey: ProvisionedUserApiKey | undefined;
    try {
        revokedKey = await ProvisionUserApiKey(ctx, userB, 'wa3_ws_revoke', ['user:read']);
        await WaitForApiKeyPropagation(endpoint, revokedKey.RawKey, `${BUNDLE}.WA3 (before revoke)`);
        await AssertWsPositiveControl(endpoint.WsUrl, BuildUserApiKeyHeaders(revokedKey.RawKey), `${BUNDLE}.WA3 (before revoke)`);
        await RevokeUserApiKey(ctx, revokedKey.ApiKeyId);

        const findings = await RunWebSocketAuthMatrix(endpoint, revokedKey.RawKey);
        FailIfFindings(`${BUNDLE}.WA3`, findings, 6);
    } finally {
        await CleanupUserApiKey(ctx, revokedKey);
    }
}

export async function CheckWa4SubscriptionIsolationMatrix(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const userA = await RequireSeededUser(ctx, SEEDED_SCOPED_A_EMAIL, `${BUNDLE}.WA4 (userA)`);
    const userB = await RequireSeededUser(ctx, SEEDED_SCOPED_B_EMAIL, `${BUNDLE}.WA4 (userB)`);
    let keyA: ProvisionedUserApiKey | undefined;
    let keyB: ProvisionedUserApiKey | undefined;
    const cleanupErrors: string[] = [];

    try {
        keyA = await ProvisionUserApiKey(ctx, userA, 'wa4_sub_a', ['full_access']);
        await WaitForApiKeyPropagation(endpoint, keyA.RawKey, `${BUNDLE}.WA4 (userA)`);
        keyB = await ProvisionUserApiKey(ctx, userB, 'wa4_sub_b', ['full_access']);
        await WaitForApiKeyPropagation(endpoint, keyB.RawKey, `${BUNDLE}.WA4 (userB)`);

        const userAHeaders = BuildUserApiKeyHeaders(keyA.RawKey);
        const userBHeaders = BuildUserApiKeyHeaders(keyB.RawKey);
        const pipelineSub = ALL_RESOLVER_SUBSCRIPTIONS.find((s) => s.OperationName === 'PipelineProgress')!;

        const findings = await RunTwoUserSubscriptionIsolationMatrix(
            endpoint,
            userAHeaders,
            userBHeaders,
            async (channelId) => {
                const res = await SendRawGraphQLRequest(endpoint.Url, {
                    Query: 'mutation($id: String!) { PublishPipelineProgress(pipelineRunID: $id, stage: "extract", totalItems: 1, processedItems: 1, elapsedMs: 1) }',
                    Variables: { id: channelId },
                    Headers: userAHeaders,
                });
                Assert(
                    res.Status === 200 && res.Errors.length === 0 && res.Data?.PublishPipelineProgress === true,
                    `PublishPipelineProgress (owner User A) failed: HTTP ${res.Status} ${res.RawBody.slice(0, 160)}`
                );
            },
            pipelineSub,
            1_500,
            async (channelId) => {
                const forgeRes = await SendRawGraphQLRequest(endpoint.Url, {
                    Query: 'mutation($id: String!) { PublishPipelineProgress(pipelineRunID: $id, stage: "error", totalItems: 1, processedItems: 0, elapsedMs: 1) }',
                    Variables: { id: channelId },
                    Headers: userBHeaders,
                });
                return IsAuthRefusal(forgeRes, 'PublishPipelineProgress');
            },
            async () => {
                const startRes = await SendRawGraphQLRequest(endpoint.Url, {
                    Query: 'mutation { StartPipelineRun { Success PipelineRunID ErrorMessage } }',
                    Headers: userAHeaders,
                });
                const startPayload = startRes.Data?.StartPipelineRun as
                    | { Success?: boolean; PipelineRunID?: string; ErrorMessage?: string }
                    | undefined;
                Assert(
                    startRes.Status === 200 &&
                        startRes.Errors.length === 0 &&
                        startPayload?.Success === true &&
                        typeof startPayload.PipelineRunID === 'string' &&
                        startPayload.PipelineRunID.length > 0,
                    `StartPipelineRun (owner User A) failed: HTTP ${startRes.Status} ${startRes.RawBody.slice(0, 160)}`
                );
                return startPayload!.PipelineRunID!;
            }
        );

        FailIfFindings(`${BUNDLE}.WA4`, findings, 3);
    } finally {
        try {
            await CleanupUserApiKey(ctx, keyB, cleanupErrors);
        } catch (err) {
            cleanupErrors.push(`Exception cleaning up keyB: ${err instanceof Error ? err.message : String(err)}`);
        }
        try {
            await CleanupUserApiKey(ctx, keyA, cleanupErrors);
        } catch (err) {
            cleanupErrors.push(`Exception cleaning up keyA: ${err instanceof Error ? err.message : String(err)}`);
        }
        ThrowIfCleanupErrors(`${BUNDLE}.WA4`, cleanupErrors);
    }
}

export const GraphQLWireAuthWsPenItChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.WA1`,
        Name: 'WA1: Forged/malformed/expired JWT attacks (alg:none, tampered, JWT_EXPIRED) rejected over HTTP',
        Fn: CheckWa1ForgedJwtHttpRefusal,
    },
    {
        Id: `${BUNDLE}.WA2`,
        Name: 'WA2: Spoofed X-MJ-* headers preserve identity, revoked key rejected, API-key sessions cannot impersonate',
        Fn: CheckWa2SpoofedHeadersAndImpersonation,
    },
    {
        Id: `${BUNDLE}.WA3`,
        Name: 'WA3: WebSocket graphql-transport-ws returns 4403 for forged/revoked connectionParams.Authorization',
        Fn: CheckWa3WebSocketAuthHandshake,
    },
    {
        Id: `${BUNDLE}.WA4`,
        Name: 'WA4: Real two-user PipelineProgress isolation and cross-user publish refusal (other subs explicitly uncovered)',
        Fn: CheckWa4SubscriptionIsolationMatrix,
    },
];

for (const check of GraphQLWireAuthWsPenItChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
