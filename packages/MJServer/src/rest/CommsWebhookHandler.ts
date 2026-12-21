/**
 * @fileoverview Public unauthenticated communication webhook, tracking, and unsubscribe routes.
 *
 * Mounted BEFORE the unified auth middleware at `ApiRoute('/comms')`:
 *   - `POST /comms/webhooks/sendgrid/:credentialId` (and `POST /comms/webhooks/sendgrid`)
 *   - `POST /comms/unsubscribe`
 *   - `GET  /comms/open/:token.gif`
 *   - `GET  /comms/click/:token`
 *
 * Each route authenticates its own capability (SendGrid ECDSA signature + 10-minute replay window,
 * UUIDv4 UnsubscribeToken, or HMAC-SHA256 `sig` over `TrackingToken + ':' + u`) and is protected
 * by per-IP rate limiting.
 *
 * The open and click routes do no database work on the request. A valid signature is all they
 * check; the hit goes into an in-memory buffer ({@link CommsTrackingEventBuffer}) that publishes
 * to the work queue in batches, and the `comms.activity` worker matches the token to a message.
 * The one exception is an open pixel with no valid signature (mail sent before pixels were signed,
 * or with no HMAC secret configured), which is still looked up before it is recorded.
 *
 * @module @memberjunction/server/rest/CommsWebhookHandler
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import express from 'express';
import BodyParser from 'body-parser';
import { IEntityDataProvider, IMetadataProvider, LogError, RunInEntityTransaction, RunView, UserInfo } from '@memberjunction/core';
import { CommunicationEngineBase, type ConsentChangeEvent } from '@memberjunction/communication-types';
import {
    BuildPrincipalRecordIdSqlFilter,
    ComputeTrackingSignature,
    NormalizePrincipalRecordID,
    NotifyConsentBridgesBatch,
    VerifyOpenPixelSignature,
    VerifyTrackingSignature,
} from '@memberjunction/communication-engine';
import { EscapeSQLString, IsValidUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    MJCommunicationConsentAuditLogEntity,
    MJCommunicationEndpointPrincipalEntity,
    MJCommunicationLogEntity,
    MJCommunicationPreferenceEntity,
    MJCommunicationPrincipalPreferenceEntity,
    MJCommunicationSenderEntity,
    MJCommunicationSuppressionEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { CommsTrackingEventBuffer, type CommsTrackingEventBufferOptions } from './CommsTrackingEventBuffer.js';
import { CreateRouteRateLimiter } from './routeRateLimit.js';
import { CreateCommsInboundHandler } from './CommsInboundHandler.js';
import {
    COMMS_ACTIVITY_TOPIC,
    ClearSendGridWebhookKeyCache,
    CreateCachedWebhookKeyResolver,
    PublishCommsActivityPayload,
    PublishCommsActivityPayloads,
    ResolveSendGridWebhookVerificationKey,
    WEBHOOK_KEY_CACHE_TTL_MS,
    type CachedWebhookKeyResolver,
    type CommsActivityWorkPayload,
} from '../comms/CommsWebhookDefaults.js';
import {
    CreateCommsWebhookRouter,
    type CommsWebhookProviderAdapter,
    type DynamicWebhookProviderResolution,
} from '../comms/CommsWebhookRouterCore.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';
import {
    CommsHostSecurityHeaders,
    RenderCommsConfirmPageAsync,
    RenderCommsErrorPage,
    RenderCommsPreferenceHostPage,
} from './CommsPreferenceHostPage.js';

export {
    COMMS_ACTIVITY_TOPIC,
    ClearSendGridWebhookKeyCache,
    CreateCachedWebhookKeyResolver,
    ResolveSendGridWebhookVerificationKey,
    WEBHOOK_KEY_CACHE_TTL_MS,
    type CachedWebhookKeyResolver,
    type CommsActivityWorkPayload,
};

/** Standard 43-byte 1x1 transparent GIF89a pixel. */
export const TRANSPARENT_GIF_1X1 = Buffer.from(
    'R0lGODlhAQABAPAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
    'base64',
);

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Reserved non-mutating token used for test-send preference and unsubscribe previews. */
export const COMMS_PREVIEW_TOKEN = 'preview';
const COMMS_PREVIEW_TOKEN_PREFIX = `${COMMS_PREVIEW_TOKEN}-`;

/**
 * Builds the non-mutating preview token passed into the hosted preference center page.
 * Carries an optional sender UUID so the preview renders that sender's branding and topics.
 */
export function BuildCommsPreviewToken(senderId?: string | null): string {
    const trimmed = senderId?.trim() ?? '';
    return trimmed && IsValidUUID(trimmed) ? `${COMMS_PREVIEW_TOKEN_PREFIX}${trimmed}` : COMMS_PREVIEW_TOKEN;
}

/**
 * Parses a sandboxed preview token (`preview` or `preview-<senderUuid>`). Returns `null` for live tokens.
 */
export function ParseCommsPreviewToken(raw: string | undefined): { IsPreview: true; SenderID: string | null } | null {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return null;
    if (trimmed.toLowerCase() === COMMS_PREVIEW_TOKEN) {
        return { IsPreview: true, SenderID: null };
    }
    if (trimmed.toLowerCase().startsWith(COMMS_PREVIEW_TOKEN_PREFIX)) {
        const candidateSenderId = trimmed.slice(COMMS_PREVIEW_TOKEN_PREFIX.length);
        if (IsValidUUID(candidateSenderId)) {
            return { IsPreview: true, SenderID: candidateSenderId };
        }
    }
    return null;
}

/**
 * Builds the sandboxed preview unsubscribe and preference-center URLs injected into test sends.
 * Clicking these opens the real hosted pages in non-mutating preview mode without touching recipient data.
 */
export function BuildCommsPreviewUrls(
    commsBaseUrl: string,
    senderId?: string | null,
): { UnsubscribeUrl: string; PreferenceCenterUrl: string } {
    const base = commsBaseUrl.replace(/\/+$/, '');
    const trimmedSenderId = senderId?.trim() ?? '';
    const query = trimmedSenderId && IsValidUUID(trimmedSenderId)
        ? `?senderId=${encodeURIComponent(trimmedSenderId)}`
        : '';
    return {
        UnsubscribeUrl: `${base}/preview/unsubscribe${query}`,
        PreferenceCenterUrl: `${base}/preview/preferences${query}`,
    };
}

/**
 * How long after a pending double opt-in was recorded its confirmation link still works. Measured
 * from the principal preference's `ConsentAt`, which is when the pending request was made.
 */
export const CONFIRMATION_TOKEN_TTL_MS = 7 * 24 * 60 * 60_000;

/**
 * Sender branding shown by the preference center. Read from the sender's `TemplateContext` JSON;
 * only `BrandName`, `CompanyName`, `LogoURL`, `PrimaryColor`, `FooterText`, `SupportEmail` and
 * `PrivacyPolicyURL` string values are passed through.
 */
export interface PreferenceCenterTemplateContext {
    BrandName?: string;
    LogoURL?: string;
    PrimaryColor?: string;
    FooterText?: string;
    [key: string]: unknown;
}

/** One preference as shown to a recipient, with the recipient's effective state. */
export interface PreferenceCenterItem {
    ID: string;
    Name: string;
    Description?: string | null;
    Category?: string | null;
    MessageClass: MJCommunicationPreferenceEntity['MessageClass'];
    State: MJCommunicationPrincipalPreferenceEntity['State'];
}

/** Response body of `GET /comms/preferences/:token` when JSON is requested. */
export interface PreferenceCenterData {
    Token: string;
    Sender: {
        ID: string;
        Name: string;
        TemplateContext: PreferenceCenterTemplateContext;
    };
    Preferences: PreferenceCenterItem[];
    CanUnsubscribeAll: boolean;
    /** True when opened from a test-send preview link; actions are simulated without modifying records. */
    PreviewMode?: boolean;
    /** Sender's external PreferenceCenterURL shown as informational context in preview mode. */
    CustomPreferenceCenterURL?: string;
}

/** Input to saving a recipient's choices from the preference center. */
export interface SavePreferenceChoicesInput {
    Token: string;
    UnsubscribeAll: boolean;
    Preferences?: Array<{
        PreferenceID: string;
        State: 'Opted In' | 'Opted Out';
    }>;
    IPAddress?: string;
    UserAgent?: string;
}

/** Response body of `POST /comms/preferences/:token`. */
export interface SavePreferenceChoicesResult {
    /** Whether the token matched a log. */
    Found: boolean;
    /** Whether the choices were saved. */
    Success: boolean;
    /** Whether an unsubscribe-all suppression was created. */
    UnsubscribedAll: boolean;
    /** The preferences with their state after the save. */
    Preferences: PreferenceCenterItem[];
    /** True when the save/unsubscribe was simulated in preview mode with zero database writes. */
    PreviewMode?: boolean;
    /** Why the choices were not saved. */
    ErrorMessage?: string;
}

/** Input to confirming a double opt-in. */
export interface ConfirmOptInInput {
    Token: string;
    IPAddress?: string;
    UserAgent?: string;
}

/** Result of `POST /comms/confirm/:token`. */
export interface ConfirmOptInResult {
    /** Whether the token matched a principal preference. */
    Found: boolean;
    /** Whether the preference is now (or already was) `Opted In`. */
    Confirmed: boolean;
    /** `true` when the preference was already `Opted In`. */
    AlreadyConfirmed?: boolean;
    /** `true` when the link is older than {@link CONFIRMATION_TOKEN_TTL_MS}; nothing was written. */
    Expired?: boolean;
    State?: MJCommunicationPrincipalPreferenceEntity['State'];
    ConfirmedAt?: string;
    ErrorMessage?: string;
}

/**
 * Options for {@link CreateCommsWebhookHandler}. Every data-access hook has a default that reads
 * and writes through the server's own provider as the system user; the overrides exist for tests
 * and for hosts with their own storage.
 */
export interface CommsWebhookHandlerOptions {
    /**
     * Override for loading the SendGrid ECDSA verification public key for a credential ID. Called
     * only for requests that carry both signature headers and an in-window timestamp. The default
     * caches each credential's key for {@link WEBHOOK_KEY_CACHE_TTL_MS}; an override is not cached.
     */
    ResolveWebhookKey?: (credentialId?: string) => Promise<string | undefined>;
    /** Override for publishing onto the `comms.activity` WorkQueue topic. */
    PublishActivity?: (payload: CommsActivityWorkPayload) => Promise<void>;
    /** HMAC secret used to verify `/click/:token?u=...&sig=...` redirects. */
    HmacSecret?: string | (() => string | undefined);
    /** Per-IP rate limit overrides for `/comms/*` routes (fallback when route-specific limit is omitted). */
    RateLimit?: Partial<RouteRateLimitSettings>;
    /** Per-IP rate limit overrides for `/comms/webhooks/*` routes. */
    WebhookRateLimit?: Partial<RouteRateLimitSettings>;
    /** Per-IP rate limit overrides for `/comms/open/*` and `/comms/click/*` tracking routes. */
    TrackingRateLimit?: Partial<RouteRateLimitSettings>;
    /** Per-IP rate limit overrides for `/comms/unsubscribe*`, `/preferences*`, `/confirm*`. */
    UnsubscribeRateLimit?: Partial<RouteRateLimitSettings>;
    /**
     * Override for verifying whether an UnsubscribeToken, or the TrackingToken of an open pixel
     * that carries no valid signature, exists before enqueueing activity. Defaults to a lookup on the
     * Communication Logs table; overriding `PublishActivity` does not change that. Signed open
     * pixels and click links are accepted on their signature and never reach it.
     */
    VerifyToken?: (kind: 'tracking' | 'unsubscribe', token: string) => Promise<boolean>;
    /**
     * Tuning for the in-memory buffer that open and click hits wait in before they are published.
     * Ignored when `TrackingEventBuffer` is given.
     */
    TrackingBuffer?: CommsTrackingEventBufferOptions;
    /**
     * The buffer open and click hits go into. Defaults to one that publishes through
     * `PublishActivity` when that is overridden, and otherwise to the work queue in one call per
     * batch. Pass one to control flushing, for example in a test.
     */
    TrackingEventBuffer?: CommsTrackingEventBuffer<CommsActivityWorkPayload>;
    /** Clock override (Unix seconds) for deterministic replay-window testing. */
    NowSeconds?: () => number;
    /** Override for loading preference center data by UnsubscribeToken. */
    ResolvePreferenceCenterData?: (token: string) => Promise<PreferenceCenterData | null>;
    /** Override for loading non-mutating test-send preview preference center data by optional SenderID. */
    ResolvePreviewPreferenceCenterData?: (senderId: string | null) => Promise<PreferenceCenterData>;
    /** Override for saving preference center choices by UnsubscribeToken. */
    SavePreferenceCenterChoices?: (input: SavePreferenceChoicesInput) => Promise<SavePreferenceChoicesResult>;
    /** Override for confirming double opt-in by ConfirmationToken. */
    ConfirmDoubleOptIn?: (input: ConfirmOptInInput) => Promise<ConfirmOptInResult>;
    /** Override for resolving `CommunicationSender.PreferenceCenterURL` for GET /unsubscribe. */
    ResolveUnsubscribeRedirect?: (token: string) => Promise<string | undefined>;
    /** Optional URL of the `<mj-comms-preference-center>` Angular Element bundle. */
    PreferenceElementSrc?: string;
    /** Optional CSP nonce generator override for deterministic testing. */
    GenerateNonce?: () => string;
    /** Optional additional pluggable provider adapters for `/comms/webhooks/:provider`. */
    WebhookProviders?: CommsWebhookProviderAdapter[];
    /** Optional override for dynamic provider discovery in `/comms/webhooks/:provider`. */
    ResolveDynamicWebhookProvider?: (
        providerKey: string,
        credentialId?: string,
    ) => Promise<DynamicWebhookProviderResolution | null>;
    /** Optional public URL resolver override for URL-signed webhook providers behind reverse proxies. */
    ResolveRequestUrl?: (req: express.Request) => string;
}

/**
 * Builds the Express router for public `/comms/*` webhook, tracking, and unsubscribe routes.
 */
export function CreateCommsWebhookHandler(options: CommsWebhookHandlerOptions = {}): express.Router {
    const router = express.Router();
    const resolveKey = options.ResolveWebhookKey ?? ResolveSendGridWebhookVerificationKey;
    const publishActivity = options.PublishActivity ?? PublishCommsActivityPayload;
    const getHmacSecret = resolveSecretAccessor(options.HmacSecret);
    const nowSeconds = options.NowSeconds ?? (() => Math.floor(Date.now() / 1000));
    const resolvePrefData = options.ResolvePreferenceCenterData ?? defaultResolvePreferenceCenterData;
    const resolvePreviewPrefData =
        options.ResolvePreviewPreferenceCenterData ?? defaultResolvePreviewPreferenceCenterData;
    const savePrefChoices: SavePreferenceChoicesFn = options.SavePreferenceCenterChoices
        ? (input) => options.SavePreferenceCenterChoices!(input)
        : (input, onPostResponse) => defaultSavePreferenceCenterChoices(input, undefined, onPostResponse);
    const confirmOptIn: ConfirmOptInFn = options.ConfirmDoubleOptIn
        ? (input) => options.ConfirmDoubleOptIn!(input)
        : (input, onPostResponse) => defaultConfirmDoubleOptIn(input, undefined, onPostResponse);
    const resolveUnsubRedirect = options.ResolveUnsubscribeRedirect ?? defaultResolveUnsubscribeRedirect;
    const elementSrc = options.PreferenceElementSrc ?? process.env.MJ_COMMS_PREFERENCE_ELEMENT_SRC;
    const generateNonce = options.GenerateNonce ?? (() => crypto.randomBytes(16).toString('base64'));
    const verifyToken = options.VerifyToken ?? defaultVerifyToken;
    const trackingBuffer =
        options.TrackingEventBuffer ??
        new CommsTrackingEventBuffer<CommsActivityWorkPayload>(
            options.PublishActivity ? publishEachWith(options.PublishActivity) : PublishCommsActivityPayloads,
            options.TrackingBuffer,
        );

    const trackingLimiter = CreateRouteRateLimiter(
        'commsTracking',
        MergeRouteRateLimit(options.RateLimit, options.TrackingRateLimit),
    );
    const unsubscribeLimiter = CreateRouteRateLimiter(
        'commsUnsubscribe',
        MergeRouteRateLimit(options.RateLimit, options.UnsubscribeRateLimit),
    );

    // Mount fail-closed inbound provider ingress at /comms/inbound/:providerKey/:credentialId
    router.use(
        '/inbound',
        CreateCommsInboundHandler({
            RateLimit: MergeRouteRateLimit(options.RateLimit, options.WebhookRateLimit),
            ResolveRequestUrl: options.ResolveRequestUrl,
        }),
    );

    // Mount pluggable provider webhooks at /comms/webhooks/:provider(/:credentialId)
    router.use(
        '/webhooks',
        CreateCommsWebhookRouter({
            ResolveWebhookKey: resolveKey,
            PublishActivity: publishActivity,
            NowSeconds: nowSeconds,
            RateLimit: MergeRouteRateLimit(options.RateLimit, options.WebhookRateLimit),
            Providers: options.WebhookProviders,
            ResolveDynamicProvider: options.ResolveDynamicWebhookProvider,
            ResolveRequestUrl: options.ResolveRequestUrl,
        }),
    );

    // Every response on these routes is either capability-bearing (tokens in the URL or body) or
    // per-recipient, so none of it may be cached. The element bundle overrides this below.
    router.use((_req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        next();
    });

    router.get('/unsubscribe', unsubscribeLimiter, async (req, res) => {
        await handleUnsubscribeRedirect(req, res, resolveUnsubRedirect);
    });
    router.get('/unsubscribe/:token', unsubscribeLimiter, async (req, res) => {
        await handleUnsubscribeRedirect(req, res, resolveUnsubRedirect);
    });

    router.post(
        '/unsubscribe',
        unsubscribeLimiter,
        BodyParser.json({ limit: '64kb' }),
        BodyParser.urlencoded({ extended: false, limit: '64kb' }),
        async (req, res) => {
            await handleUnsubscribe(req, res, publishActivity, verifyToken);
        },
    );
    router.post(
        '/unsubscribe/:token',
        unsubscribeLimiter,
        BodyParser.json({ limit: '64kb' }),
        BodyParser.urlencoded({ extended: false, limit: '64kb' }),
        async (req, res) => {
            await handleUnsubscribe(req, res, publishActivity, verifyToken);
        },
    );

    router.get('/preferences-element.js', (_req, res) => {
        const bundlePath = resolvePreferenceElementBundlePath();
        if (!bundlePath) {
            res.status(404).type('text/plain').send('Preference center element bundle not built');
            return;
        }
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.type('application/javascript; charset=utf-8');
        res.sendFile(bundlePath);
    });

    router.get('/preview/unsubscribe', unsubscribeLimiter, (req, res) => {
        handleGetPreviewUnsubscribe(req, res);
    });

    router.post(
        '/preview/unsubscribe',
        unsubscribeLimiter,
        BodyParser.json({ limit: '64kb' }),
        BodyParser.urlencoded({ extended: false, limit: '64kb' }),
        (_req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json({
                unsubscribed: true,
                previewMode: true,
                message: 'Test send preview — unsubscribe simulated without modifying any consent or suppression records.',
            });
        },
    );

    router.get('/preview/preferences', unsubscribeLimiter, async (req, res) => {
        const senderId = extractValidQuerySenderId(req);
        await handleGetPreviewPreferences(req, res, senderId, resolvePreviewPrefData, generateNonce, elementSrc);
    });

    router.post(
        '/preview/preferences',
        unsubscribeLimiter,
        BodyParser.json({ limit: '64kb' }),
        async (req, res) => {
            const senderId = extractValidQuerySenderId(req);
            await handlePostPreviewPreferences(req, res, senderId, resolvePreviewPrefData);
        },
    );

    router.get('/preferences/:token', unsubscribeLimiter, async (req, res) => {
        await handleGetPreferences(req, res, resolvePrefData, resolvePreviewPrefData, generateNonce, elementSrc);
    });

    router.post(
        '/preferences/:token',
        unsubscribeLimiter,
        BodyParser.json({ limit: '64kb' }),
        async (req, res) => {
            await handlePostPreferences(req, res, savePrefChoices, resolvePreviewPrefData);
        },
    );

    router.get('/confirm/:token', unsubscribeLimiter, async (req, res) => {
        await handleGetConfirm(req, res, generateNonce);
    });

    router.post(
        '/confirm/:token',
        unsubscribeLimiter,
        BodyParser.json({ limit: '16kb' }),
        BodyParser.urlencoded({ extended: false, limit: '16kb' }),
        async (req, res) => {
            await handlePostConfirm(req, res, confirmOptIn, generateNonce);
        },
    );

    router.get('/open/:token.gif', trackingLimiter, async (req, res) => {
        await handleOpenPixel(req, res, trackingBuffer, getHmacSecret, verifyToken);
    });

    router.get('/click/:token', trackingLimiter, (req, res) => {
        handleClickRedirect(req, res, trackingBuffer, getHmacSecret);
    });

    return router;
}

/**
 * Combines the shared `/comms` rate-limit fallback with one route group's settings, field by field:
 * a field the route sets wins, then a field the fallback sets, then (in `CreateRouteRateLimiter`)
 * the route group's own default. Unset fields are left out, so they never mask a default.
 */
export function MergeRouteRateLimit(
    fallback: Partial<RouteRateLimitSettings> | undefined,
    route: Partial<RouteRateLimitSettings> | undefined,
): Partial<RouteRateLimitSettings> | undefined {
    const merged: Partial<RouteRateLimitSettings> = {};
    for (const source of [fallback, route]) {
        if (!source) continue;
        if (source.enabled !== undefined) merged.enabled = source.enabled;
        if (source.windowMs !== undefined) merged.windowMs = source.windowMs;
        if (source.maxRequests !== undefined) merged.maxRequests = source.maxRequests;
    }
    return Object.keys(merged).length > 0 ? merged : undefined;
}

async function handleUnsubscribe(
    req: express.Request,
    res: express.Response,
    publishActivity: (payload: CommsActivityWorkPayload) => Promise<void>,
    verifyToken: (kind: 'tracking' | 'unsubscribe', token: string) => Promise<boolean>,
): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const rawPreview = ParseCommsPreviewToken(extractRawTokenParam(req));
    if (rawPreview) {
        res.status(200).json({
            unsubscribed: true,
            previewMode: true,
            message: 'Test send preview — unsubscribe simulated without modifying any consent or suppression records.',
        });
        return;
    }
    const token = extractUnsubscribeToken(req);
    if (!token || !UUID_V4_REGEX.test(token)) {
        res.status(400).json({ error: 'Invalid or missing UnsubscribeToken' });
        return;
    }

    try {
        if (!(await verifyToken('unsubscribe', token))) {
            res.status(404).json({ error: 'Unknown unsubscribe token' });
            return;
        }
        await publishActivity({
            Source: 'unsubscribe',
            EventType: 'Unsubscribed',
            UnsubscribeToken: token,
            OccurredAt: new Date().toISOString(),
            IPAddress: req.ip,
            UserAgent: req.get('user-agent'),
        });
        res.status(200).json({ unsubscribed: true });
    } catch (ex) {
        LogError(`[CommsWebhook] Failed to persist unsubscribe: ${ex instanceof Error ? ex.message : String(ex)}`);
        res.status(503).json({ error: 'Failed to process unsubscribe' });
    }
}

async function handleOpenPixel(
    req: express.Request,
    res: express.Response,
    trackingBuffer: CommsTrackingEventBuffer<CommsActivityWorkPayload>,
    getHmacSecret: () => string | undefined,
    verifyToken: (kind: 'tracking' | 'unsubscribe', token: string) => Promise<boolean>,
): Promise<void> {
    const token = extractRouteToken(req);
    if (token && (await isRecordableOpen(req, token, getHmacSecret, verifyToken))) {
        trackingBuffer.Add({
            Source: 'open-pixel',
            EventType: 'Opened',
            TrackingToken: token,
            OccurredAt: new Date().toISOString(),
            IPAddress: req.ip,
            UserAgent: req.get('user-agent'),
        });
    }

    res.status(200);
    res.setHeader('Content-Type', 'image/gif');
    res.setHeader('Content-Length', String(TRANSPARENT_GIF_1X1.length));
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.end(TRANSPARENT_GIF_1X1);
}

/**
 * Decides whether an open-pixel request is recorded. A pixel with a valid signature is recorded on
 * that alone, with no database work. Any other request is recorded only when its tracking token is
 * on a message log: that covers mail sent before pixels were signed, or with no HMAC secret
 * configured, where nothing but a lookup can tell a real pixel from a guessed token.
 *
 * What the caller sends never chooses which check applies. A request that fails the signature check
 * gets the lookup, whether its `sig` is wrong or absent, so neither check can be skipped.
 */
async function isRecordableOpen(
    req: express.Request,
    token: string,
    getHmacSecret: () => string | undefined,
    verifyToken: (kind: 'tracking' | 'unsubscribe', token: string) => Promise<boolean>,
): Promise<boolean> {
    const secret = getHmacSecret();
    const signature = typeof req.query.sig === 'string' ? req.query.sig : '';
    if (secret && VerifyOpenPixelSignature(token, signature, secret)) {
        return true;
    }
    try {
        return await verifyToken('tracking', token);
    } catch (ex) {
        LogError(`[CommsWebhook] Failed to verify an open pixel with no valid signature: ${ex instanceof Error ? ex.message : String(ex)}`);
        return false;
    }
}

/**
 * Redirects a tracked link to its target and records the click. The signature covers the tracking
 * token and the target, so a request that passes it is a link this system issued; no lookup is
 * needed here, and the worker drops a click whose token matches no message.
 */
function handleClickRedirect(
    req: express.Request,
    res: express.Response,
    trackingBuffer: CommsTrackingEventBuffer<CommsActivityWorkPayload>,
    getHmacSecret: () => string | undefined,
): void {
    const rawToken = req.params.token;
    const token = (Array.isArray(rawToken) ? rawToken[0] : rawToken)?.trim();
    const targetUrl = typeof req.query.u === 'string' ? req.query.u : undefined;
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;

    if (!token || !targetUrl || !sig || !isSafeHttpUrl(targetUrl)) {
        res.status(400).json({ error: 'Missing or invalid click tracking parameters' });
        return;
    }

    const secret = getHmacSecret();
    if (!secret || !verifyClickHmac(secret, token, targetUrl, sig)) {
        res.status(400).json({ error: 'Invalid or tampered click signature' });
        return;
    }

    if (UUID_V4_REGEX.test(token)) {
        trackingBuffer.Add({
            Source: 'click-redirect',
            EventType: 'Clicked',
            TrackingToken: token,
            TargetURL: targetUrl,
            OccurredAt: new Date().toISOString(),
            IPAddress: req.ip,
            UserAgent: req.get('user-agent'),
        });
    }

    res.redirect(302, targetUrl);
}

/** Computes the HMAC-SHA256 signature over `trackingToken + ':' + targetUrl`. */
export function SignClickTrackingUrl(secret: string, trackingToken: string, targetUrl: string): string {
    return ComputeTrackingSignature(trackingToken, targetUrl, secret);
}

function verifyClickHmac(secret: string, trackingToken: string, targetUrl: string, providedSig: string): boolean {
    return VerifyTrackingSignature(trackingToken, targetUrl, providedSig, secret);
}

function isSafeHttpUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function extractUnsubscribeToken(req: express.Request): string | undefined {
    const routeToken = extractRouteToken(req);
    if (routeToken) {
        return routeToken;
    }
    if (typeof req.query.token === 'string' && req.query.token.trim().length > 0) {
        return req.query.token.trim();
    }
    const body = req.body as Record<string, unknown> | undefined;
    if (body && typeof body === 'object') {
        const candidate = body['UnsubscribeToken'] ?? body['token'];
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.trim();
        }
    }
    return undefined;
}

function resolveSecretAccessor(hmacSecret?: string | (() => string | undefined)): () => string | undefined {
    if (typeof hmacSecret === 'function') {
        return hmacSecret;
    }
    if (typeof hmacSecret === 'string') {
        return () => hmacSecret;
    }
    return () => process.env.MJ_COMMS_HMAC_SECRET;
}

/**
 * Adapts a one-at-a-time `PublishActivity` override to the tracking buffer's batch publisher. One
 * payload failing does not stop the rest; the failures are reported together.
 */
function publishEachWith(
    publishOne: (payload: CommsActivityWorkPayload) => Promise<void>,
): (payloads: CommsActivityWorkPayload[]) => Promise<void> {
    return async (payloads) => {
        const outcomes = await Promise.allSettled(payloads.map((payload) => publishOne(payload)));
        const failed = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
        if (failed.length > 0) {
            const reason = failed[0].reason;
            throw new Error(
                `${failed.length} of ${payloads.length} failed: ${reason instanceof Error ? reason.message : String(reason)}`,
            );
        }
    };
}

function getSystemUser(): UserInfo | null {
    try {
        return UserCache.Instance.GetSystemUser() ?? null;
    } catch {
        return null;
    }
}

function extractRouteToken(req: express.Request): string | undefined {
    const raw = req.params.token;
    const token = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    return token && UUID_V4_REGEX.test(token) ? token : undefined;
}

function prefersJson(req: express.Request): boolean {
    const accept = (req.get('accept') ?? '').toLowerCase();
    if (!accept) return false;
    if (accept.includes('application/json') && !accept.includes('text/html')) {
        return true;
    }
    return req.accepts(['html', 'json']) === 'json';
}

function setSecurityHeaders(res: express.Response, nonce: string): void {
    const headers = CommsHostSecurityHeaders(nonce);
    for (const [k, v] of Object.entries(headers)) {
        res.setHeader(k, v);
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
}

async function handleUnsubscribeRedirect(
    req: express.Request,
    res: express.Response,
    resolveRedirect: (token: string) => Promise<string | undefined>,
): Promise<void> {
    const token =
        extractRouteToken(req) ??
        (typeof req.query.token === 'string' ? req.query.token.trim() : undefined);
    if (!token || !UUID_V4_REGEX.test(token)) {
        res.status(400).json({ error: 'Invalid or missing UnsubscribeToken' });
        return;
    }

    try {
        const customUrl = await resolveRedirect(token);
        if (customUrl && isSafeHttpUrl(customUrl)) {
            const sep = customUrl.includes('?') ? '&' : '?';
            res.redirect(302, `${customUrl}${sep}token=${encodeURIComponent(token)}`);
            return;
        }
    } catch (ex) {
        LogError(`[CommsWebhook] Failed to resolve PreferenceCenterURL: ${ex instanceof Error ? ex.message : String(ex)}`);
    }

    const base = (req.baseUrl || '/comms').replace(/\/+$/, '');
    res.redirect(302, `${base}/preferences/${encodeURIComponent(token)}`);
}

function extractRawTokenParam(req: express.Request): string | undefined {
    const raw = req.params.token;
    const fromParam = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    if (fromParam) return fromParam;
    if (typeof req.query.token === 'string' && req.query.token.trim().length > 0) {
        return req.query.token.trim();
    }
    return undefined;
}

function extractValidQuerySenderId(req: express.Request): string | null {
    const raw = typeof req.query.senderId === 'string' ? req.query.senderId.trim() : '';
    return raw && IsValidUUID(raw) ? raw : null;
}

function handleGetPreviewUnsubscribe(req: express.Request, res: express.Response): void {
    const base = (req.baseUrl || '/comms').replace(/\/+$/, '');
    const senderId = extractValidQuerySenderId(req);
    const query = senderId ? `?senderId=${encodeURIComponent(senderId)}` : '';
    res.redirect(302, `${base}/preview/preferences${query}`);
}

async function handleGetPreviewPreferences(
    req: express.Request,
    res: express.Response,
    senderId: string | null,
    resolvePreviewPrefData: (senderId: string | null) => Promise<PreferenceCenterData>,
    generateNonce: () => string,
    elementSrc?: string,
): Promise<void> {
    if (prefersJson(req)) {
        try {
            const data = await resolvePreviewPrefData(senderId);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json({ ...data, PreviewMode: true });
        } catch (ex) {
            LogError(`[CommsWebhook] Failed to load preview preference center data: ${ex instanceof Error ? ex.message : String(ex)}`);
            res.status(500).json({ error: 'Failed to load preview preferences' });
        }
        return;
    }

    const nonce = generateNonce();
    setSecurityHeaders(res, nonce);
    const apiRoot = (req.baseUrl || '/comms').replace(/\/+$/, '');
    const resolvedElementSrc = elementSrc ?? (resolvePreferenceElementBundlePath() ? `${apiRoot}/preferences-element.js` : undefined);
    res.status(200).send(
        RenderCommsPreferenceHostPage({
            Token: BuildCommsPreviewToken(senderId),
            ApiRoot: apiRoot,
            CspNonce: nonce,
            ElementSrc: resolvedElementSrc,
        }),
    );
}

function parsePreferenceChoiceBody(
    body: Record<string, unknown>,
): { UnsubscribeAll: boolean; Preferences?: Array<{ PreferenceID: string; State: 'Opted In' | 'Opted Out' }> } | null {
    const unsubscribeAll = body.UnsubscribeAll === true;
    const rawPrefs = Array.isArray(body.Preferences) ? body.Preferences : undefined;
    const prefs = rawPrefs?.filter(
        (p): p is { PreferenceID: string; State: 'Opted In' | 'Opted Out' } =>
            Boolean(p) &&
            typeof p === 'object' &&
            typeof (p as Record<string, unknown>).PreferenceID === 'string' &&
            ((p as Record<string, unknown>).State === 'Opted In' ||
                (p as Record<string, unknown>).State === 'Opted Out'),
    );
    if (!unsubscribeAll && (!prefs || prefs.length === 0)) {
        return null;
    }
    return { UnsubscribeAll: unsubscribeAll, Preferences: prefs };
}

function applySimulatedPreferenceChoices(
    currentPreferences: ReadonlyArray<PreferenceCenterItem>,
    unsubscribeAll: boolean,
    choices?: ReadonlyArray<{ PreferenceID: string; State: 'Opted In' | 'Opted Out' }>,
): PreferenceCenterItem[] {
    if (unsubscribeAll) {
        return currentPreferences.map((pref) => ({ ...pref, State: 'Opted Out' }));
    }
    const chosen = new Map((choices ?? []).map((c) => [c.PreferenceID.toLowerCase(), c.State]));
    return currentPreferences.map((pref) => {
        const nextState = chosen.get(pref.ID.toLowerCase());
        return nextState ? { ...pref, State: nextState } : { ...pref };
    });
}

async function handlePostPreviewPreferences(
    req: express.Request,
    res: express.Response,
    senderId: string | null,
    resolvePreviewPrefData: (senderId: string | null) => Promise<PreferenceCenterData>,
): Promise<void> {
    const parsed = parsePreferenceChoiceBody((req.body ?? {}) as Record<string, unknown>);
    if (!parsed) {
        res.status(400).json({ error: 'Provide Preferences array or UnsubscribeAll: true' });
        return;
    }
    try {
        const current = await resolvePreviewPrefData(senderId);
        const simulated = applySimulatedPreferenceChoices(current.Preferences, parsed.UnsubscribeAll, parsed.Preferences);
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({
            Found: true,
            Success: true,
            PreviewMode: true,
            UnsubscribedAll: parsed.UnsubscribeAll,
            Preferences: simulated,
        } satisfies SavePreferenceChoicesResult);
    } catch (ex) {
        LogError(`[CommsWebhook] Failed to simulate preview preference choices: ${ex instanceof Error ? ex.message : String(ex)}`);
        res.status(500).json({ error: 'Failed to simulate preferences' });
    }
}

async function handleGetPreferences(
    req: express.Request,
    res: express.Response,
    resolvePrefData: (token: string) => Promise<PreferenceCenterData | null>,
    resolvePreviewPrefData: (senderId: string | null) => Promise<PreferenceCenterData>,
    generateNonce: () => string,
    elementSrc?: string,
): Promise<void> {
    const preview = ParseCommsPreviewToken(extractRawTokenParam(req));
    if (preview) {
        await handleGetPreviewPreferences(req, res, preview.SenderID, resolvePreviewPrefData, generateNonce, elementSrc);
        return;
    }
    const token = extractRouteToken(req);
    if (!token) {
        if (prefersJson(req)) {
            res.status(400).json({ error: 'Invalid preference token' });
        } else {
            const nonce = generateNonce();
            setSecurityHeaders(res, nonce);
            res.status(400).send(RenderCommsErrorPage({ Message: 'Invalid or missing preference link.', CspNonce: nonce }));
        }
        return;
    }

    if (prefersJson(req)) {
        try {
            const data = await resolvePrefData(token);
            if (!data) {
                res.status(404).json({ error: 'Preference token not found' });
                return;
            }
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(data);
        } catch (ex) {
            LogError(`[CommsWebhook] Failed to load preference center data: ${ex instanceof Error ? ex.message : String(ex)}`);
            res.status(500).json({ error: 'Failed to load preferences' });
        }
        return;
    }

    const nonce = generateNonce();
    setSecurityHeaders(res, nonce);
    const apiRoot = (req.baseUrl || '/comms').replace(/\/+$/, '');
    const resolvedElementSrc = elementSrc ?? (resolvePreferenceElementBundlePath() ? `${apiRoot}/preferences-element.js` : undefined);
    res.status(200).send(
        RenderCommsPreferenceHostPage({
            Token: token,
            ApiRoot: apiRoot,
            CspNonce: nonce,
            ElementSrc: resolvedElementSrc,
        }),
    );
}

type PostResponseScheduler = (task: () => Promise<void>) => void;
type SavePreferenceChoicesFn = (
    input: SavePreferenceChoicesInput,
    onPostResponse?: PostResponseScheduler,
) => Promise<SavePreferenceChoicesResult>;
type ConfirmOptInFn = (
    input: ConfirmOptInInput,
    onPostResponse?: PostResponseScheduler,
) => Promise<ConfirmOptInResult>;

function schedulePostResponseTasks(
    res: express.Response,
    tasks: ReadonlyArray<() => Promise<void>>,
): void {
    if (tasks.length === 0) return;
    const run = (): void => {
        for (const task of tasks) {
            void task().catch((ex) => {
                LogError(`[CommsWebhook] Post-response task failed: ${ex instanceof Error ? ex.message : String(ex)}`);
            });
        }
    };
    if (res.writableFinished) {
        setImmediate(run);
    } else {
        res.once('finish', run);
    }
}

async function handlePostPreferences(
    req: express.Request,
    res: express.Response,
    savePrefChoices: SavePreferenceChoicesFn,
    resolvePreviewPrefData: (senderId: string | null) => Promise<PreferenceCenterData>,
): Promise<void> {
    const preview = ParseCommsPreviewToken(extractRawTokenParam(req));
    if (preview) {
        await handlePostPreviewPreferences(req, res, preview.SenderID, resolvePreviewPrefData);
        return;
    }
    const token = extractRouteToken(req);
    if (!token) {
        res.status(400).json({ error: 'Invalid preference token' });
        return;
    }

    const parsed = parsePreferenceChoiceBody((req.body ?? {}) as Record<string, unknown>);
    if (!parsed) {
        res.status(400).json({ error: 'Provide Preferences array or UnsubscribeAll: true' });
        return;
    }
    const { UnsubscribeAll: unsubscribeAll, Preferences: prefs } = parsed;

    const postResponseTasks: Array<() => Promise<void>> = [];
    try {
        const result = await savePrefChoices(
            {
                Token: token,
                UnsubscribeAll: unsubscribeAll,
                Preferences: prefs,
                IPAddress: req.ip,
                UserAgent: req.get('user-agent'),
            },
            (task) => {
                postResponseTasks.push(task);
            },
        );
        if (!result.Found) {
            res.status(404).json({ error: 'Preference token not found' });
            return;
        }
        res.setHeader('Cache-Control', 'no-store');
        schedulePostResponseTasks(res, postResponseTasks);
        res.status(result.Success ? 200 : 400).json(result);
    } catch (ex) {
        LogError(`[CommsWebhook] Failed to save preference choices: ${ex instanceof Error ? ex.message : String(ex)}`);
        res.status(500).json({ error: 'Failed to save preferences' });
    }
}

async function handleGetConfirm(
    req: express.Request,
    res: express.Response,
    generateNonce: () => string,
): Promise<void> {
    const token = extractRouteToken(req);
    const nonce = generateNonce();
    setSecurityHeaders(res, nonce);

    if (!token) {
        res.status(400).send(RenderCommsErrorPage({
            Message: 'Invalid or missing confirmation link.',
            PageTitle: 'Confirmation Unavailable',
            CspNonce: nonce,
        }));
        return;
    }

    const apiRoot = (req.baseUrl || '/comms').replace(/\/+$/, '');
    res.status(200).send(await RenderCommsConfirmPageAsync({
        Token: token,
        ApiRoot: apiRoot,
        CspNonce: nonce,
    }));
}

async function handlePostConfirm(
    req: express.Request,
    res: express.Response,
    confirmOptIn: ConfirmOptInFn,
    generateNonce: () => string,
): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const token = extractRouteToken(req);
    if (!token) {
        if (prefersJson(req)) {
            res.status(400).json({ error: 'Invalid confirmation token' });
        } else {
            const nonce = generateNonce();
            setSecurityHeaders(res, nonce);
            res.status(400).send(RenderCommsErrorPage({ Message: 'Invalid confirmation token.', CspNonce: nonce }));
        }
        return;
    }

    const postResponseTasks: Array<() => Promise<void>> = [];
    try {
        const result = await confirmOptIn(
            {
                Token: token,
                IPAddress: req.ip,
                UserAgent: req.get('user-agent'),
            },
            (task) => {
                postResponseTasks.push(task);
            },
        );
        if (!result.Found) {
            if (prefersJson(req)) {
                res.status(404).json({ error: 'Confirmation token not found' });
            } else {
                const nonce = generateNonce();
                setSecurityHeaders(res, nonce);
                res.status(404).send(RenderCommsErrorPage({ Message: 'Confirmation link not found.', CspNonce: nonce }));
            }
            return;
        }
        if (result.Expired) {
            if (prefersJson(req)) {
                res.status(410).json(result);
            } else {
                const nonce = generateNonce();
                setSecurityHeaders(res, nonce);
                res.status(410).send(RenderCommsErrorPage({
                    Message: 'This confirmation link has expired. Sign up again to receive a new one.',
                    PageTitle: 'Confirmation Expired',
                    CspNonce: nonce,
                }));
            }
            return;
        }
        if (!result.Confirmed) {
            const isOptedOut = result.State === 'Opted Out';
            const status = isOptedOut ? 409 : 500;
            if (prefersJson(req)) {
                res.status(status).json(result);
            } else {
                const nonce = generateNonce();
                setSecurityHeaders(res, nonce);
                res.status(status).send(RenderCommsErrorPage({
                    Message: isOptedOut
                        ? 'This subscription cannot be confirmed because it has been opted out.'
                        : (result.ErrorMessage || 'Failed to confirm subscription.'),
                    PageTitle: isOptedOut ? 'Confirmation Unavailable' : 'Confirmation Failed',
                    CspNonce: nonce,
                }));
            }
            return;
        }
        schedulePostResponseTasks(res, postResponseTasks);
        if (prefersJson(req)) {
            res.status(200).json(result);
            return;
        }
        const nonce = generateNonce();
        setSecurityHeaders(res, nonce);
        res.status(200).send(await RenderCommsConfirmPageAsync({
            Token: token,
            ApiRoot: (req.baseUrl || '/comms').replace(/\/+$/, ''),
            CspNonce: nonce,
            Confirmed: result.Confirmed,
        }));
    } catch (ex) {
        LogError(`[CommsWebhook] Failed to confirm opt-in: ${ex instanceof Error ? ex.message : String(ex)}`);
        res.status(500).json({ error: 'Failed to confirm subscription' });
    }
}

/**
 * The request's provider as one that can open entity transactions, when it is one. The transaction
 * members live on `IEntityDataProvider`, not `IMetadataProvider`; every server database provider
 * implements both. Without them `RunInEntityTransaction` runs the work unguarded.
 */
function asTransactionalProvider(
    provider: IMetadataProvider,
): Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> | undefined {
    return isTransactionalProvider(provider) ? provider : undefined;
}

function isTransactionalProvider(
    provider: object,
): provider is Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> {
    return 'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function';
}

function getCommsProvider(provider?: IMetadataProvider): IMetadataProvider {
    return provider ?? CommunicationEngineBase.Instance.ProviderToUse;
}

async function loadLogAndSenderByToken(
    token: string,
    systemUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<{ log: MJCommunicationLogEntity; sender: MJCommunicationSenderEntity | null } | null> {
    const md = getCommsProvider(provider);
    const rv = RunView.FromMetadataProvider(md);
    const logRes = await rv.RunView<MJCommunicationLogEntity>(
        {
            EntityName: 'MJ: Communication Logs',
            ExtraFilter: `UnsubscribeToken='${EscapeSQLString(token)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (!logRes.Success) {
        // A failed read is not "no such token": the caller must answer 5xx, never 404.
        throw new Error(logRes.ErrorMessage || 'Failed to look up the communication log for this token');
    }
    if (logRes.Results.length === 0) {
        return null;
    }
    const log = logRes.Results[0];
    let sender: MJCommunicationSenderEntity | null = null;
    if (log.CommunicationSenderID) {
        const s = await md.GetEntityObject<MJCommunicationSenderEntity>('MJ: Communication Senders', systemUser);
        if (await s.Load(log.CommunicationSenderID)) {
            sender = s;
        }
    }
    return { log, sender };
}

async function resolvePrincipalFromLog(
    log: MJCommunicationLogEntity,
    systemUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<{ EntityID: string; RecordID: string } | null> {
    const md = getCommsProvider(provider);
    if (log.EntityID && log.RecordID) {
        return {
            EntityID: log.EntityID,
            RecordID: NormalizePrincipalRecordID(log.EntityID, log.RecordID, md),
        };
    }
    if (!log.CommunicationEndpointID) return null;
    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJCommunicationEndpointPrincipalEntity>(
        {
            EntityName: 'MJ: Communication Endpoint Principals',
            ExtraFilter: `CommunicationEndpointID='${EscapeSQLString(log.CommunicationEndpointID)}'`,
            MaxRows: 2,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    // Only attribute principal-level consent when the endpoint maps unambiguously to a single principal.
    if (!res.Success || res.Results.length !== 1) return null;
    return {
        EntityID: res.Results[0].EntityID,
        RecordID: NormalizePrincipalRecordID(res.Results[0].EntityID, res.Results[0].RecordID, md),
    };
}

function parseTemplateContext(raw: string | null | undefined): PreferenceCenterTemplateContext {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const src = parsed as Record<string, unknown>;
        const safe: PreferenceCenterTemplateContext = {};
        if (typeof src.BrandName === 'string') safe.BrandName = src.BrandName;
        if (typeof src.CompanyName === 'string') safe.CompanyName = src.CompanyName;
        if (typeof src.LogoURL === 'string') safe.LogoURL = src.LogoURL;
        if (typeof src.PrimaryColor === 'string') safe.PrimaryColor = src.PrimaryColor;
        if (typeof src.FooterText === 'string') safe.FooterText = src.FooterText;
        if (typeof src.SupportEmail === 'string') safe.SupportEmail = src.SupportEmail;
        if (typeof src.PrivacyPolicyURL === 'string') safe.PrivacyPolicyURL = src.PrivacyPolicyURL;
        return safe;
    } catch {
        return {};
    }
}

async function defaultVerifyToken(
    kind: 'tracking' | 'unsubscribe',
    token: string,
    provider?: IMetadataProvider,
): Promise<boolean> {
    const systemUser = getSystemUser();
    if (!systemUser) return false;
    const field = kind === 'tracking' ? 'TrackingToken' : 'UnsubscribeToken';
    const rv = RunView.FromMetadataProvider(getCommsProvider(provider));
    const res = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Communication Logs',
            Fields: ['ID'],
            ExtraFilter: `${field}='${EscapeSQLString(token)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        systemUser,
    );
    if (!res.Success) {
        throw new Error(res.ErrorMessage || 'Failed to verify communication token');
    }
    return res.Results.length > 0;
}

async function defaultResolveUnsubscribeRedirect(token: string, provider?: IMetadataProvider): Promise<string | undefined> {
    const systemUser = getSystemUser();
    if (!systemUser) return undefined;
    const found = await loadLogAndSenderByToken(token, systemUser, provider);
    return found?.sender?.PreferenceCenterURL ?? undefined;
}

function isTestSendCorrelationData(raw: string | null | undefined): boolean {
    if (!raw) return false;
    try {
        const parsed = JSON.parse(raw) as unknown;
        return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed) && (parsed as Record<string, unknown>).TestSend === true);
    } catch {
        return false;
    }
}

async function defaultResolvePreviewPreferenceCenterData(
    senderId: string | null,
    provider?: IMetadataProvider,
): Promise<PreferenceCenterData> {
    const fallback: PreferenceCenterData = {
        Token: BuildCommsPreviewToken(senderId),
        Sender: { ID: '', Name: 'Communications', TemplateContext: {} },
        Preferences: [],
        CanUnsubscribeAll: true,
        PreviewMode: true,
    };
    const systemUser = getSystemUser();
    if (!systemUser) return fallback;

    const md = getCommsProvider(provider);
    let sender: MJCommunicationSenderEntity | null = null;
    if (senderId && IsValidUUID(senderId)) {
        const loaded = await md.GetEntityObject<MJCommunicationSenderEntity>('MJ: Communication Senders', systemUser);
        if (await loaded.Load(senderId)) {
            sender = loaded;
        }
    }

    const senderFilter = sender
        ? `(CommunicationSenderID='${EscapeSQLString(sender.ID)}' OR CommunicationSenderID IS NULL)`
        : 'CommunicationSenderID IS NULL';
    const prefRes = await RunView.FromMetadataProvider(md).RunView<MJCommunicationPreferenceEntity>(
        {
            EntityName: 'MJ: Communication Preferences',
            ExtraFilter: `Status='Active' AND IsUserVisible=1 AND ${senderFilter}`,
            OrderBy: 'DisplayOrder ASC, Name ASC',
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (!prefRes.Success) {
        throw new Error(prefRes.ErrorMessage || 'Failed to load communication preferences');
    }

    const customUrl = sender?.PreferenceCenterURL && isSafeHttpUrl(sender.PreferenceCenterURL)
        ? sender.PreferenceCenterURL
        : undefined;
    return {
        Token: BuildCommsPreviewToken(sender?.ID),
        Sender: {
            ID: sender?.ID ?? '',
            Name: sender?.Name ?? 'Communications',
            TemplateContext: parseTemplateContext(sender?.TemplateContext),
        },
        Preferences: prefRes.Results.map((pref) => ({
            ID: pref.ID,
            Name: pref.Name,
            Description: pref.Description,
            Category: pref.Category,
            MessageClass: pref.MessageClass,
            State: pref.DefaultState,
        })),
        CanUnsubscribeAll: true,
        PreviewMode: true,
        ...(customUrl ? { CustomPreferenceCenterURL: customUrl } : {}),
    };
}

async function defaultResolvePreferenceCenterData(token: string, provider?: IMetadataProvider): Promise<PreferenceCenterData | null> {
    const systemUser = getSystemUser();
    if (!systemUser) return null;

    const md = getCommsProvider(provider);
    const found = await loadLogAndSenderByToken(token, systemUser, md);
    if (!found) return null;

    const { log, sender } = found;
    const senderFilter = sender
        ? `(CommunicationSenderID='${EscapeSQLString(sender.ID)}' OR CommunicationSenderID IS NULL)`
        : 'CommunicationSenderID IS NULL';

    const rv = RunView.FromMetadataProvider(md);
    const prefRes = await rv.RunView<MJCommunicationPreferenceEntity>(
        {
            EntityName: 'MJ: Communication Preferences',
            ExtraFilter: `Status='Active' AND IsUserVisible=1 AND ${senderFilter}`,
            OrderBy: 'DisplayOrder ASC, Name ASC',
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (!prefRes.Success) {
        throw new Error(prefRes.ErrorMessage || 'Failed to load communication preferences');
    }
    const prefs = prefRes.Results;
    const principal = await resolvePrincipalFromLog(log, systemUser, md);

    let principalPrefs: MJCommunicationPrincipalPreferenceEntity[] = [];
    if (principal) {
        const recordClause = BuildPrincipalRecordIdSqlFilter('RecordID', principal.EntityID, principal.RecordID, md);
        const ppRes = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>(
            {
                EntityName: 'MJ: Communication Principal Preferences',
                ExtraFilter: `EntityID='${EscapeSQLString(principal.EntityID)}' AND ${recordClause}`,
                ResultType: 'entity_object',
            },
            systemUser,
        );
        if (!ppRes.Success) {
            throw new Error(ppRes.ErrorMessage || 'Failed to load principal preferences');
        }
        principalPrefs = ppRes.Results;
    }

    const prefMatchById = new UUIDMap<MJCommunicationPrincipalPreferenceEntity>();
    for (const pp of principalPrefs) {
        const matchesSender = Boolean(pp.CommunicationSenderID && sender && UUIDsEqual(pp.CommunicationSenderID, sender.ID));
        if (!pp.CommunicationSenderID || matchesSender) {
            const existing = prefMatchById.Get(pp.CommunicationPreferenceID);
            if (!existing || matchesSender) {
                prefMatchById.Set(pp.CommunicationPreferenceID, pp);
            }
        }
    }

    const suppClauses: string[] = [];
    if (log.CommunicationEndpointID) {
        suppClauses.push(`CommunicationEndpointID='${EscapeSQLString(log.CommunicationEndpointID)}'`);
    }
    if (principal) {
        const recordClause = BuildPrincipalRecordIdSqlFilter('RecordID', principal.EntityID, principal.RecordID, md);
        suppClauses.push(`(EntityID='${EscapeSQLString(principal.EntityID)}' AND ${recordClause})`);
    }
    let hasGlobalUnsubscribe = false;
    let latestUnsubscribeMs = 0;
    if (suppClauses.length > 0) {
        const suppRes = await rv.RunView<MJCommunicationSuppressionEntity>(
            {
                EntityName: 'MJ: Communication Suppressions',
                ExtraFilter: `Status='Active' AND Reason='User Unsubscribe' AND CommunicationPreferenceID IS NULL AND (${suppClauses.join(' OR ')})`,
                ResultType: 'entity_object',
            },
            systemUser,
        );
        if (!suppRes.Success) {
            throw new Error(suppRes.ErrorMessage || 'Failed to load communication suppressions');
        }
        for (const s of suppRes.Results) {
            if (!s.CommunicationSenderID || (sender && UUIDsEqual(s.CommunicationSenderID, sender.ID))) {
                hasGlobalUnsubscribe = true;
                const effMs = s.EffectiveAt ? s.EffectiveAt.getTime() : 0;
                if (effMs > latestUnsubscribeMs) latestUnsubscribeMs = effMs;
            }
        }
    }

    const items: PreferenceCenterItem[] = prefs.map((pref) => {
        const match = prefMatchById.Get(pref.ID);
        let state: MJCommunicationPrincipalPreferenceEntity['State'] = match ? match.State : pref.DefaultState;
        if (hasGlobalUnsubscribe) {
            const optedInAfterUnsub =
                match?.State === 'Opted In' &&
                match.ConsentAt &&
                match.ConsentAt.getTime() > latestUnsubscribeMs;
            if (!optedInAfterUnsub) {
                state = 'Opted Out';
            }
        }
        return {
            ID: pref.ID,
            Name: pref.Name,
            Description: pref.Description,
            Category: pref.Category,
            MessageClass: pref.MessageClass,
            State: state,
        };
    });

    const isPreviewLog = isTestSendCorrelationData(log.CorrelationData);
    const customUrl = isPreviewLog && sender?.PreferenceCenterURL && isSafeHttpUrl(sender.PreferenceCenterURL)
        ? sender.PreferenceCenterURL
        : undefined;
    return {
        Token: token,
        Sender: {
            ID: sender?.ID ?? '',
            Name: sender?.Name ?? 'Communications',
            TemplateContext: parseTemplateContext(sender?.TemplateContext),
        },
        Preferences: items,
        CanUnsubscribeAll: true,
        ...(isPreviewLog ? { PreviewMode: true } : {}),
        ...(customUrl ? { CustomPreferenceCenterURL: customUrl } : {}),
    };
}

async function upsertPrincipalPreferenceAndAudit(
    params: {
        EntityID: string;
        RecordID: string;
        PreferenceID: string;
        SenderID: string | null;
        State: 'Opted In' | 'Opted Out';
        LogID: string;
        IPAddress?: string;
        UserAgent?: string;
    },
    systemUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<Date> {
    const md = getCommsProvider(provider);
    const canonicalRecordId = NormalizePrincipalRecordID(params.EntityID, params.RecordID, md);
    const rv = RunView.FromMetadataProvider(md);
    const senderClause = params.SenderID
        ? `CommunicationSenderID='${EscapeSQLString(params.SenderID)}'`
        : 'CommunicationSenderID IS NULL';
    const recordClause = BuildPrincipalRecordIdSqlFilter('RecordID', params.EntityID, canonicalRecordId, md);
    const existingRes = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>(
        {
            EntityName: 'MJ: Communication Principal Preferences',
            ExtraFilter: `EntityID='${EscapeSQLString(params.EntityID)}' AND ${recordClause} AND CommunicationPreferenceID='${EscapeSQLString(params.PreferenceID)}' AND ${senderClause}`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser,
    );

    if (!existingRes.Success) {
        // Treating a failed read as "no row" would insert a duplicate choice next to the real one.
        throw new Error(existingRes.ErrorMessage || 'Failed to look up the existing principal preference');
    }
    const existing = existingRes.Results.length > 0 ? existingRes.Results[0] : null;
    const prevValue = existing ? JSON.stringify({ State: existing.State }) : null;
    const pp = existing ?? (await md.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>('MJ: Communication Principal Preferences', systemUser));

    if (!existing) {
        pp.EntityID = params.EntityID;
        pp.RecordID = canonicalRecordId;
        pp.CommunicationPreferenceID = params.PreferenceID;
        pp.CommunicationSenderID = params.SenderID;
    }
    const consentAt = new Date();
    pp.State = params.State;
    pp.ConsentSource = 'Preference Center';
    pp.ConsentAt = consentAt;
    pp.CommunicationLogID = params.LogID;
    pp.IPAddress = params.IPAddress ?? null;
    pp.UserAgent = params.UserAgent ?? null;
    if (!(await pp.Save())) {
        throw new Error(`Failed to save principal preference: ${pp.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }

    const audit = await md.GetEntityObject<MJCommunicationConsentAuditLogEntity>('MJ: Communication Consent Audit Logs', systemUser);
    audit.CommunicationPrincipalPreferenceID = pp.ID;
    audit.Action = existing ? 'Updated' : 'Created';
    audit.PreviousValue = prevValue;
    audit.NewValue = JSON.stringify({ State: pp.State });
    audit.Source = 'Preference Center';
    audit.CommunicationLogID = params.LogID;
    audit.IPAddress = params.IPAddress ?? null;
    audit.UserAgent = params.UserAgent ?? null;
    if (!(await audit.Save())) {
        throw new Error(`Failed to save consent audit log: ${audit.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return consentAt;
}

/**
 * A save the recipient should be told about (answered `Success: false` with the message), as
 * opposed to an infrastructure failure. Thrown inside the transaction so everything written so far
 * rolls back, then turned into a result outside it.
 */
class PreferenceSaveRefusedError extends Error {}

async function defaultSavePreferenceCenterChoices(
    input: SavePreferenceChoicesInput,
    provider?: IMetadataProvider,
    onPostResponse?: PostResponseScheduler,
): Promise<SavePreferenceChoicesResult> {
    const systemUser = getSystemUser();
    if (!systemUser) {
        return { Found: false, Success: false, UnsubscribedAll: false, Preferences: [] };
    }

    const md = getCommsProvider(provider);
    const data = await defaultResolvePreferenceCenterData(input.Token, md);
    if (!data) {
        return { Found: false, Success: false, UnsubscribedAll: false, Preferences: [] };
    }

    const found = await loadLogAndSenderByToken(input.Token, systemUser, md);
    if (!found) {
        return { Found: false, Success: false, UnsubscribedAll: false, Preferences: [] };
    }

    // Defense in depth: a log written by a test send never mutates real consent or suppressions.
    if (isTestSendCorrelationData(found.log.CorrelationData)) {
        return {
            Found: true,
            Success: true,
            PreviewMode: true,
            UnsubscribedAll: input.UnsubscribeAll,
            Preferences: applySimulatedPreferenceChoices(data.Preferences, input.UnsubscribeAll, input.Preferences),
        };
    }

    const principal = await resolvePrincipalFromLog(found.log, systemUser, md);
    if (!input.UnsubscribeAll && !principal) {
        return {
            Found: true,
            Success: false,
            UnsubscribedAll: false,
            Preferences: data.Preferences,
            ErrorMessage: 'Preferences could not be saved because this address does not map to a unique recipient profile. Use Unsubscribe All to suppress this address.',
        };
    }

    const bridgeEvents: ConsentChangeEvent[] = [];
    const context: PreferenceSaveContext = {
        Input: input,
        Data: data,
        Found: found,
        Principal: principal,
        SystemUser: systemUser,
        Provider: md,
        BridgeEvents: bridgeEvents,
    };
    try {
        // All-or-nothing: the suppression, every choice and every audit row commit together, so a
        // failure part-way never leaves the recipient half unsubscribed behind a 500.
        await RunInEntityTransaction(asTransactionalProvider(md), async () => {
            if (input.UnsubscribeAll) {
                await saveUnsubscribeAll(context);
            } else {
                await saveTopicChoices(context);
            }
        });
    } catch (ex) {
        if (ex instanceof PreferenceSaveRefusedError) {
            return { Found: true, Success: false, UnsubscribedAll: false, Preferences: data.Preferences, ErrorMessage: ex.message };
        }
        throw ex;
    }

    if (bridgeEvents.length > 0) {
        const notifyTask = () => safeNotifyConsentBridgesBatch(bridgeEvents, systemUser, md);
        if (onPostResponse) {
            onPostResponse(notifyTask);
        } else {
            await notifyTask();
        }
    }

    const updated = await defaultResolvePreferenceCenterData(input.Token, md);
    return {
        Found: true,
        Success: true,
        UnsubscribedAll: input.UnsubscribeAll,
        Preferences: updated?.Preferences ?? data.Preferences,
    };
}

/** Everything one preference-center save works from. */
interface PreferenceSaveContext {
    Input: SavePreferenceChoicesInput;
    Data: PreferenceCenterData;
    Found: { log: MJCommunicationLogEntity; sender: MJCommunicationSenderEntity | null };
    Principal: { EntityID: string; RecordID: string } | null;
    SystemUser: UserInfo;
    Provider: IMetadataProvider;
    BridgeEvents: ConsentChangeEvent[];
}

/** Unsubscribe All: a sender-scoped suppression (once) plus an opt-out of every offered topic. */
async function saveUnsubscribeAll(ctx: PreferenceSaveContext): Promise<void> {
    const { Found: found, Principal: principal, Provider: md, SystemUser: systemUser } = ctx;
    const senderId = found.sender?.ID ?? null;
    const unsubAt = new Date();
    if (!(await hasActiveUnsubscribeSuppression(ctx))) {
        const supp = await md.GetEntityObject<MJCommunicationSuppressionEntity>('MJ: Communication Suppressions', systemUser);
        supp.CommunicationEndpointID = found.log.CommunicationEndpointID;
        supp.EntityID = principal?.EntityID ?? null;
        supp.RecordID = principal ? NormalizePrincipalRecordID(principal.EntityID, principal.RecordID, md) : null;
        supp.CommunicationSenderID = senderId;
        supp.CommunicationPreferenceID = null;
        supp.Reason = 'User Unsubscribe';
        supp.Source = 'Preference Center';
        supp.Status = 'Active';
        supp.EffectiveAt = unsubAt;
        supp.CommunicationLogID = found.log.ID;
        if (!(await supp.Save())) {
            throw new PreferenceSaveRefusedError(supp.LatestResult?.CompleteMessage || 'Failed to save unsubscribe suppression');
        }
        await saveSuppressionAudit(ctx, supp.ID);
    }

    if (!principal) return;
    ctx.BridgeEvents.push({
        Principal: { EntityID: principal.EntityID, RecordID: principal.RecordID },
        PreferenceID: null,
        SenderID: senderId,
        State: 'Opted Out',
        ConsentAt: unsubAt,
        Source: 'Preference Center',
        CommunicationLogID: found.log.ID,
        IPAddress: ctx.Input.IPAddress ?? null,
        UserAgent: ctx.Input.UserAgent ?? null,
    });
    for (const pref of ctx.Data.Preferences) {
        const consentAt = await upsertPrincipalPreferenceAndAudit(
            {
                EntityID: principal.EntityID,
                RecordID: principal.RecordID,
                PreferenceID: pref.ID,
                SenderID: senderId,
                State: 'Opted Out',
                LogID: found.log.ID,
                IPAddress: ctx.Input.IPAddress,
                UserAgent: ctx.Input.UserAgent,
            },
            systemUser,
            md,
        );
        ctx.BridgeEvents.push({
            Principal: { EntityID: principal.EntityID, RecordID: principal.RecordID },
            PreferenceID: pref.ID,
            SenderID: senderId,
            State: 'Opted Out',
            ConsentAt: consentAt,
            Source: 'Preference Center',
            CommunicationLogID: found.log.ID,
            IPAddress: ctx.Input.IPAddress ?? null,
            UserAgent: ctx.Input.UserAgent ?? null,
        });
    }
}

async function hasActiveUnsubscribeSuppression(ctx: PreferenceSaveContext): Promise<boolean> {
    const endpointID = ctx.Found.log.CommunicationEndpointID;
    if (!endpointID) return false;
    const senderId = ctx.Found.sender?.ID ?? null;
    const senderFilter = senderId ? `CommunicationSenderID='${EscapeSQLString(senderId)}'` : 'CommunicationSenderID IS NULL';
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJCommunicationSuppressionEntity>(
        {
            EntityName: 'MJ: Communication Suppressions',
            ExtraFilter: `CommunicationEndpointID='${EscapeSQLString(endpointID)}' AND Status='Active' AND Reason='User Unsubscribe' AND CommunicationPreferenceID IS NULL AND ${senderFilter}`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        ctx.SystemUser,
    );
    if (!res.Success) {
        throw new Error(res.ErrorMessage || 'Failed checking existing unsubscribe suppression');
    }
    return res.Results.length > 0;
}

async function saveSuppressionAudit(ctx: PreferenceSaveContext, suppressionID: string): Promise<void> {
    const audit = await ctx.Provider.GetEntityObject<MJCommunicationConsentAuditLogEntity>('MJ: Communication Consent Audit Logs', ctx.SystemUser);
    audit.CommunicationSuppressionID = suppressionID;
    audit.CommunicationLogID = ctx.Found.log.ID;
    audit.Action = 'Created';
    audit.PreviousValue = null;
    audit.NewValue = JSON.stringify({ Reason: 'User Unsubscribe', UnsubscribeAll: true });
    audit.Source = 'Preference Center';
    audit.IPAddress = ctx.Input.IPAddress ?? null;
    audit.UserAgent = ctx.Input.UserAgent ?? null;
    if (!(await audit.Save())) {
        throw new Error(`Failed to save unsubscribe-all audit log: ${audit.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

/** Per-topic choices: writes only the visible topics whose state actually changes. */
async function saveTopicChoices(ctx: PreferenceSaveContext): Promise<void> {
    const principal = ctx.Principal;
    if (!principal || !ctx.Input.Preferences) return;
    const visibleIds = new Set(ctx.Data.Preferences.map((p) => p.ID.toLowerCase()));
    const currentByPrefId = new Map(ctx.Data.Preferences.map((p) => [p.ID.toLowerCase(), p.State]));
    for (const choice of ctx.Input.Preferences) {
        const key = choice.PreferenceID.toLowerCase();
        if (!visibleIds.has(key) || choice.State === currentByPrefId.get(key)) continue;
        const senderId = ctx.Found.sender?.ID ?? null;
        const consentAt = await upsertPrincipalPreferenceAndAudit(
            {
                EntityID: principal.EntityID,
                RecordID: principal.RecordID,
                PreferenceID: choice.PreferenceID,
                SenderID: senderId,
                State: choice.State,
                LogID: ctx.Found.log.ID,
                IPAddress: ctx.Input.IPAddress,
                UserAgent: ctx.Input.UserAgent,
            },
            ctx.SystemUser,
            ctx.Provider,
        );
        ctx.BridgeEvents.push({
            Principal: { EntityID: principal.EntityID, RecordID: principal.RecordID },
            PreferenceID: choice.PreferenceID,
            SenderID: senderId,
            State: choice.State,
            ConsentAt: consentAt,
            Source: 'Preference Center',
            CommunicationLogID: ctx.Found.log.ID,
            IPAddress: ctx.Input.IPAddress ?? null,
            UserAgent: ctx.Input.UserAgent ?? null,
        });
    }
}

async function defaultConfirmDoubleOptIn(
    input: ConfirmOptInInput,
    provider?: IMetadataProvider,
    onPostResponse?: PostResponseScheduler,
): Promise<ConfirmOptInResult> {
    const systemUser = getSystemUser();
    if (!systemUser) {
        return { Found: false, Confirmed: false };
    }

    const md = getCommsProvider(provider);
    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>(
        {
            EntityName: 'MJ: Communication Principal Preferences',
            ExtraFilter: `ConfirmationToken='${EscapeSQLString(input.Token)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (!res.Success) {
        throw new Error(res.ErrorMessage || 'Failed to look up the confirmation token');
    }
    if (res.Results.length === 0) {
        return { Found: false, Confirmed: false };
    }

    const pref = res.Results[0];
    // Single use: once confirmed, the link only reports that, and writes nothing more.
    if (pref.State === 'Opted In') {
        return { Found: true, Confirmed: true, AlreadyConfirmed: true, State: pref.State, ConfirmedAt: pref.ConfirmedAt?.toISOString() };
    }
    if (pref.State === 'Opted Out') {
        return { Found: true, Confirmed: false, State: pref.State, ErrorMessage: 'Cannot confirm an opted-out preference' };
    }
    if (IsConfirmationExpired(pref.ConsentAt, new Date())) {
        return { Found: true, Confirmed: false, Expired: true, State: pref.State, ErrorMessage: 'This confirmation link has expired' };
    }
    return confirmPendingPreference(pref, input, md, systemUser, onPostResponse);
}

/** Whether a pending opt-in recorded at `consentAt` is too old to confirm at `now`. */
export function IsConfirmationExpired(consentAt: Date | null | undefined, now: Date): boolean {
    if (!consentAt) return true;
    return now.getTime() - consentAt.getTime() > CONFIRMATION_TOKEN_TTL_MS;
}

/** Moves a Pending preference to Opted In and writes its audit row, atomically. */
async function confirmPendingPreference(
    pref: MJCommunicationPrincipalPreferenceEntity,
    input: ConfirmOptInInput,
    md: IMetadataProvider,
    systemUser: UserInfo,
    onPostResponse?: PostResponseScheduler,
): Promise<ConfirmOptInResult> {
    const prevValue = JSON.stringify({ State: pref.State, ConfirmedAt: pref.ConfirmedAt });
    const now = new Date();
    try {
        await RunInEntityTransaction(asTransactionalProvider(md), async () => {
            pref.State = 'Opted In';
            pref.ConfirmedAt = now;
            if (!(await pref.Save())) {
                throw new Error(pref.LatestResult?.CompleteMessage ?? 'Failed to save confirmation');
            }
            const audit = await md.GetEntityObject<MJCommunicationConsentAuditLogEntity>('MJ: Communication Consent Audit Logs', systemUser);
            audit.CommunicationPrincipalPreferenceID = pref.ID;
            audit.Action = 'Confirmed';
            audit.PreviousValue = prevValue;
            audit.NewValue = JSON.stringify({ State: 'Opted In', ConfirmedAt: now.toISOString() });
            audit.Source = 'Preference Center';
            audit.CommunicationLogID = pref.CommunicationLogID ?? null;
            audit.IPAddress = input.IPAddress ?? null;
            audit.UserAgent = input.UserAgent ?? null;
            if (!(await audit.Save())) {
                throw new Error(`Failed to save confirmation audit log: ${audit.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        });
    } catch (ex) {
        // The entity object may still say Opted In although nothing committed; this result is all
        // the caller sees of it.
        return { Found: true, Confirmed: false, ErrorMessage: ex instanceof Error ? ex.message : String(ex) };
    }
    const confirmEvent: ConsentChangeEvent = {
        Principal: {
            EntityID: pref.EntityID,
            RecordID: NormalizePrincipalRecordID(pref.EntityID, pref.RecordID, md),
        },
        PreferenceID: pref.CommunicationPreferenceID,
        SenderID: pref.CommunicationSenderID ?? null,
        State: 'Opted In',
        OptInMethod: 'Double',
        ConsentAt: now,
        Source: 'Preference Center',
        CommunicationLogID: pref.CommunicationLogID ?? null,
        IPAddress: input.IPAddress ?? null,
        UserAgent: input.UserAgent ?? null,
    };
    const notifyTask = () => safeNotifyConsentBridgesBatch([confirmEvent], systemUser, md);
    if (onPostResponse) {
        onPostResponse(notifyTask);
    } else {
        await notifyTask();
    }
    return { Found: true, Confirmed: true, State: 'Opted In', ConfirmedAt: now.toISOString() };
}

/**
 * Notifies ClassFactory-registered consent bridges in a single batched pass after a committed
 * preference or confirmation write. Runs after the HTTP response finishes so slow or hung bridges
 * never stall public consent routes; bridge errors are logged and never propagate.
 */
async function safeNotifyConsentBridgesBatch(
    events: ReadonlyArray<ConsentChangeEvent>,
    systemUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    try {
        await NotifyConsentBridgesBatch(events, systemUser, provider);
    } catch (ex) {
        LogError(`[CommsWebhook] NotifyConsentBridgesBatch failed: ${ex instanceof Error ? ex.message : String(ex)}`);
    }
}

let cachedElementBundlePath: string | null | undefined;
function resolvePreferenceElementBundlePath(): string | null {
    if (cachedElementBundlePath !== undefined) {
        return cachedElementBundlePath;
    }
    try {
        const req = createRequire(import.meta.url);
        const candidate = req.resolve('@memberjunction/ng-communications/dist/element/main.js');
        cachedElementBundlePath = fs.existsSync(candidate) ? candidate : null;
    } catch {
        cachedElementBundlePath = null;
    }
    return cachedElementBundlePath;
}
