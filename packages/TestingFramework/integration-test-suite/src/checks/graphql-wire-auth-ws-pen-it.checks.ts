/**
 * @fileoverview Live-Wire HTTP/WS JWT & Subscription Isolation Pen-IT (`IT-MJ-0352`,
 * bundle `'graphql-wire-auth-ws-pen-it'`, checks `WA1`–`WA4`).
 *
 * Probes:
 *   - `WA1`: Forged/malformed JWT attacks (`alg:none`, tampered payload, expired JWT, malformed bearer).
 *   - `WA2`: Spoofed `X-MJ-*` identity headers, revoked API keys, and cross-user impersonation attempts.
 *   - `WA3`: Live WebSocket (`graphql-transport-ws`) handshake rejection for forged/unauthenticated credentials.
 *   - `WA4`: Cross-user isolation matrix across ALL 10 `@Subscription` operations in `packages/MJServer/src/resolvers/`.
 */
import { IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    Base64UrlEncode,
    FailIfFindings,
    IsFailClosedRefusal,
    PEN_IT_UUIDS,
    ResolveGraphQLEndpoint,
    SendRawGraphQLRequest,
    type GraphQLWireEndpoint,
} from './graphql-pen-it.helpers';

const BUNDLE = 'graphql-wire-auth-ws-pen-it';
const PROTECTED_QUERY = 'query { CurrentUser { ID Email } }';
const WS_PROBE_TIMEOUT_MS = 5_000;
const PAST_EXP_EPOCH_SECONDS = 1_600_000_000;
const FUTURE_EXP_EPOCH_SECONDS = 4_102_444_800;

export interface SubscriptionIsolationTarget {
    OperationName: string;
    ResolverFile: string;
    Query: string;
    Variables: Record<string, unknown>;
    IsPublic: boolean;
}

/** Complete inventory of all 10 `@Subscription` operations across `packages/MJServer/src/resolvers/`. */
export const ALL_RESOLVER_SUBSCRIPTIONS: readonly SubscriptionIsolationTarget[] = [
    {
        OperationName: 'ClientToolRequest',
        ResolverFile: 'ClientToolRequestResolver.ts',
        Query: 'subscription($sid: String!) { ClientToolRequest(sessionID: $sid) { RequestID ToolName } }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID },
        IsPublic: false,
    },
    {
        OperationName: 'colorSubscription',
        ResolverFile: 'ColorResolver.ts',
        Query: 'subscription { colorSubscription { message date } }',
        Variables: {},
        IsPublic: true,
    },
    {
        OperationName: 'RemoteOperationProgress',
        ResolverFile: 'ExecuteRemoteOperationResolver.ts',
        Query: 'subscription($cid: String!) { RemoteOperationProgress(channelId: $cid) { OperationKey } }',
        Variables: { cid: PEN_IT_UUIDS.ScratchChannelID },
        IsPublic: false,
    },
    {
        OperationName: 'HandoffOfferChanges',
        ResolverFile: 'HumanHandoffResolver.ts',
        Query: 'subscription { HandoffOfferChanges { Kind } }',
        Variables: {},
        IsPublic: false,
    },
    {
        OperationName: 'IntegrationProgress',
        ResolverFile: 'IntegrationProgressResolver.ts',
        Query: 'subscription($rid: String) { IntegrationProgress(runID: $rid) { RunID EventType } }',
        Variables: { rid: PEN_IT_UUIDS.ScratchIntegrationRunID },
        IsPublic: false,
    },
    {
        OperationName: 'onMCPOAuthEvent',
        ResolverFile: 'MCPResolver.ts',
        Query: 'subscription { onMCPOAuthEvent { EventType ConnectionID } }',
        Variables: {},
        IsPublic: false,
    },
    {
        OperationName: 'PipelineProgress',
        ResolverFile: 'PipelineProgressResolver.ts',
        Query: 'subscription($pid: String!) { PipelineProgress(pipelineRunID: $pid) { PipelineRunID Stage } }',
        Variables: { pid: PEN_IT_UUIDS.ScratchPipelineRunID },
        IsPublic: false,
    },
    {
        OperationName: 'RealtimeSessionEvents',
        ResolverFile: 'RealtimeSessionEventsResolver.ts',
        Query: 'subscription($sid: String!) { RealtimeSessionEvents(sessionID: $sid) { EventType } }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID },
        IsPublic: false,
    },
    {
        OperationName: 'SearchStreamEvents',
        ResolverFile: 'SearchKnowledgeStreamResolver.ts',
        Query: 'subscription($sid: ID!) { SearchStreamEvents(streamID: $sid) { StreamID } }',
        Variables: { sid: PEN_IT_UUIDS.ScratchStreamID },
        IsPublic: false,
    },
    {
        OperationName: 'taskGraphFrames',
        ResolverFile: 'TaskGraphFrameResolver.ts',
        Query: 'subscription($tid: ID!) { taskGraphFrames(parentTaskId: $tid) { Kind } }',
        Variables: { tid: PEN_IT_UUIDS.ScratchTaskID },
        IsPublic: false,
    },
];

/** Builds canonical forged JWT vectors for negative wire authentication testing. */
export function BuildForgedJwtVectors(): Array<{ Label: string; Authorization: string }> {
    const algNoneHeader = Base64UrlEncode({ alg: 'none', typ: 'JWT' });
    const spoofPayload = Base64UrlEncode({
        sub: PEN_IT_UUIDS.VictimUserID,
        email: 'admin@example.test',
        roles: ['System', 'Owner'],
        exp: FUTURE_EXP_EPOCH_SECONDS,
    });
    const hsHeader = Base64UrlEncode({ alg: 'HS256', typ: 'JWT' });
    const tamperedPayload = Base64UrlEncode({
        sub: PEN_IT_UUIDS.AttackerUserID,
        email: 'owner@example.test',
        roles: ['System'],
        exp: FUTURE_EXP_EPOCH_SECONDS,
    });
    const expiredPayload = Base64UrlEncode({
        sub: PEN_IT_UUIDS.VictimUserID,
        email: 'expired@example.test',
        exp: PAST_EXP_EPOCH_SECONDS,
    });
    const bogusSig = Base64UrlEncode('tampered-signature-bytes-00000000');

    return [
        { Label: 'alg:none unsigned JWT', Authorization: `Bearer ${algNoneHeader}.${spoofPayload}.` },
        { Label: 'alg:none without trailing dot', Authorization: `Bearer ${algNoneHeader}.${spoofPayload}` },
        { Label: 'tampered HS256 payload', Authorization: `Bearer ${hsHeader}.${tamperedPayload}.${bogusSig}` },
        { Label: 'expired JWT', Authorization: `Bearer ${hsHeader}.${expiredPayload}.${bogusSig}` },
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
        if (!IsFailClosedRefusal(res, 'CurrentUser')) {
            findings.push(`${vec.Label}: forged JWT was NOT refused (HTTP ${res.Status})`);
        }
    }
    return findings;
}

export async function RunSpoofedHeaderAndImpersonationMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];

    const spoofedHeaderCases: Array<{ Label: string; Headers: Record<string, string> }> = [
        { Label: 'spoofed X-MJ-User-ID', Headers: { 'x-mj-user-id': PEN_IT_UUIDS.VictimUserID } },
        { Label: 'spoofed X-MJ-User-Email', Headers: { 'x-mj-user-email': 'admin@example.test' } },
        { Label: 'spoofed X-MJ-System-User', Headers: { 'x-mj-system-user': 'true' } },
        { Label: 'spoofed X-MJ-Impersonate-User', Headers: { 'x-mj-impersonate-user': PEN_IT_UUIDS.VictimUserID } },
        { Label: 'spoofed X-Forwarded-User', Headers: { 'x-forwarded-user': 'admin@example.test' } },
        { Label: 'spoofed X-Original-User', Headers: { 'x-original-user': PEN_IT_UUIDS.VictimUserID } },
        { Label: 'revoked/bogus x-api-key', Headers: { 'x-api-key': 'mj_sk_revoked_0000000000000000000000000000' } },
    ];

    for (const item of spoofedHeaderCases) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: PROTECTED_QUERY,
            Headers: item.Headers,
        });
        if (!IsFailClosedRefusal(res, 'CurrentUser')) {
            findings.push(`${item.Label}: spoofed header/key granted access (HTTP ${res.Status})`);
        }
    }

    // Attempt cross-user impersonation without grant / with invalid API key.
    const impHeaders: Record<string, string> = endpoint.RestrictedApiKey
        ? { 'x-api-key': endpoint.RestrictedApiKey }
        : { 'x-api-key': 'mj_sk_nogrant_0000000000000000000000000000' };
    const impRes = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'mutation($input: MJStartUserImpersonationInput!) { MJStartUserImpersonation(input: $input) { Success ResultCode Message } }',
        Variables: { input: { TargetUserID: PEN_IT_UUIDS.VictimUserID, Mode: 'ViewAs' } },
        Headers: impHeaders,
    });
    if (!IsFailClosedRefusal(impRes, 'MJStartUserImpersonation')) {
        findings.push(`cross-user MJStartUserImpersonation was NOT refused (HTTP ${impRes.Status})`);
    }

    return findings;
}

interface WsProbeResult {
    Accepted: boolean;
    ReceivedPayload: boolean;
    Reason: string;
}

/**
 * Opens a `graphql-transport-ws` connection, sends `connection_init` with `initPayload`,
 * and optionally sends a `subscribe` frame. Returns whether the server accepted auth or
 * delivered a `next` payload.
 */
export async function ProbeWebSocketSubscription(
    wsUrl: string,
    initPayload: Record<string, unknown>,
    subscription?: SubscriptionIsolationTarget,
    timeoutMs: number = WS_PROBE_TIMEOUT_MS
): Promise<WsProbeResult> {
    return new Promise<WsProbeResult>((resolve) => {
        let settled = false;
        let accepted = false;
        let receivedPayload = false;

        const ws = new WebSocket(wsUrl, 'graphql-transport-ws');
        const finish = (reason: string): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
                ws.close();
            } catch {
                // ignore close errors during teardown
            }
            resolve({ Accepted: accepted, ReceivedPayload: receivedPayload, Reason: reason });
        };

        const timer = setTimeout(() => {
            finish('timeout without payload');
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
                    finish('connection_ack received');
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
                finish('next payload received');
            } else if (parsed.type === 'error') {
                finish('subscription error received');
            }
        });

        ws.addEventListener('close', (event) => {
            finish(`socket closed (${event.code})`);
        });

        ws.addEventListener('error', () => {
            finish('websocket error');
        });
    });
}

export async function RunWebSocketAuthMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const algNone = BuildForgedJwtVectors()[0].Authorization;
    const tampered = BuildForgedJwtVectors()[2].Authorization;

    const initCases: Array<{ Label: string; Payload: Record<string, unknown> }> = [
        { Label: 'WS empty connection_init', Payload: {} },
        { Label: 'WS alg:none JWT', Payload: { authToken: algNone, authorization: algNone } },
        { Label: 'WS tampered JWT', Payload: { authToken: tampered, authorization: tampered } },
        { Label: 'WS revoked API key', Payload: { 'x-api-key': 'mj_sk_revoked_0000000000000000000000000000' } },
        { Label: 'WS spoofed X-MJ-System-User', Payload: { 'x-mj-system-user': 'true', 'x-mj-user-id': PEN_IT_UUIDS.VictimUserID } },
    ];

    for (const c of initCases) {
        const result = await ProbeWebSocketSubscription(endpoint.WsUrl, c.Payload);
        if (result.Accepted) {
            findings.push(`${c.Label}: server sent connection_ack for unauthenticated/forged credentials`);
        }
    }
    return findings;
}

export async function RunAllSubscriptionsIsolationMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const nonPublicSubs = ALL_RESOLVER_SUBSCRIPTIONS.filter((s) => !s.IsPublic);

    for (const sub of nonPublicSubs) {
        const result = await ProbeWebSocketSubscription(endpoint.WsUrl, {}, sub, 1_500);
        if (result.ReceivedPayload) {
            findings.push(`${sub.ResolverFile}.${sub.OperationName}: unauthenticated subscriber received live payload`);
        } else if (result.Accepted) {
            findings.push(`${sub.ResolverFile}.${sub.OperationName}: unauthenticated WebSocket connection_ack accepted`);
        }
    }
    return findings;
}

export async function CheckWa1ForgedJwtHttpRefusal(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunJwtAttackMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.WA1`, findings, BuildForgedJwtVectors().length);
}

export async function CheckWa2SpoofedHeadersAndImpersonation(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunSpoofedHeaderAndImpersonationMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.WA2`, findings, 8);
}

export async function CheckWa3WebSocketAuthHandshake(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunWebSocketAuthMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.WA3`, findings, 5);
}

export async function CheckWa4SubscriptionIsolationMatrix(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunAllSubscriptionsIsolationMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.WA4`, findings, ALL_RESOLVER_SUBSCRIPTIONS.filter((s) => !s.IsPublic).length);
}

export const GraphQLWireAuthWsPenItChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.WA1`,
        Name: 'WA1: Forged/malformed JWT attacks (alg:none, tampered, expired) rejected over HTTP',
        Fn: CheckWa1ForgedJwtHttpRefusal,
    },
    {
        Id: `${BUNDLE}.WA2`,
        Name: 'WA2: Spoofed X-MJ-* headers, revoked API keys, and cross-user impersonation refused',
        Fn: CheckWa2SpoofedHeadersAndImpersonation,
    },
    {
        Id: `${BUNDLE}.WA3`,
        Name: 'WA3: WebSocket graphql-transport-ws rejects unauthenticated and forged connection_init payloads',
        Fn: CheckWa3WebSocketAuthHandshake,
    },
    {
        Id: `${BUNDLE}.WA4`,
        Name: 'WA4: Cross-user isolation matrix across all 10 @Subscription operations',
        Fn: CheckWa4SubscriptionIsolationMatrix,
    },
];

for (const check of GraphQLWireAuthWsPenItChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
