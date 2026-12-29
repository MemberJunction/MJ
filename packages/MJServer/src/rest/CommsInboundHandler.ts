/**
 * @fileoverview Public unauthenticated fail-closed inbound communication ingress route:
 *   `POST /comms/inbound/:providerKey/:credentialId`
 *
 * Mounted BEFORE the unified auth middleware at `ApiRoute('/comms/inbound')`.
 *
 * Security invariants (§6.3):
 * 1. Hands the raw request to the resolved MJ Comms provider's `ParseNotification`.
 * 2. Strictly REFUSES (`401 Unauthorized`) any unauthenticated request:
 *    - Twilio: requires `parseResult.SignatureValid === true` (refuses even though
 *      `TwilioProvider.ParseNotification` returns the parsed message when signature fails).
 *    - SendGrid Inbound Parse: requires configured shared secret (`X-MJ-Webhook-Secret`,
 *      `Authorization: Bearer`, or `Authorization: Basic`) matching `ClientStateHash` or
 *      credential `inboundSharedSecret` / `webhookSecret` via constant-time comparison.
 *    - Microsoft Graph: requires every notification's `ClientState` to match an active
 *      subscription's `ClientStateHash` (or credential secret) via constant-time comparison.
 *    - Gmail Pub/Sub: requires `Authorization: Bearer` or `X-MJ-Webhook-Secret` matching
 *      an active subscription's `ClientStateHash` or credential `pubsubVerificationToken`.
 *    - All other providers: require either `SignatureValid === true` or verified shared secret.
 * 3. Publishes accepted notifications immediately to the `comms.inbound` WorkQueue topic and
 *    returns `202 Accepted` so provider retries are safe and no LLM work blocks HTTP ingress.
 *
 * @module @memberjunction/server/rest/CommsInboundHandler
 */

import crypto from 'node:crypto';
import express from 'express';
import BodyParser from 'body-parser';
import { IMetadataProvider, LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { MJCommunicationSubscriptionEntity, MJCredentialEntity } from '@memberjunction/core-entities';
import {
    CommunicationEngine,
    type CommsInboundWorkPayload,
    type InboundCommsChannel,
} from '@memberjunction/communication-engine';
import {
    BaseCommunicationProvider,
    ParseNotificationResult,
    ProviderCredentialsBase,
    WebhookNotificationInput,
} from '@memberjunction/communication-types';
import { COMMUNICATION_BASE_MESSAGE_TYPE_IDS } from '@memberjunction/ai-core-plus';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { WorkQueueEngine } from '@memberjunction/work-queue-engine';
import type { WorkJson } from '@memberjunction/work-queue-core';
import { CreateRouteRateLimiter } from './routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';

/** Work-queue topic that verified inbound notifications are published onto. */
export const COMMS_INBOUND_TOPIC = 'comms.inbound';

const PROVIDER_KEY_REGEX = /^[a-z0-9_-]{2,40}$/i;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Maximum inbound webhook body size (5 MiB — accommodates SendGrid Inbound Parse multipart emails).
const INBOUND_BODY_LIMIT = '5mb';

// Maximum length of an echoed Microsoft Graph validationToken during subscription creation handshake.
const MAX_HANDSHAKE_TOKEN_LENGTH = 2048;

/**
 * Providers whose documented webhook specification requires an unauthenticated endpoint-validation
 * handshake before notifications begin:
 * - Microsoft Graph Change Notifications (`POST notificationUrl?validationToken=...` -> 200 text/plain)
 * Twilio, SendGrid Inbound Parse, and Gmail Pub/Sub have no pre-auth validation handshake and MUST
 * always pass cryptographic signature or shared-secret authentication.
 */
const PRE_AUTH_HANDSHAKE_PROVIDER_KEYS: ReadonlySet<string> = new Set<string>([
    'msgraph',
    'microsoftgraph',
    'microsoft-graph',
]);

/** Provider-specific secret fields that may be present on decrypted `MJ: Credentials` values. */
export interface InboundCredentialSecrets extends ProviderCredentialsBase {
    authToken?: string;
    inboundSharedSecret?: string;
    webhookSecret?: string;
    clientState?: string;
    pubsubVerificationToken?: string;
    webhookVerificationKey?: string;
}

/** Subscription fields needed by inbound ingress authentication and channel matching. */
export type InboundIngressSubscription = Pick<
    MJCommunicationSubscriptionEntity,
    'ID' | 'BaseMessageTypeID' | 'ClientStateHash' | 'AddressOrMailbox' | 'Status'
> & {
    readonly ProviderSubscriptionID?: string | null;
};

/** Resolved provider + credential + active subscriptions bundle for an inbound ingress request. */
export interface ResolvedInboundIngressContext {
    readonly ProviderKey: string;
    readonly CommunicationProviderID: string;
    readonly ProviderInstance: BaseCommunicationProvider;
    readonly CredentialID: string;
    readonly Credentials: InboundCredentialSecrets | null;
    readonly Subscriptions: ReadonlyArray<InboundIngressSubscription>;
}

export interface CommsInboundHandlerOptions {
    RateLimit?: Partial<RouteRateLimitSettings>;
    /** Optional resolver override (used in unit tests). */
    ResolveIngressContext?: (
        providerKey: string,
        credentialId: string
    ) => Promise<ResolvedInboundIngressContext | null>;
    /** Optional WorkQueue enqueue override (used in unit tests). */
    EnqueueInbound?: (items: CommsInboundWorkPayload[]) => Promise<void>;
    /** Optional public URL resolver override (for Twilio HMAC URL reconstruction behind proxies). */
    ResolveRequestUrl?: (req: express.Request) => string;
}

/**
 * Computes a lowercase SHA-256 hex digest matching `MJ: Communication Subscriptions.ClientStateHash`.
 * Used exclusively for high-entropy machine-generated webhook tokens / clientState values (not user passwords).
 */
export function ComputeClientStateHash(clientStateValue: string): string {
    return crypto.createHash('sha256').update(clientStateValue).digest('hex');
}

function timingSafeHexOrUtf8Equal(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

function extractPresentedSharedSecrets(headers: Record<string, string>): string[] {
    const candidates: string[] = [];
    const customSecret = headers['x-mj-webhook-secret']?.trim();
    if (customSecret) {
        candidates.push(customSecret);
    }
    const authHeader = headers['authorization']?.trim();
    if (authHeader) {
        if (/^bearer\s+/i.test(authHeader)) {
            const token = authHeader.replace(/^bearer\s+/i, '').trim();
            if (token) {
                candidates.push(token);
            }
        } else if (/^basic\s+/i.test(authHeader)) {
            const encoded = authHeader.replace(/^basic\s+/i, '').trim();
            try {
                const decoded = Buffer.from(encoded, 'base64').toString('utf8');
                const colonIdx = decoded.indexOf(':');
                if (colonIdx >= 0) {
                    const basicToken = decoded.slice(colonIdx + 1);
                    if (basicToken) {
                        candidates.push(basicToken);
                    }
                    candidates.push(decoded);
                } else if (decoded) {
                    candidates.push(decoded);
                }
            } catch {
                // Ignore malformed Basic auth header
            }
        }
    }
    return candidates;
}

function collectExpectedSecretHashes(ctx: ResolvedInboundIngressContext): string[] {
    const hashes: string[] = [];
    for (const sub of ctx.Subscriptions) {
        const h = sub.ClientStateHash?.trim().toLowerCase();
        if (h) {
            hashes.push(h);
        }
    }
    const creds = ctx.Credentials;
    if (creds) {
        for (const raw of [
            creds.inboundSharedSecret,
            creds.webhookSecret,
            creds.clientState,
            creds.pubsubVerificationToken,
        ]) {
            if (typeof raw === 'string' && raw.trim().length > 0) {
                hashes.push(ComputeClientStateHash(raw.trim()));
            }
        }
    }
    return hashes;
}

function matchesAnyExpectedHash(presentedSecret: string, expectedHashes: readonly string[]): boolean {
    if (!presentedSecret || expectedHashes.length === 0) {
        return false;
    }
    const presentedHash = ComputeClientStateHash(presentedSecret);
    for (const expected of expectedHashes) {
        if (timingSafeHexOrUtf8Equal(presentedHash, expected)) {
            return true;
        }
    }
    return false;
}

/**
 * Pure fail-closed authentication verifier for parsed inbound notifications across all
 * supported MJ Comms providers. Returns `{ Authenticated: true }` ONLY when cryptographic
 * signature or constant-time shared-secret/clientState verification succeeds.
 */
export function VerifyInboundNotificationAuthentication(
    ctx: ResolvedInboundIngressContext,
    parseResult: ParseNotificationResult,
    headers: Record<string, string>
): { Authenticated: boolean; Reason: string } {
    const key = ctx.ProviderKey.trim().toLowerCase();
    const expectedHashes = collectExpectedSecretHashes(ctx);

    if (key === 'twilio') {
        if (parseResult.SignatureValid === true) {
            return { Authenticated: true, Reason: 'Twilio X-Twilio-Signature verified.' };
        }
        return { Authenticated: false, Reason: 'Invalid or missing X-Twilio-Signature.' };
    }

    if (key === 'msgraph' || key === 'microsoftgraph' || key === 'microsoft-graph') {
        if (expectedHashes.length === 0) {
            return {
                Authenticated: false,
                Reason: 'No Microsoft Graph ClientStateHash configured for this credential/subscription.',
            };
        }
        if (!parseResult.Notifications || parseResult.Notifications.length === 0) {
            return { Authenticated: false, Reason: 'Microsoft Graph notification batch is empty.' };
        }
        for (const n of parseResult.Notifications) {
            const clientState = typeof n.ClientState === 'string' ? n.ClientState.trim() : '';
            if (!clientState || !matchesAnyExpectedHash(clientState, expectedHashes)) {
                return {
                    Authenticated: false,
                    Reason: 'Microsoft Graph notification ClientState is missing or does not match configured ClientStateHash.',
                };
            }
        }
        return { Authenticated: true, Reason: 'Microsoft Graph ClientState verified for all notifications.' };
    }

    if (key === 'sendgrid') {
        if (parseResult.SignatureValid === true) {
            return { Authenticated: true, Reason: 'SendGrid ECDSA signature verified.' };
        }
        const presented = extractPresentedSharedSecrets(headers);
        if (expectedHashes.length === 0) {
            return {
                Authenticated: false,
                Reason: 'SendGrid Inbound Parse requires a configured shared secret or subscription ClientStateHash.',
            };
        }
        if (presented.some((secret) => matchesAnyExpectedHash(secret, expectedHashes))) {
            return { Authenticated: true, Reason: 'SendGrid Inbound Parse shared secret verified.' };
        }
        return { Authenticated: false, Reason: 'Missing or invalid SendGrid Inbound Parse shared secret.' };
    }

    if (key === 'postmark') {
        if (parseResult.SignatureValid === true) {
            return { Authenticated: true, Reason: 'Postmark webhook authentication verified.' };
        }
        const presented = extractPresentedSharedSecrets(headers);
        if (expectedHashes.length === 0) {
            return {
                Authenticated: false,
                Reason: 'Postmark Inbound Webhook requires a configured shared secret or subscription ClientStateHash.',
            };
        }
        if (presented.some((secret) => matchesAnyExpectedHash(secret, expectedHashes))) {
            return { Authenticated: true, Reason: 'Postmark Inbound Webhook shared secret verified.' };
        }
        return { Authenticated: false, Reason: 'Missing or invalid Postmark Inbound Webhook shared secret.' };
    }

    if (key === 'gmail') {
        const presented = extractPresentedSharedSecrets(headers);
        if (expectedHashes.length === 0) {
            return {
                Authenticated: false,
                Reason: 'Gmail Pub/Sub ingress requires a configured verification token or ClientStateHash.',
            };
        }
        if (presented.some((secret) => matchesAnyExpectedHash(secret, expectedHashes))) {
            return { Authenticated: true, Reason: 'Gmail Pub/Sub verification token matched.' };
        }
        return { Authenticated: false, Reason: 'Missing or invalid Gmail Pub/Sub verification token.' };
    }

    // Generic fail-closed rule for any additional MJ Comms provider plug-in.
    if (parseResult.SignatureValid === true) {
        return { Authenticated: true, Reason: 'Provider webhook signature verified.' };
    }
    const presented = extractPresentedSharedSecrets(headers);
    if (expectedHashes.length > 0 && presented.some((secret) => matchesAnyExpectedHash(secret, expectedHashes))) {
        return { Authenticated: true, Reason: 'Provider shared secret verified.' };
    }
    return { Authenticated: false, Reason: 'Inbound provider notification failed authentication.' };
}

function inferChannelFromProviderAndSubscription(
    providerKey: string,
    baseMessageTypeId: string | null | undefined
): { Channel: InboundCommsChannel; BaseMessageTypeID: string } {
    if (baseMessageTypeId) {
        if (UUIDsEqual(baseMessageTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS)) {
            return { Channel: 'SMS', BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS };
        }
        if (UUIDsEqual(baseMessageTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL)) {
            return { Channel: 'Email', BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL };
        }
        if (UUIDsEqual(baseMessageTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE)) {
            return { Channel: 'Phone', BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE };
        }
        if (UUIDsEqual(baseMessageTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.MESSAGING)) {
            return { Channel: 'Messaging', BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.MESSAGING };
        }
    }
    const key = providerKey.trim().toLowerCase();
    if (key === 'twilio') {
        return { Channel: 'SMS', BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS };
    }
    return { Channel: 'Email', BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL };
}

function normalizeProviderLookupName(providerKey: string): string[] {
    const key = providerKey.trim().toLowerCase();
    if (key === 'twilio') return ['twilio'];
    if (key === 'sendgrid') return ['sendgrid'];
    if (key === 'postmark') return ['postmark'];
    if (key === 'msgraph' || key === 'microsoftgraph' || key === 'microsoft-graph') {
        return ['microsoft graph', 'msgraph', 'ms graph'];
    }
    if (key === 'gmail') return ['gmail', 'google mail'];
    return [key];
}

async function defaultResolveIngressContext(
    providerKey: string,
    credentialId: string
): Promise<ResolvedInboundIngressContext | null> {
    const systemUser: UserInfo | undefined = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return null;
    }
    const md: IMetadataProvider = Metadata.Provider; // global-provider-ok: unauthenticated public webhook ingress runs on server default provider
    await CommunicationEngine.Instance.Config(false, systemUser, md);

    const candidateNames = normalizeProviderLookupName(providerKey);
    const providerMeta = CommunicationEngine.Instance.Providers.find((p) => {
        const lowerName = (p.Name ?? '').trim().toLowerCase();
        return candidateNames.some((c) => lowerName === c);
    });
    if (!providerMeta) {
        return null;
    }

    const rv = RunView.FromMetadataProvider(md);
    const [credRes, subRes] = await Promise.all([
        rv.RunView<MJCredentialEntity>(
            {
                EntityName: 'MJ: Credentials',
                ExtraFilter: `ID='${EscapeSQLString(credentialId)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        ),
        rv.RunView<MJCommunicationSubscriptionEntity>(
            {
                EntityName: 'MJ: Communication Subscriptions',
                ExtraFilter:
                    `CommunicationProviderID='${EscapeSQLString(providerMeta.ID)}'` +
                    ` AND CredentialID='${EscapeSQLString(credentialId)}'` +
                    ` AND Status IN ('Active', 'Pending', 'Expiring', 'Error')`,
                OrderBy: 'ID ASC',
                ResultType: 'entity_object',
            },
            systemUser
        ),
    ]);

    const credRow = credRes.Success && Array.isArray(credRes.Results) && credRes.Results.length > 0
        ? credRes.Results[0]
        : null;
    const nowMs = Date.now();
    const rawSubs = subRes.Success && Array.isArray(subRes.Results) ? subRes.Results : [];
    // Include 'Error' rows ONLY when they still hold a live unexpired subscription so transient renewal errors do not break ingress.
    const subscriptions = rawSubs.filter(
        (s) =>
            s.Status !== 'Error' ||
            (Boolean(s.ProviderSubscriptionID) && s.ExpiresAt != null && new Date(s.ExpiresAt).getTime() > nowMs)
    );

    if (!credRow && subscriptions.length === 0) {
        return null;
    }

    let decryptedCreds: InboundCredentialSecrets | null = null;
    if (credRow?.Name) {
        try {
            const resolved = await CredentialEngine.Instance.getCredential<Record<string, string>>(
                credRow.Name,
                { contextUser: systemUser, subsystem: 'CommsInbound' }
            );
            decryptedCreds = (resolved?.values as InboundCredentialSecrets | undefined) ?? null;
        } catch (err) {
            LogError(
                `[CommsInbound] Failed to decrypt credential '${credentialId}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
    }

    const providerInstance = CommunicationEngine.Instance.GetProvider(providerMeta.Name);
    return {
        ProviderKey: providerKey,
        CommunicationProviderID: providerMeta.ID,
        ProviderInstance: providerInstance,
        CredentialID: credentialId,
        Credentials: decryptedCreds,
        Subscriptions: subscriptions,
    };
}

async function defaultEnqueueInbound(items: CommsInboundWorkPayload[]): Promise<void> {
    if (items.length === 0) {
        return;
    }
    const systemUser = UserCache.Instance.GetSystemUser();
    if (WorkQueueEngine.Instance.Topics.length === 0) {
        await WorkQueueEngine.Instance.Config(false, systemUser);
    }
    const results = await WorkQueueEngine.Instance.Publish(
        COMMS_INBOUND_TOPIC,
        items.map((item) => ({ Payload: item as WorkJson }))
    );
    const rejected = results.find((r) => r.Status === 'Rejected');
    if (rejected) {
        throw new Error(
            `WorkQueue publish rejected for '${COMMS_INBOUND_TOPIC}' (${rejected.Error?.Code ?? 'Unknown'}): ${
                rejected.Error?.Message ?? ''
            }`
        );
    }
}

function defaultResolveRequestUrl(req: express.Request): string {
    const protoHeader = req.headers['x-forwarded-proto'];
    const proto = typeof protoHeader === 'string' && protoHeader.trim() ? protoHeader.split(',')[0].trim() : req.protocol;
    const hostHeader = req.headers['x-forwarded-host'] ?? req.headers['host'] ?? '';
    const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : '';
    return host ? `${proto}://${host}${req.originalUrl}` : req.originalUrl;
}

const FORBIDDEN_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeHeaders(rawHeaders: express.Request['headers']): Record<string, string> {
    const entries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(rawHeaders)) {
        const lowerKey = k.toLowerCase();
        if (FORBIDDEN_PROP_KEYS.has(lowerKey)) {
            continue;
        }
        if (typeof v === 'string') {
            entries.push([lowerKey, v]);
        } else if (Array.isArray(v) && v.length > 0) {
            entries.push([lowerKey, v.join(', ')]);
        }
    }
    return Object.fromEntries(entries);
}

function normalizeQueryParams(rawQuery: express.Request['query']): Record<string, string> {
    const entries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(rawQuery ?? {})) {
        if (FORBIDDEN_PROP_KEYS.has(k)) {
            continue;
        }
        if (typeof v === 'string') {
            entries.push([k, v]);
        } else if (Array.isArray(v) && typeof v[0] === 'string') {
            entries.push([k, v[0]]);
        }
    }
    return Object.fromEntries(entries);
}

/**
 * Creates the Express router mounted at `ApiRoute('/comms/inbound')` BEFORE unified auth.
 * Handles `POST /:providerKey/:credentialId` (and `GET` for provider endpoint-validation handshakes).
 */
export function CreateCommsInboundHandler(options: CommsInboundHandlerOptions = {}): express.Router {
    const router = express.Router();
    const resolveContext = options.ResolveIngressContext ?? defaultResolveIngressContext;
    const enqueueInbound = options.EnqueueInbound ?? defaultEnqueueInbound;
    const resolveRequestUrl = options.ResolveRequestUrl ?? defaultResolveRequestUrl;

    if (options.RateLimit) {
        router.use(CreateRouteRateLimiter('commsWebhooks', options.RateLimit));
    }

    const handleInboundRequest = async (req: express.Request, res: express.Response): Promise<void> => {
        res.set('X-Content-Type-Options', 'nosniff');

        const providerKey = String(req.params['providerKey'] ?? '').trim().toLowerCase();
        const credentialId = String(req.params['credentialId'] ?? '').trim();

        if (!PROVIDER_KEY_REGEX.test(providerKey) || !UUID_REGEX.test(credentialId)) {
            res.status(400).json({ error: 'Invalid providerKey or credentialId.' });
            return;
        }

        let ctx: ResolvedInboundIngressContext | null;
        try {
            ctx = await resolveContext(providerKey, credentialId);
        } catch (err) {
            LogError(
                `[CommsInbound] Error resolving ingress context for '${providerKey}/${credentialId}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            res.status(503).json({ error: 'Unable to resolve communication ingress configuration.' });
            return;
        }

        if (!ctx) {
            res.status(404).json({ error: 'Inbound provider or credential configuration not found.' });
            return;
        }

        const rawBody = Buffer.isBuffer(req.body)
            ? req.body.toString('utf8')
            : typeof req.body === 'string'
              ? req.body
              : '';
        const headers = normalizeHeaders(req.headers);
        const queryParams = normalizeQueryParams(req.query);

        const webhookInput: WebhookNotificationInput = {
            RawBody: rawBody,
            Headers: headers,
            QueryParams: queryParams,
            RequestUrl: resolveRequestUrl(req),
        };

        // Disable global env-var webhook secret fallback for Postmark so a per-credential
        // route cannot be authenticated by COMMUNICATION_VENDOR_WEBHOOK_SECRET__POSTMARK.
        // Other providers (e.g. Twilio) still rely on env fallback for non-secret config
        // such as TWILIO_PHONE_NUMBER that is not stored in their credential schema.
        const parseCredentials =
            providerKey === 'postmark'
                ? ctx.Credentials
                    ? { ...ctx.Credentials, disableEnvironmentFallback: true }
                    : { disableEnvironmentFallback: true }
                : (ctx.Credentials ?? undefined);

        let parseResult: ParseNotificationResult;
        try {
            parseResult = await ctx.ProviderInstance.ParseNotification(
                webhookInput,
                parseCredentials
            );
        } catch (err) {
            LogError(
                `[CommsInbound] ParseNotification threw for '${providerKey}/${credentialId}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            res.status(500).json({ error: 'Internal error parsing inbound notification.' });
            return;
        }
        if (!parseResult.Success) {
            res.status(parseResult.SuggestedResponseStatus ?? 400).json({
                error: parseResult.ErrorMessage ?? 'Malformed inbound notification.',
            });
            return;
        }

        // Provider endpoint-validation handshake: permitted pre-auth ONLY for providers whose
        // documented specification requires an unauthenticated validation token echo (Microsoft Graph),
        // with empty notification payloads, bounded token length, and forced text/plain + no-store headers.
        if (
            parseResult.Handshake &&
            PRE_AUTH_HANDSHAKE_PROVIDER_KEYS.has(providerKey) &&
            (!parseResult.Notifications || parseResult.Notifications.length === 0)
        ) {
            const responseBody = parseResult.Handshake.ResponseBody;
            if (typeof responseBody !== 'string' || responseBody.length > MAX_HANDSHAKE_TOKEN_LENGTH) {
                res.status(400).json({ error: 'Invalid or oversized handshake validation token.' });
                return;
            }
            res.status(parseResult.Handshake.ResponseStatus)
                .set('Cache-Control', 'no-store')
                .type('text/plain; charset=utf-8')
                .send(responseBody);
            return;
        }

        // Strict fail-closed authentication before touching the WorkQueue.
        const authCheck = VerifyInboundNotificationAuthentication(ctx, parseResult, headers);
        if (!authCheck.Authenticated) {
            res.status(401).json({ error: authCheck.Reason });
            return;
        }

        const receivedAtISO = new Date().toISOString();
        const messageNotifications = (parseResult.Notifications ?? []).filter(
            (n) => !n.Kind || n.Kind === 'message'
        );

        const matchSubscriptionForNotification = (
            notification: NonNullable<ParseNotificationResult['Notifications']>[number]
        ): InboundIngressSubscription | null => {
            if (ctx!.Subscriptions.length === 0) {
                return null;
            }
            if (notification.SubscriptionID) {
                const bySubId = ctx!.Subscriptions.find(
                    (s) => s.ProviderSubscriptionID === notification.SubscriptionID
                );
                if (bySubId) return bySubId;
            }
            if (notification.ClientState) {
                const hash = ComputeClientStateHash(notification.ClientState);
                const byState = ctx!.Subscriptions.find(
                    (s) => s.ClientStateHash && timingSafeHexOrUtf8Equal(s.ClientStateHash, hash)
                );
                if (byState) return byState;
            }
            const candidateAddr = (notification.Identifier ?? notification.Message?.To ?? '').trim().toLowerCase();
            if (candidateAddr) {
                const byAddr = ctx!.Subscriptions.find(
                    (s) => s.AddressOrMailbox && s.AddressOrMailbox.trim().toLowerCase() === candidateAddr
                );
                if (byAddr) return byAddr;
            }
            return ctx!.Subscriptions[0] ?? null;
        };

        const workItems: CommsInboundWorkPayload[] = messageNotifications.map((notification) => {
            const matchedSub = matchSubscriptionForNotification(notification);
            const { Channel, BaseMessageTypeID } = inferChannelFromProviderAndSubscription(
                providerKey,
                matchedSub?.BaseMessageTypeID
            );
            return {
                ProviderKey: providerKey,
                CommunicationProviderID: ctx!.CommunicationProviderID,
                CredentialID: credentialId,
                SubscriptionID: matchedSub?.ID ?? null,
                BaseMessageTypeID,
                Channel,
                ReceivedAtISO: receivedAtISO,
                Notification: notification,
            };
        });

        if (workItems.length > 0) {
            try {
                await enqueueInbound(workItems);
            } catch (err) {
                LogError(
                    `[CommsInbound] Failed to enqueue ${workItems.length} inbound notification(s) for '${providerKey}/${credentialId}': ${
                        err instanceof Error ? err.message : String(err)
                    }`
                );
                res.status(503).json({ error: 'Unable to enqueue inbound notification; retry later.' });
                return;
            }
        }

        const successStatus =
            typeof parseResult.SuggestedResponseStatus === 'number' &&
            parseResult.SuggestedResponseStatus >= 200 &&
            parseResult.SuggestedResponseStatus < 300
                ? parseResult.SuggestedResponseStatus
                : 202;
        res.status(successStatus).json({ accepted: workItems.length });
    };

    router.post(
        '/:providerKey/:credentialId',
        BodyParser.raw({ type: '*/*', limit: INBOUND_BODY_LIMIT }),
        (req, res) => {
            void handleInboundRequest(req, res).catch((err) => {
                LogError(
                    `[CommsInbound] Unhandled error in inbound POST handler: ${
                        err instanceof Error ? err.message : String(err)
                    }`
                );
                if (!res.headersSent) {
                    res.status(500).json({ error: 'Internal server error handling inbound notification.' });
                }
            });
        }
    );

    router.get('/:providerKey/:credentialId', (req, res) => {
        void handleInboundRequest(req, res).catch((err) => {
            LogError(
                `[CommsInbound] Unhandled error in inbound GET handler: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            if (!res.headersSent) {
                res.status(500).json({ error: 'Internal server error handling inbound notification.' });
            }
        });
    });

    return router;
}
