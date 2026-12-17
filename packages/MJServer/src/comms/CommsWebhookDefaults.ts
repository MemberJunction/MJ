/**
 * @fileoverview Shared import-safe defaults for communication webhook verification and activity publishing.
 *
 * Kept free of `config.ts` / `apiRoot.ts` imports so both {@link CommsWebhookRouterCore} and
 * `CommsWebhookHandler` share the exact same cached `CredentialEngine` SendGrid key lookup and
 * `WorkQueueEngine` (`comms.activity`) publisher without circular module dependencies or eager
 * `mj.config.cjs` database validation.
 *
 * @module @memberjunction/server/comms/CommsWebhookDefaults
 */
import type { UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity } from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { WorkQueueEngine } from '@memberjunction/work-queue-engine';

/** Work-queue topic the public `/comms` routes publish activity onto. */
export const COMMS_ACTIVITY_TOPIC = 'comms.activity';

/** How long a resolved webhook verification key is reused before the credential is read again. */
export const WEBHOOK_KEY_CACHE_TTL_MS = 5 * 60_000;
/** Most credentials whose verification key is held in memory at once. */
const WEBHOOK_KEY_CACHE_MAX_ENTRIES = 256;

/**
 * Payload of one `comms.activity` work item. A `sendgrid-webhook` item carries the raw webhook
 * batch; the other sources carry one first-party event identified by token.
 */
export interface CommsActivityWorkPayload {
    [key: string]: string | number | boolean | null | Record<string, string> | undefined;
    /** Which route produced the item. */
    Source: 'sendgrid-webhook' | 'provider-webhook' | 'unsubscribe' | 'open-pixel' | 'click-redirect';
    /** Normalized provider slug for webhook items (for example `'sendgrid'`, `'postmark'`, `'twilio'`). */
    ProviderKey?: string;
    /** ISO 8601 time the request was received. */
    OccurredAt: string;
    /**
     * `MJ: Credentials` ID from the webhook URL, used by the worker to load the verification key
     * again.
     */
    CredentialID?: string;
    /**
     * The webhook's JSON array as received, or one chunk of it when the batch was larger than the
     * queue payload limit.
     */
    RawBody?: string;
    /**
     * `true` for a chunk of a split batch. The signature covered the whole body and was verified
     * before splitting, so the worker does not verify it again.
     */
    SignatureVerifiedAtIngress?: boolean;
    /**
     * The webhook request's headers, including the signature and timestamp the worker re-verifies.
     */
    Headers?: Record<string, string>;
    /** The event for a first-party item. */
    EventType?: 'Opened' | 'Clicked' | 'Unsubscribed';
    /** The log's `TrackingToken`, for opens and clicks. */
    TrackingToken?: string;
    /** The log's `UnsubscribeToken`, for unsubscribes. */
    UnsubscribeToken?: string;
    /** The link that was clicked. */
    TargetURL?: string;
    /** Client IP address of the request. */
    IPAddress?: string;
    /** Client user agent of the request. */
    UserAgent?: string;
}

/** A credential-ID -> key lookup with a cache that can be cleared. */
export type CachedWebhookKeyResolver = ((credentialId?: string) => Promise<string | undefined>) & {
    /** Drops every cached key. */
    Clear(): void;
};

/** One cached verification-key lookup. `Key` is `undefined` for a credential that holds no key. */
interface CachedWebhookKey {
    Key: string | undefined;
    ExpiresAtMs: number;
}

/**
 * Wraps a credential-ID -> key lookup in a bounded, time-limited cache. Only lookups by credential
 * ID are cached (the environment-variable fallback is a free read); a lookup that throws is not.
 * Unknown credential IDs are not cached either, so random IDs cannot fill the cache.
 *
 * @param resolve - The uncached lookup.
 * @param isKnownCredential - Whether the ID names an existing credential (an in-memory check).
 * @param nowMs - Clock override for tests.
 */
export function CreateCachedWebhookKeyResolver(
    resolve: (credentialId?: string) => Promise<string | undefined>,
    isKnownCredential: (credentialId: string) => boolean,
    nowMs: () => number = () => Date.now(),
): CachedWebhookKeyResolver {
    const cache = new Map<string, CachedWebhookKey>();
    const lookup = async (credentialId?: string): Promise<string | undefined> => {
        if (!credentialId) {
            return resolve(credentialId);
        }
        const cacheKey = credentialId.toLowerCase();
        const hit = cache.get(cacheKey);
        if (hit && hit.ExpiresAtMs > nowMs()) {
            return hit.Key;
        }
        const key = await resolve(credentialId);
        if (key !== undefined || isKnownCredential(credentialId)) {
            cache.delete(cacheKey);
            cache.set(cacheKey, { Key: key, ExpiresAtMs: nowMs() + WEBHOOK_KEY_CACHE_TTL_MS });
            evictOldestWebhookKeys(cache);
        }
        return key;
    };
    return Object.assign(lookup, { Clear: () => cache.clear() });
}

const defaultWebhookKeyResolver = CreateCachedWebhookKeyResolver(defaultResolveWebhookKey, isKnownCredentialId);

/**
 * Loads the SendGrid Event Webhook public key: from the named credential's `webhookVerificationKey`
 * (or `verificationKey` / `publicKey`) value, or from `COMMUNICATION_VENDOR_WEBHOOK_KEY__SENDGRID`
 * when no credential ID is given. Returns `undefined` when the credential is missing or is not a
 * SendGrid credential.
 *
 * A credential's key is cached in memory for {@link WEBHOOK_KEY_CACHE_TTL_MS}, shared by the
 * webhook router and the `comms.activity` worker, so a burst of webhook batches reads (and audits)
 * the credential once rather than once per request.
 */
export async function ResolveSendGridWebhookVerificationKey(credentialId?: string): Promise<string | undefined> {
    return defaultWebhookKeyResolver(credentialId);
}

/**
 * Drops every cached webhook verification key, so the next request reads its credential again.
 * Call after rotating a SendGrid verification key to make the new one take effect immediately.
 */
export function ClearSendGridWebhookKeyCache(): void {
    defaultWebhookKeyResolver.Clear();
}

/** Publishes a single activity payload onto the `comms.activity` WorkQueue topic. */
export async function PublishCommsActivityPayload(payload: CommsActivityWorkPayload): Promise<void> {
    await PublishCommsActivityPayloads([payload]);
}

/** Publishes activity payloads onto the `comms.activity` WorkQueue topic in one batch. Throws if any item is rejected. */
export async function PublishCommsActivityPayloads(payloads: CommsActivityWorkPayload[]): Promise<void> {
    if (WorkQueueEngine.Instance.Topics.length === 0) {
        const systemUser = getSystemUser();
        if (systemUser) {
            await WorkQueueEngine.Instance.Config(false, systemUser);
        }
    }
    const results = await WorkQueueEngine.Instance.Publish(
        COMMS_ACTIVITY_TOPIC,
        payloads.map((payload) => ({ Payload: payload })),
    );
    const rejected = results.filter((r) => r.Status === 'Rejected');
    if (rejected.length > 0) {
        const first = rejected[0];
        throw new Error(
            `WorkQueue publish rejected ${rejected.length} of ${payloads.length} (${first.Error?.Code ?? 'Unknown'}): ${first.Error?.Message ?? ''}`,
        );
    }
}

function evictOldestWebhookKeys(cache: Map<string, CachedWebhookKey>): void {
    while (cache.size > WEBHOOK_KEY_CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next();
        if (oldest.done) return;
        cache.delete(oldest.value);
    }
}

function lookupCredentialById(credentialId: string): MJCredentialEntity | undefined {
    const engine = CredentialEngine.Instance;
    if (typeof engine.getCredentialById === 'function') {
        return engine.getCredentialById(credentialId);
    }
    return engine.GetCredentialById(credentialId);
}

function isKnownCredentialId(credentialId: string): boolean {
    return Boolean(lookupCredentialById(credentialId));
}

async function defaultResolveWebhookKey(credentialId?: string): Promise<string | undefined> {
    if (credentialId) {
        const systemUser = getSystemUser();
        if (!systemUser) {
            return undefined;
        }
        await CredentialEngine.Instance.Config(false, systemUser);
        const cred = lookupCredentialById(credentialId);
        if (!cred || cred.IsActive === false) {
            return undefined;
        }
        const typeOrName = `${cred.CredentialType ?? ''} ${cred.Name ?? ''}`.toLowerCase();
        if (!typeOrName.includes('sendgrid')) {
            return undefined;
        }
        const resolved = await CredentialEngine.Instance.GetCredential<{
            webhookVerificationKey?: string;
            verificationKey?: string;
            publicKey?: string;
        }>(cred.Name, { credentialId: cred.ID, contextUser: systemUser, subsystem: 'CommsWebhook' });
        return resolved.values.webhookVerificationKey ?? resolved.values.verificationKey ?? resolved.values.publicKey;
    }
    return process.env.COMMUNICATION_VENDOR_WEBHOOK_KEY__SENDGRID;
}

function getSystemUser(): UserInfo | null {
    try {
        return UserCache.Instance.GetSystemUser() ?? null;
    } catch {
        return null;
    }
}
