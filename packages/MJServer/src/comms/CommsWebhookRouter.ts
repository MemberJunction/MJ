/**
 * @fileoverview Pluggable Express router for `/comms/webhooks/:provider` (and `/:provider/:credentialId`).
 *
 * Mounted strictly under {@link ApiRoute} (`/comms/webhooks` standalone or via
 * `CreateCommsWebhookHandler` mounted at `ApiRoute('/comms')`). Dispatches `sendgrid` through the
 * ECDSA signature + replay verifier and resolves all other registered provider slugs dynamically
 * through `CommunicationEngine.Instance` / custom handler registries.
 *
 * @module @memberjunction/server/comms/CommsWebhookRouter
 */
import BodyParser from 'body-parser';
import express from 'express';
import { LogError } from '@memberjunction/core';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import type { ProviderCredentialsBase, WebhookNotificationInput } from '@memberjunction/communication-types';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    ExtractWebhookRawBodyBuffer,
    HandleSendGridWebhookRequest,
    NormalizeWebhookHeaders,
    PublishDefaultCommsActivity,
    ResolveSendGridWebhookVerificationKey,
    type CommsActivityWorkPayload,
} from '../rest/CommsWebhookHandler.js';
import { CreateRouteRateLimiter } from '../rest/routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';

/** Context passed into custom or dynamic {@link CommsWebhookProviderHandler} implementations. */
export interface CommsWebhookRequestContext {
    /** Canonical lowercased `:provider` slug extracted from the route path. */
    ProviderSlug: string;
    /** Optional `:credentialId` route parameter when supplied by the webhook URL. */
    CredentialID?: string;
    /** Raw request bytes verified before parsing. */
    RawBodyBuffer: Buffer;
    /** UTF-8 string decoding of `RawBodyBuffer`. */
    RawBodyText: string;
    /** Flattened request headers map. */
    Headers: Record<string, string>;
    /** Normalized query parameters map. */
    QueryParams: Record<string, string>;
    /** Publishes an accepted webhook payload onto the `comms.activity` durable queue. */
    PublishActivity: (payload: CommsActivityWorkPayload) => Promise<void>;
    /** Clock helper returning current Unix epoch seconds. */
    NowSeconds: () => number;
}

/** HTTP response emitted by a {@link CommsWebhookProviderHandler}. */
export interface CommsWebhookDispatchResponse {
    /** HTTP status code (e.g. `202`, `400`, `401`). */
    Status: number;
    /** JSON body sent back to the webhook provider. */
    Body: Record<string, unknown>;
}

/** Handler contract for one provider mounted behind `/comms/webhooks/:provider`. */
export interface CommsWebhookProviderHandler {
    /** Provider key (matches normalized slug or `MJ: Communication Providers.Name`). */
    ProviderKey: string;
    /** Verifies request signatures/replay windows and enqueues work onto `PublishActivity`. */
    VerifyAndPublish: (
        req: express.Request,
        context: CommsWebhookRequestContext,
    ) => Promise<CommsWebhookDispatchResponse>;
}

/** Configuration options for {@link CreateCommsWebhookRouter}. */
export interface CommsWebhookRouterOptions {
    /** Override for loading SendGrid ECDSA verification public key by optional credential ID. */
    ResolveWebhookKey?: (credentialId?: string) => Promise<string | undefined>;
    /** Override for publishing onto the `comms.activity` queue. */
    PublishActivity?: (payload: CommsActivityWorkPayload) => Promise<void>;
    /** Per-IP rate-limit overrides for webhook endpoints. */
    WebhookRateLimit?: Partial<RouteRateLimitSettings>;
    /** Clock override (Unix seconds) for deterministic signature/replay tests. */
    NowSeconds?: () => number;
    /**
     * Optional override to resolve custom or mocked provider webhook handlers by normalized
     * `:provider` slug before falling back to the built-in dynamic engine lookup.
     */
    ResolveProviderHandler?: (
        providerSlug: string,
        credentialId?: string,
    ) => Promise<CommsWebhookProviderHandler | null>;
}

/** Normalizes a provider name or URL slug into a canonical lowercase hyphenated lookup key. */
export function NormalizeWebhookProviderSlug(value: string): string {
    return value.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

function normalizeQueryParams(query: express.Request['query']): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, val] of Object.entries(query)) {
        if (typeof val === 'string') {
            out[key] = val;
        } else if (Array.isArray(val) && typeof val[0] === 'string') {
            out[key] = val[0];
        }
    }
    return out;
}

function getSystemUserSafe() {
    try {
        return UserCache.Instance.GetSystemUser() ?? null;
    } catch {
        return null;
    }
}

async function resolveProviderCredentials(credentialId?: string): Promise<ProviderCredentialsBase | undefined> {
    if (!credentialId) return undefined;
    const systemUser = getSystemUserSafe();
    if (!systemUser) return undefined;
    await CredentialEngine.Instance.Config(false, systemUser);
    const cred = CredentialEngine.Instance.getCredentialById(credentialId);
    if (!cred) return undefined;
    const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>(cred.Name, {
        contextUser: systemUser,
        subsystem: 'CommsWebhookRouter',
    });
    const creds: ProviderCredentialsBase & Record<string, string | boolean | undefined> = {
        ...resolved.values,
        disableEnvironmentFallback: true,
    };
    return creds;
}

async function resolveDefaultProviderHandler(
    providerSlug: string,
    _credentialId: string | undefined,
    resolveSendGridKey: (credentialId?: string) => Promise<string | undefined>,
    publishActivity: (payload: CommsActivityWorkPayload) => Promise<void>,
    nowSeconds: () => number,
): Promise<CommsWebhookProviderHandler | null> {
    if (providerSlug === 'sendgrid') {
        return {
            ProviderKey: 'sendgrid',
            VerifyAndPublish: async (req, ctx) => {
                // Delegate to canonical SendGrid handler (supports raw ECDSA verification + chunking)
                let capturedStatus = 202;
                let capturedBody: Record<string, unknown> = { accepted: true };
                const responseShim = {
                    status(code: number) {
                        capturedStatus = code;
                        return {
                            json(body: Record<string, unknown>) {
                                capturedBody = body;
                                return responseShim;
                            },
                        };
                    },
                };
                await HandleSendGridWebhookRequest(
                    req,
                    responseShim,
                    resolveSendGridKey,
                    publishActivity,
                    nowSeconds,
                    ctx.CredentialID,
                    ctx.RawBodyBuffer,
                );
                return { Status: capturedStatus, Body: capturedBody };
            },
        };
    }

    const systemUser = getSystemUserSafe();
    if (systemUser && !CommunicationEngine.Instance.Loaded) {
        await CommunicationEngine.Instance.Config(false, systemUser);
    }
    if (!CommunicationEngine.Instance.Loaded) {
        return null;
    }

    const matchingEntity = CommunicationEngine.Instance.Providers.find(
        (p) => NormalizeWebhookProviderSlug(p.Name) === providerSlug,
    );
    if (!matchingEntity) {
        return null;
    }

    const providerInstance = CommunicationEngine.Instance.GetProvider(matchingEntity.Name);
    if (!providerInstance) {
        return null;
    }

    return {
        ProviderKey: matchingEntity.Name,
        VerifyAndPublish: async (req, ctx) => {
            const credentials = await resolveProviderCredentials(ctx.CredentialID);
            if (ctx.CredentialID && !credentials) {
                return { Status: 401, Body: { error: 'Unknown or unconfigured webhook credential' } };
            }

            const input: WebhookNotificationInput = {
                RawBody: ctx.RawBodyText,
                Headers: ctx.Headers,
                QueryParams: ctx.QueryParams,
                RequestUrl: req.originalUrl,
            };
            const parsed = await providerInstance.ParseNotification(input, credentials);
            const invalidSignature =
                parsed.SignatureValid === false ||
                (providerSlug === 'twilio' && parsed.SignatureValid !== true);
            if (!parsed.Success || invalidSignature) {
                const failureStatus = invalidSignature
                    ? 401
                    : (parsed.SuggestedResponseStatus >= 400 ? parsed.SuggestedResponseStatus : 401);
                return {
                    Status: failureStatus,
                    Body: { error: parsed.ErrorMessage ?? 'Provider webhook verification failed' },
                };
            }

            await ctx.PublishActivity({
                Source: 'provider-webhook',
                ProviderKey: matchingEntity.Name,
                OccurredAt: new Date(ctx.NowSeconds() * 1000).toISOString(),
                ...(ctx.CredentialID ? { CredentialID: ctx.CredentialID } : {}),
                RawBody: ctx.RawBodyText,
                Headers: ctx.Headers,
                SignatureVerifiedAtIngress: parsed.SignatureValid === true,
            });
            return {
                Status: 202,
                Body: { accepted: true, provider: providerSlug },
            };
        },
    };
}

/**
 * Creates a pluggable Express router handling `POST /:provider` and `POST /:provider/:credentialId`.
 */
export function CreateCommsWebhookRouter(options: CommsWebhookRouterOptions = {}): express.Router {
    const router = express.Router();
    const resolveKey = options.ResolveWebhookKey ?? ResolveSendGridWebhookVerificationKey;
    const publishActivity = options.PublishActivity ?? PublishDefaultCommsActivity;
    const nowSeconds = options.NowSeconds ?? (() => Math.floor(Date.now() / 1000));
    const webhookLimiter = CreateRouteRateLimiter('commsWebhooks', options.WebhookRateLimit);
    const rawBodyParser = BodyParser.raw({ type: '*/*', limit: '10mb' });

    const dispatch = async (req: express.Request, res: express.Response): Promise<void> => {
        res.setHeader('Cache-Control', 'no-store');
        const rawProvider = req.params.provider;
        const providerSlug = NormalizeWebhookProviderSlug(
            Array.isArray(rawProvider) ? rawProvider[0] : (rawProvider ?? ''),
        );
        if (!providerSlug) {
            res.status(404).json({ error: 'Unknown webhook provider' });
            return;
        }

        const rawCred = req.params.credentialId;
        const credentialId = Array.isArray(rawCred) ? rawCred[0] : rawCred;

        let handler: CommsWebhookProviderHandler | null = null;
        try {
            if (options.ResolveProviderHandler) {
                handler = await options.ResolveProviderHandler(providerSlug, credentialId);
            }
            if (!handler) {
                handler = await resolveDefaultProviderHandler(
                    providerSlug,
                    credentialId,
                    resolveKey,
                    publishActivity,
                    nowSeconds,
                );
            }
        } catch (ex) {
            LogError(`[CommsWebhookRouter] Provider resolution error for '${providerSlug}': ${ex instanceof Error ? ex.message : String(ex)}`);
            res.status(503).json({ error: 'Failed to resolve webhook provider' });
            return;
        }

        if (!handler) {
            res.status(404).json({ error: `Unknown webhook provider '${providerSlug}'` });
            return;
        }

        const rawBodyBuf = ExtractWebhookRawBodyBuffer(req);
        if (!rawBodyBuf || rawBodyBuf.length === 0) {
            res.status(400).json({ error: 'Empty webhook body' });
            return;
        }

        try {
            const response = await handler.VerifyAndPublish(req, {
                ProviderSlug: providerSlug,
                CredentialID: credentialId,
                RawBodyBuffer: rawBodyBuf,
                RawBodyText: rawBodyBuf.toString('utf8'),
                Headers: NormalizeWebhookHeaders(req.headers),
                QueryParams: normalizeQueryParams(req.query),
                PublishActivity: publishActivity,
                NowSeconds: nowSeconds,
            });
            res.status(response.Status).json(response.Body);
        } catch (ex) {
            LogError(`[CommsWebhookRouter] Dispatch failure for '${providerSlug}': ${ex instanceof Error ? ex.message : String(ex)}`);
            res.status(503).json({ error: 'Failed to process provider webhook' });
        }
    };

    router.post('/:provider/:credentialId', webhookLimiter, rawBodyParser, dispatch);
    router.post('/:provider', webhookLimiter, rawBodyParser, dispatch);

    return router;
}

/** Alias for {@link CreateCommsWebhookRouter}. */
export const CommsWebhookRouter = CreateCommsWebhookRouter;
