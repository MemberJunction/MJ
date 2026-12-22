/**
 * @fileoverview Import-safe Express router core for pluggable communication webhooks
 * (`POST /:provider` and `POST /:provider/:credentialId`).
 *
 * Mount `/comms` (or `/comms/webhooks`) BEFORE any global JSON/urlencoded body parser so the
 * router's raw body parser captures exact wire bytes for cryptographic signature verification.
 * When an upstream body parser must run first, preserve the raw buffer on `req.rawBody` via the
 * parser's `verify` hook — {@link extractRawBodyBuffer} falls back to `req.rawBody` when present.
 *
 * Kept free of `config.ts` / `apiRoot.ts` imports so `CommsWebhookHandler` and unit tests
 * can instantiate the router without triggering eager `mj.config.cjs` database validation.
 * For top-level mounting on an Express app via `ApiRoute()`, use `CommsWebhookRouter` /
 * `MountCommsWebhookRouter` in `./CommsWebhookRouter.js`.
 */
import express, { type Router } from 'express';
import BodyParser from 'body-parser';
import { LogError } from '@memberjunction/core';
import type { MJCommunicationProviderEntity, MJCredentialEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import {
    BaseCommunicationProvider,
    type CommunicationJsonArray,
    type CommunicationJsonObject,
    type CommunicationJsonValue,
    type NormalizedActivityEvent,
    type ParseNotificationResult,
    type ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { CheckSendGridWebhookTimestamp, VerifySendGridWebhookSignature } from '@memberjunction/communication-sendgrid';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { CreateRouteRateLimiter } from '../rest/routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';
import {
    PublishCommsActivityPayload,
    ResolveSendGridWebhookVerificationKey,
    type CommsActivityWorkPayload,
} from './CommsWebhookDefaults.js';

/** Default mount subpath for the communication webhook router, composed through `ApiRoute`. */
export const COMMS_WEBHOOKS_MOUNT_PATH = '/comms/webhooks';

/** Maximum per-item WorkQueue payload size (bytes) before SendGrid batches are split into chunks. */
const MAX_QUEUE_PAYLOAD_BYTES = 180_000; // stays safely under WorkQueue's 256 KB item payload ceiling

/** Maximum inbound webhook HTTP body size accepted by the raw body parser. */
const WEBHOOK_BODY_LIMIT = '10mb';

/** Maximum echoed handshake challenge/token response length (bytes) on public webhook routes. */
const MAX_HANDSHAKE_RESPONSE_BYTES = 4096; // caps echoed endpoint-validation response body to prevent reflection abuse

const PROVIDER_SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{1,39}$/i;
const FORBIDDEN_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Context handed to a pluggable {@link CommsWebhookProviderAdapter}. */
export interface CommsWebhookRequestContext {
    /** Normalized lower-case provider slug from `:provider`. */
    ProviderKey: string;
    /** Optional `MJ: Credentials` ID from `:credentialId`. */
    CredentialID?: string;
    /** Raw unparsed HTTP request body bytes (used for cryptographic signature verification). */
    RawBody: Buffer;
    /** Lower-cased single-string HTTP request headers. */
    Headers: Record<string, string>;
    /** Single-string HTTP query parameters. */
    QueryParams: Record<string, string>;
    /** Full public request URL (reconstructed from forwarded proxy headers or custom `ResolveRequestUrl`). */
    RequestUrl: string;
    /** Express request object for provider-specific inspection. */
    Request: express.Request;
    /** Clock accessor returning current Unix epoch seconds. */
    NowSeconds: () => number;
    /** Publishes an activity payload onto `comms.activity`. */
    PublishActivity: (payload: CommsActivityWorkPayload) => Promise<void>;
    /** Optional SendGrid/provider webhook verification key lookup hook. */
    ResolveWebhookKey: (credentialId?: string) => Promise<string | undefined>;
}

/** HTTP response returned by a {@link CommsWebhookProviderAdapter}. */
export interface CommsWebhookDispatchResponse {
    Status: number;
    Body: CommunicationJsonObject | string;
    ContentType?: string;
}

/** Pluggable provider adapter for `POST /comms/webhooks/:provider`. */
export interface CommsWebhookProviderAdapter {
    /** URL slug for `:provider` (matched case-insensitively, e.g. `'sendgrid'`, `'postmark'`, `'twilio'`). */
    ProviderKey: string;
    /** Verifies authenticity, parses the webhook, and publishes activity events. */
    HandleWebhook(ctx: CommsWebhookRequestContext): Promise<CommsWebhookDispatchResponse>;
}

/** Resolved dynamic provider + optional credentials for providers discovered via `CommunicationEngine`. */
export interface DynamicWebhookProviderResolution {
    CommunicationProviderID?: string;
    ProviderInstance: BaseCommunicationProvider;
    Credentials?: ProviderCredentialsBase;
    /** Optional rejection returned when credential ownership or existence checks fail prior to parsing. */
    Rejected?: { Status: 401 | 404; Error: string };
}

/** Configuration options for {@link CommsWebhookRouterCore} and {@link CreateCommsWebhookRouter}. */
export interface CommsWebhookRouterOptions {
    /** Override for resolving a SendGrid verification key by optional credential ID (defaults to {@link ResolveSendGridWebhookVerificationKey}). */
    ResolveWebhookKey?: (credentialId?: string) => Promise<string | undefined>;
    /** Override for publishing onto the `comms.activity` WorkQueue topic (defaults to {@link PublishCommsActivityPayload}). */
    PublishActivity?: (payload: CommsActivityWorkPayload) => Promise<void>;
    /** Clock override (Unix seconds) for deterministic replay-window testing. */
    NowSeconds?: () => number;
    /** Per-IP rate limit settings for webhook routes. */
    RateLimit?: Partial<RouteRateLimitSettings>;
    /** Additional pluggable provider adapters registered up front. */
    Providers?: CommsWebhookProviderAdapter[];
    /** Optional dynamic provider resolver override (defaults to `CommunicationEngine.Instance` + `CredentialEngine`). */
    ResolveDynamicProvider?: (
        providerKey: string,
        credentialId?: string,
    ) => Promise<DynamicWebhookProviderResolution | null>;
    /** Optional public URL resolver override (for URL-signed webhooks like Twilio behind reverse proxies). */
    ResolveRequestUrl?: (req: express.Request) => string;
}

/**
 * Import-safe base implementation of the pluggable communication webhook router.
 * Subclassed by `CommsWebhookRouter` to attach `ApiRoute()`-based Express mounting.
 */
export class CommsWebhookRouterCore {
    private readonly adapters = new Map<string, CommsWebhookProviderAdapter>();
    protected readonly Options: CommsWebhookRouterOptions;
    private readonly router: Router;

    constructor(options: CommsWebhookRouterOptions = {}) {
        this.Options = options;
        this.RegisterProvider(createSendGridWebhookAdapter());
        for (const adapter of options.Providers ?? []) {
            this.RegisterProvider(adapter);
        }
        this.router = this.buildRouter();
    }

    /** Registers or replaces a provider adapter keyed by its normalized {@link CommsWebhookProviderAdapter.ProviderKey}. */
    public RegisterProvider(adapter: CommsWebhookProviderAdapter): void {
        const key = normalizeProviderSlug(adapter.ProviderKey);
        if (!key) {
            throw new Error(`Invalid webhook provider key '${adapter.ProviderKey}'`);
        }
        this.adapters.set(key, adapter);
    }

    /** Returns the registered provider adapter for `providerKey`, if any. */
    public GetProviderAdapter(providerKey: string): CommsWebhookProviderAdapter | undefined {
        const key = normalizeProviderSlug(providerKey);
        return key ? this.adapters.get(key) : undefined;
    }

    /** Returns the underlying Express router serving `/:provider` and `/:provider/:credentialId`. */
    public get Router(): Router {
        return this.router;
    }

    private buildRouter(): Router {
        const router = express.Router();
        const limiter = CreateRouteRateLimiter('commsWebhooks', this.Options.RateLimit);
        const rawBodyParser = BodyParser.raw({ type: '*/*', limit: WEBHOOK_BODY_LIMIT });

        router.use((_req, res, next) => {
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            next();
        });

        router.post('/:provider/:credentialId', limiter, rawBodyParser, async (req, res) => {
            await this.handleRequest(req, res);
        });
        router.post('/:provider', limiter, rawBodyParser, async (req, res) => {
            await this.handleRequest(req, res);
        });
        return router;
    }

    private async handleRequest(req: express.Request, res: express.Response): Promise<void> {
        const rawProvider = extractParam(req.params.provider);
        const normalizedKey = normalizeProviderSlug(rawProvider);
        if (!normalizedKey) {
            res.status(400).json({ error: 'Invalid webhook provider key' });
            return;
        }

        const credentialId = extractParam(req.params.credentialId);
        const rawBody = extractRawBodyBuffer(req);
        if (!rawBody || rawBody.length === 0) {
            res.status(400).json({ error: 'Empty webhook body' });
            return;
        }

        const resolveRequestUrl = this.Options.ResolveRequestUrl ?? defaultResolveRequestUrl;
        const ctx: CommsWebhookRequestContext = {
            ProviderKey: normalizedKey,
            CredentialID: credentialId || undefined,
            RawBody: rawBody,
            Headers: normalizeHeaders(req.headers),
            QueryParams: normalizeQueryParams(req.query),
            RequestUrl: resolveRequestUrl(req),
            Request: req,
            NowSeconds: this.Options.NowSeconds ?? (() => Math.floor(Date.now() / 1000)),
            PublishActivity: this.Options.PublishActivity ?? PublishCommsActivityPayload,
            ResolveWebhookKey: this.Options.ResolveWebhookKey ?? ResolveSendGridWebhookVerificationKey,
        };

        try {
            const adapter = this.adapters.get(normalizedKey);
            if (adapter) {
                const response = await adapter.HandleWebhook(ctx);
                sendDispatchResponse(res, response);
                return;
            }

            const dynamicResult = await this.handleDynamicProvider(ctx);
            sendDispatchResponse(res, dynamicResult);
        } catch (ex) {
            LogError(`[CommsWebhookRouter] Unhandled error processing '${normalizedKey}' webhook: ${ex instanceof Error ? ex.message : String(ex)}`);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Internal webhook processing error' });
            }
        }
    }

    private async handleDynamicProvider(ctx: CommsWebhookRequestContext): Promise<CommsWebhookDispatchResponse> {
        const resolver = this.Options.ResolveDynamicProvider ?? defaultResolveDynamicProvider;
        let resolved: DynamicWebhookProviderResolution | null;
        try {
            resolved = await resolver(ctx.ProviderKey, ctx.CredentialID);
        } catch (ex) {
            LogError(`[CommsWebhookRouter] Failed resolving provider '${ctx.ProviderKey}': ${ex instanceof Error ? ex.message : String(ex)}`);
            return { Status: 503, Body: { error: 'Failed to resolve webhook provider' } };
        }

        if (resolved?.Rejected) {
            return { Status: resolved.Rejected.Status, Body: { error: resolved.Rejected.Error } };
        }

        if (!resolved || !resolved.ProviderInstance?.ParseNotification) {
            return { Status: 404, Body: { error: `Unknown webhook provider '${ctx.ProviderKey}'` } };
        }

        let parsed: ParseNotificationResult;
        try {
            parsed = await resolved.ProviderInstance.ParseNotification(
                {
                    RawBody: ctx.RawBody.toString('utf8'),
                    Headers: ctx.Headers,
                    QueryParams: ctx.QueryParams,
                    RequestUrl: ctx.RequestUrl,
                    Method: ctx.Request.method,
                },
                resolved.Credentials,
            );
        } catch (ex) {
            LogError(`[CommsWebhookRouter] Provider '${ctx.ProviderKey}' ParseNotification threw: ${ex instanceof Error ? ex.message : String(ex)}`);
            return { Status: 401, Body: { error: 'Webhook signature verification failed' } };
        }

        if (!parsed.Success) {
            return {
                Status: 401,
                Body: { error: parsed.ErrorMessage ?? 'Webhook signature verification failed' },
            };
        }

        if (parsed.Handshake) {
            return buildDynamicHandshakeResponse(resolved, parsed);
        }

        // Fail-closed: dynamic webhook providers MUST cryptographically verify the request.
        if (parsed.SignatureValid !== true) {
            return {
                Status: 401,
                Body: { error: parsed.ErrorMessage ?? 'Webhook signature verification failed' },
            };
        }

        const events: NormalizedActivityEvent[] = (parsed.Notifications ?? []).flatMap(
            (n) => n.ActivityEvents ?? [],
        );
        if (resolved.CommunicationProviderID) {
            for (const ev of events) {
                if (!ev.CommunicationProviderID) {
                    ev.CommunicationProviderID = resolved.CommunicationProviderID;
                }
            }
        }

        try {
            // Omit ctx.Headers: events are already verified and normalized at ingress, so
            // Authorization / shared-secret headers must not be persisted into WorkQueue payloads.
            await ctx.PublishActivity({
                Source: 'provider-webhook',
                ProviderKey: ctx.ProviderKey,
                OccurredAt: new Date(ctx.NowSeconds() * 1000).toISOString(),
                ...(ctx.CredentialID ? { CredentialID: ctx.CredentialID } : {}),
                RawBody: JSON.stringify(events),
                SignatureVerifiedAtIngress: true,
            });
            const successStatus =
                typeof parsed.SuggestedResponseStatus === 'number' &&
                parsed.SuggestedResponseStatus >= 200 &&
                parsed.SuggestedResponseStatus < 300
                    ? parsed.SuggestedResponseStatus
                    : 202;
            return { Status: successStatus, Body: { accepted: true } };
        } catch (ex) {
            LogError(`[CommsWebhookRouter] Failed enqueuing webhook batch for '${ctx.ProviderKey}': ${ex instanceof Error ? ex.message : String(ex)}`);
            return { Status: 503, Body: { error: 'Failed to enqueue webhook batch' } };
        }
    }
}

/** Import-safe factory returning the Express router for `/:provider` and `/:provider/:credentialId`. */
export function CreateCommsWebhookRouter(options: CommsWebhookRouterOptions = {}): Router {
    return new CommsWebhookRouterCore(options).Router;
}

// ---------------------------------------------------------------------------
// Built-in SendGrid Event Webhook adapter
// ---------------------------------------------------------------------------

function createSendGridWebhookAdapter(): CommsWebhookProviderAdapter {
    return {
        ProviderKey: 'sendgrid',
        HandleWebhook: async (ctx) => handleSendGridEventWebhook(ctx),
    };
}

async function handleSendGridEventWebhook(ctx: CommsWebhookRequestContext): Promise<CommsWebhookDispatchResponse> {
    const signature = ctx.Headers['x-twilio-email-event-webhook-signature'];
    const timestamp = ctx.Headers['x-twilio-email-event-webhook-timestamp'];
    if (!signature || !timestamp) {
        return { Status: 401, Body: { error: 'Missing SendGrid signature or timestamp header' } };
    }
    const timestampCheck = CheckSendGridWebhookTimestamp(timestamp, ctx.NowSeconds());
    if (!timestampCheck.Valid) {
        return { Status: 401, Body: { error: timestampCheck.Reason ?? 'Invalid webhook timestamp' } };
    }

    let verificationKey: string | undefined;
    try {
        verificationKey = await ctx.ResolveWebhookKey(ctx.CredentialID);
    } catch (ex) {
        LogError(`[CommsWebhook] Failed to load SendGrid webhook verification key: ${ex instanceof Error ? ex.message : String(ex)}`);
        return { Status: 503, Body: { error: 'Failed to load webhook verification key' } };
    }
    if (!verificationKey) {
        return { Status: 401, Body: { error: 'Webhook verification key not configured' } };
    }

    const verification = VerifySendGridWebhookSignature(
        verificationKey,
        ctx.RawBody,
        signature,
        timestamp,
        ctx.NowSeconds(),
    );
    if (!verification.Valid) {
        return { Status: 401, Body: { error: verification.Reason ?? 'Invalid webhook signature' } };
    }

    const rawBodyText = ctx.RawBody.toString('utf8');
    let parsedArray: CommunicationJsonValue;
    try {
        parsedArray = JSON.parse(rawBodyText) as CommunicationJsonValue;
    } catch {
        parsedArray = null;
    }
    if (!Array.isArray(parsedArray)) {
        return { Status: 400, Body: { error: 'Expected JSON array payload' } };
    }

    try {
        const occurredAt = new Date(ctx.NowSeconds() * 1000).toISOString();
        if (Buffer.byteLength(rawBodyText, 'utf8') <= MAX_QUEUE_PAYLOAD_BYTES) {
            await ctx.PublishActivity({
                Source: 'sendgrid-webhook',
                ProviderKey: 'sendgrid',
                OccurredAt: occurredAt,
                ...(ctx.CredentialID ? { CredentialID: ctx.CredentialID } : {}),
                RawBody: rawBodyText,
                Headers: ctx.Headers,
            });
        } else {
            for (const chunkJson of chunkWebhookArrayByBytes(parsedArray, MAX_QUEUE_PAYLOAD_BYTES)) {
                await ctx.PublishActivity({
                    Source: 'sendgrid-webhook',
                    ProviderKey: 'sendgrid',
                    OccurredAt: occurredAt,
                    ...(ctx.CredentialID ? { CredentialID: ctx.CredentialID } : {}),
                    RawBody: chunkJson,
                    SignatureVerifiedAtIngress: true,
                    Headers: ctx.Headers,
                });
            }
        }
        return { Status: 202, Body: { accepted: true } };
    } catch (ex) {
        LogError(`[CommsWebhook] Failed to enqueue SendGrid webhook batch: ${ex instanceof Error ? ex.message : String(ex)}`);
        return { Status: 503, Body: { error: 'Failed to enqueue webhook batch' } };
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function defaultResolveDynamicProvider(
    providerKey: string,
    credentialId?: string,
): Promise<DynamicWebhookProviderResolution | null> {
    if (!CommunicationEngine.Instance.Loaded) {
        const systemUser = getSystemUser();
        if (!systemUser) {
            throw new Error('System user unavailable to initialize CommunicationEngine for dynamic webhook');
        }
        await CommunicationEngine.Instance.Config(false, systemUser);
    }
    const matchedEntity = CommunicationEngine.Instance.Providers.find((p) => {
        const slug = normalizeProviderToken(p.Name);
        return slug === normalizeProviderToken(providerKey) || p.Name.toLowerCase() === providerKey;
    });
    if (!matchedEntity) {
        return null;
    }

    const providerInstance = CommunicationEngine.Instance.GetProvider(matchedEntity.Name);
    let credentials: ProviderCredentialsBase | undefined;
    if (credentialId) {
        const systemUser = getSystemUser();
        if (!systemUser) {
            return {
                CommunicationProviderID: matchedEntity.ID,
                ProviderInstance: providerInstance,
                Rejected: { Status: 401, Error: 'Unable to authorize webhook credential' },
            };
        }
        await CredentialEngine.Instance.Config(false, systemUser);
        const cred = CredentialEngine.Instance.GetCredentialById(credentialId);
        if (!cred) {
            return {
                CommunicationProviderID: matchedEntity.ID,
                ProviderInstance: providerInstance,
                Rejected: { Status: 404, Error: 'Unknown webhook credential' },
            };
        }
        if (cred.IsActive === false) {
            return {
                CommunicationProviderID: matchedEntity.ID,
                ProviderInstance: providerInstance,
                Rejected: { Status: 401, Error: 'Webhook credential is inactive' },
            };
        }
        if (!credentialMatchesCommunicationProvider(cred, matchedEntity)) {
            return {
                CommunicationProviderID: matchedEntity.ID,
                ProviderInstance: providerInstance,
                Rejected: { Status: 401, Error: `Credential does not belong to webhook provider '${matchedEntity.Name}'` },
            };
        }
        const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>('', {
            credentialId: cred.ID,
            contextUser: systemUser,
            subsystem: 'CommsWebhook',
        });
        credentials = { ...resolved.values, disableEnvironmentFallback: true };
    }
    return {
        CommunicationProviderID: matchedEntity.ID,
        ProviderInstance: providerInstance,
        Credentials: credentials,
    };
}

function normalizeProviderToken(raw: string): string {
    return raw.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function credentialMatchesCommunicationProvider(
    cred: MJCredentialEntity,
    providerEntity: Pick<MJCommunicationProviderEntity, 'ID' | 'Name' | 'DefaultCredentialID'>,
): boolean {
    if (providerEntity.DefaultCredentialID && UUIDsEqual(providerEntity.DefaultCredentialID, cred.ID)) {
        return true;
    }
    const providerToken = normalizeProviderToken(providerEntity.Name);
    if (providerToken.length < 2) {
        return false;
    }
    const credTypeName =
        cred.CredentialType ??
        CredentialEngine.Instance.CredentialTypes?.find((t) => UUIDsEqual(t.ID, cred.CredentialTypeID))?.Name ??
        '';
    const typeToken = normalizeProviderToken(credTypeName);
    return typeToken.length >= 2 && typeToken.includes(providerToken);
}

function getSystemUser() {
    try {
        return UserCache.Instance.GetSystemUser() ?? null;
    } catch {
        return null;
    }
}

function defaultResolveRequestUrl(req: express.Request): string {
    const protoHeader = req.headers['x-forwarded-proto'];
    const proto = typeof protoHeader === 'string' && protoHeader.trim() ? protoHeader.split(',')[0].trim() : req.protocol;
    const hostHeader = req.headers['x-forwarded-host'] ?? req.headers['host'] ?? '';
    const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : '';
    return host ? `${proto}://${host}${req.originalUrl}` : req.originalUrl;
}

function normalizeProviderSlug(raw: string): string | null {
    const trimmed = raw.trim().toLowerCase();
    return PROVIDER_SLUG_REGEX.test(trimmed) ? trimmed : null;
}

function extractParam(value: string | string[] | undefined): string {
    if (Array.isArray(value)) return value[0] ?? '';
    return value ?? '';
}

interface RawBodyAugmentedRequest extends express.Request {
    rawBody?: Buffer;
}

function extractRawBodyBuffer(req: RawBodyAugmentedRequest): Buffer | null {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (Buffer.isBuffer(req.rawBody)) return req.rawBody;
    if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
    return null;
}

function buildDynamicHandshakeResponse(
    resolved: DynamicWebhookProviderResolution,
    parsed: ParseNotificationResult,
): CommsWebhookDispatchResponse {
    const handshake = parsed.Handshake!;
    if (parsed.SignatureValid === false) {
        return {
            Status: 401,
            Body: { error: parsed.ErrorMessage ?? 'Webhook signature verification failed' },
        };
    }

    const signatureVerified = parsed.SignatureValid === true;
    if (!signatureVerified) {
        const requiresValidation = resolved.ProviderInstance.GetSubscriptionCapabilities?.()?.RequiresEndpointValidation === true;
        const hasNotifications = Array.isArray(parsed.Notifications) && parsed.Notifications.length > 0;
        if (!requiresValidation || hasNotifications) {
            return {
                Status: 401,
                Body: { error: parsed.ErrorMessage ?? 'Webhook signature verification failed' },
            };
        }
    }

    const responseBody = handshake.ResponseBody;
    if (typeof responseBody !== 'string' || Buffer.byteLength(responseBody, 'utf8') > MAX_HANDSHAKE_RESPONSE_BYTES) {
        return {
            Status: 400,
            Body: { error: 'Invalid or oversized handshake validation response' },
        };
    }

    return {
        Status: handshake.ResponseStatus,
        Body: responseBody,
        ContentType: sanitizeHandshakeContentType(handshake.ResponseContentType, signatureVerified),
    };
}

function sanitizeHandshakeContentType(rawContentType: string | undefined, signatureVerified: boolean): string {
    if (!signatureVerified || !rawContentType) {
        return 'text/plain; charset=utf-8';
    }
    const mediaType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (mediaType === 'text/plain' || mediaType === 'application/json') {
        return rawContentType;
    }
    return 'text/plain; charset=utf-8';
}

function normalizeHeaders(headers: express.Request['headers']): Record<string, string> {
    const entries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(headers)) {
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

function normalizeQueryParams(query: express.Request['query']): Record<string, string> {
    const entries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(query ?? {})) {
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

function chunkWebhookArrayByBytes(events: CommunicationJsonArray, maxBytes: number): string[] {
    const chunks: string[] = [];
    let current: CommunicationJsonValue[] = [];
    let currentBytes = 2; // '[]'

    for (const ev of events) {
        const serialized = JSON.stringify(ev);
        const itemBytes = Buffer.byteLength(serialized, 'utf8') + (current.length > 0 ? 1 : 0);
        if (current.length > 0 && currentBytes + itemBytes > maxBytes) {
            chunks.push(JSON.stringify(current));
            current = [ev];
            currentBytes = 2 + Buffer.byteLength(serialized, 'utf8');
        } else {
            current.push(ev);
            currentBytes += itemBytes;
        }
    }
    if (current.length > 0) {
        chunks.push(JSON.stringify(current));
    }
    return chunks;
}

function sendDispatchResponse(res: express.Response, response: CommsWebhookDispatchResponse): void {
    if (response.ContentType) {
        res.status(response.Status).type(response.ContentType).send(response.Body);
        return;
    }
    if (typeof response.Body === 'string') {
        res.status(response.Status).type('text/plain; charset=utf-8').send(response.Body);
        return;
    }
    res.status(response.Status).json(response.Body);
}
