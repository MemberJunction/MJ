/**
 * @fileoverview Public unauthenticated fail-closed inbound communication ingress route:
 *   `POST /comms/inbound/:providerKey/:credentialId`
 *
 * Mounted BEFORE the unified auth middleware at `ApiRoute('/comms/inbound')`.
 *
 * Security invariants (§6.3):
 * 1. Hands the raw request to the resolved MJ Comms provider's `ParseNotification`.
 * 2. Strictly REFUSES (`401 Unauthorized`) any unauthenticated request:
 *    - Twilio, Telnyx, SignalWire: require `parseResult.SignatureValid === true` — no shared-secret
 *      fallback (refuses even though their `ParseNotification` returns the parsed message when the
 *      signature fails). Telnyx/SignalWire (like Postmark) verify only with the route's own credential,
 *      never a global env-var key.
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
    InboundBinaryAttachment,
    IsSmsCarrierProviderKey,
    ParseNotificationResult,
    ProviderCredentialsBase,
    StoredInboundAttachmentRef,
    WebhookNotificationInput,
} from '@memberjunction/communication-types';
import { FileStorageEngine } from '@memberjunction/storage';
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

// Maximum inbound webhook body size for JSON and SMS/form-urlencoded routes (5 MiB).
const DEFAULT_INBOUND_BODY_LIMIT = '5mb';
// Maximum inbound webhook body size scoped strictly to email multipart/form-data routes (25 MiB).
const EMAIL_MULTIPART_INBOUND_BODY_LIMIT = '25mb';
// Maximum number of binary attachments persisted per inbound email.
const MAX_INBOUND_ATTACHMENT_COUNT = 20; // bounds per-email file storage writes and payload fan-out
// Maximum single binary attachment size accepted at inbound ingress (15 MiB).
const MAX_INBOUND_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MiB per-file cap within 25 MiB email multipart limit
// Maximum combined binary attachment bytes persisted across one inbound email (20 MiB).
const MAX_INBOUND_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MiB total attachment payload ceiling per email
// Maximum sanitized filename length stored for inbound attachments.
const MAX_INBOUND_ATTACHMENT_FILENAME_LENGTH = 255; // standard POSIX/NTFS/MIME filename limit

const SAFE_MIME_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,127}$/;

const BLOCKED_INBOUND_ATTACHMENT_EXTENSIONS: ReadonlySet<string> = new Set([
    '.exe', '.bat', '.cmd', '.com', '.msi', '.msp', '.scr', '.pif',
    '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.ps1', '.sh',
    '.dll', '.cpl', '.hta', '.jar', '.reg',
]);

const BLOCKED_INBOUND_ATTACHMENT_MIMES: ReadonlySet<string> = new Set([
    'application/x-msdownload', 'application/x-msdos-program', 'application/x-executable',
    'application/x-dosexec', 'application/x-msi', 'application/x-sh', 'application/x-shellscript',
    'application/x-bat', 'application/x-csh', 'application/x-httpd-php', 'application/java-archive',
]);

const ACTIVE_WEB_ATTACHMENT_EXTENSIONS: ReadonlySet<string> = new Set([
    '.html', '.htm', '.xhtml', '.svg', '.svgz',
]);

const ACTIVE_WEB_ATTACHMENT_MIMES: ReadonlySet<string> = new Set([
    'text/html', 'application/xhtml+xml', 'image/svg+xml',
]);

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
    /**
     * Optional attachment storage override (used in unit tests). Defaults to uploading valid
     * binary attachments into `FileStorageEngine` and returning opaque `MJ: Files` refs.
     */
    PersistInboundAttachment?: (
        attachment: InboundBinaryAttachment,
        context: { ProviderKey: string; CredentialID: string; SafeFileName: string; SafeContentType: string; Sha256Hex: string }
    ) => Promise<{ FileID: string | null; ErrorMessage?: string }>;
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
/**
 * Pre-parse HTTP header authentication check for providers whose webhook authentication
 * lives strictly in HTTP headers (SendGrid Inbound Parse Basic/Bearer/header secret, Gmail Pub/Sub).
 *
 * Running this BEFORE buffering or parsing 25 MiB multipart payloads prevents unauthenticated
 * parsing DoS and memory amplification attacks.
 */
export function VerifyPreParseHeaderAuthentication(
    ctx: ResolvedInboundIngressContext,
    headers: Record<string, string>
): { Checked: boolean; Authenticated: boolean; Reason: string } {
    const key = ctx.ProviderKey.trim().toLowerCase();
    const contentType = (headers['content-type'] ?? '').toLowerCase();
    const isSendGridInboundParse = key === 'sendgrid' && !contentType.includes('application/json');
    const isGmail = key === 'gmail';

    if (!isSendGridInboundParse && !isGmail) {
        return { Checked: false, Authenticated: false, Reason: 'Provider requires body or signature verification.' };
    }

    const expectedHashes = collectExpectedSecretHashes(ctx);
    const presented = extractPresentedSharedSecrets(headers);
    if (expectedHashes.length === 0) {
        return {
            Checked: true,
            Authenticated: false,
            Reason: isSendGridInboundParse
                ? 'SendGrid Inbound Parse requires a configured shared secret or subscription ClientStateHash.'
                : 'Gmail Pub/Sub ingress requires a configured verification token or ClientStateHash.',
        };
    }
    if (presented.some((secret) => matchesAnyExpectedHash(secret, expectedHashes))) {
        return {
            Checked: true,
            Authenticated: true,
            Reason: isSendGridInboundParse
                ? 'SendGrid Inbound Parse shared secret verified pre-parse.'
                : 'Gmail Pub/Sub verification token matched pre-parse.',
        };
    }
    return {
        Checked: true,
        Authenticated: false,
        Reason: isSendGridInboundParse
            ? 'Missing or invalid SendGrid Inbound Parse shared secret.'
            : 'Missing or invalid Gmail Pub/Sub verification token.',
    };
}

function isEmailMultipartRequest(providerKey: string, contentType: string): boolean {
    return providerKey === 'sendgrid' && contentType.toLowerCase().includes('multipart/form-data');
}

function sanitizeInboundAttachmentFilename(rawName: string): string {
    const cleaned = rawName
        .replace(/[/\\]+/g, '_')
        .replace(/^\.+/, '')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .trim();
    if (!cleaned) {
        return 'attachment.bin';
    }
    return cleaned.slice(0, MAX_INBOUND_ATTACHMENT_FILENAME_LENGTH);
}

function extractLowerExtension(fileName: string): string {
    const dotIdx = fileName.lastIndexOf('.');
    return dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : '';
}

function normalizeInboundAttachmentMime(rawContentType: string, safeFileName: string): string {
    const baseMime = rawContentType.split(';')[0].trim().toLowerCase();
    const ext = extractLowerExtension(safeFileName);
    // Force active web markup (HTML/SVG) to application/octet-stream so attachments never auto-render/execute.
    if (ACTIVE_WEB_ATTACHMENT_MIMES.has(baseMime) || ACTIVE_WEB_ATTACHMENT_EXTENSIONS.has(ext)) {
        return 'application/octet-stream';
    }
    return SAFE_MIME_TYPE_RE.test(baseMime) ? baseMime : 'application/octet-stream';
}

async function defaultPersistInboundAttachment(
    attachment: InboundBinaryAttachment,
    context: { ProviderKey: string; CredentialID: string; SafeFileName: string; SafeContentType: string; Sha256Hex: string }
): Promise<{ FileID: string | null; ErrorMessage?: string }> {
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return { FileID: null, ErrorMessage: 'System user unavailable for inbound attachment storage.' };
    }
    try {
        await FileStorageEngine.Instance.Config(false, systemUser);
        if (!FileStorageEngine.Instance.HasStorageAccounts) {
            return { FileID: null, ErrorMessage: 'No file storage accounts configured.' };
        }
        const datePrefix = new Date().toISOString().slice(0, 10);
        const uploaded = await FileStorageEngine.Instance.UploadFile({
            content: Buffer.from(
                attachment.ContentBytes.buffer,
                attachment.ContentBytes.byteOffset,
                attachment.ContentBytes.byteLength
            ),
            fileName: context.SafeFileName,
            mimeType: context.SafeContentType,
            contextUser: systemUser,
            pathPrefix: `comms-inbound/${context.ProviderKey}/${datePrefix}/${crypto.randomUUID()}`,
        });
        return { FileID: uploaded.FileID };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`[CommsInbound] Failed to persist inbound attachment '${context.SafeFileName}': ${msg}`);
        return { FileID: null, ErrorMessage: msg };
    }
}

async function persistNotificationBinaryAttachments(
    notifications: ParseNotificationResult['Notifications'],
    providerKey: string,
    credentialId: string,
    persistFn: NonNullable<CommsInboundHandlerOptions['PersistInboundAttachment']>
): Promise<{ Success: boolean; ErrorMessage?: string }> {
    for (const notification of notifications) {
        const binaries = notification.BinaryAttachments;
        if (!Array.isArray(binaries) || binaries.length === 0) {
            continue;
        }

        const storedRefs: StoredInboundAttachmentRef[] = [];
        let runningTotalBytes = 0;

        for (let idx = 0; idx < binaries.length; idx++) {
            const att = binaries[idx];
            const safeFileName = sanitizeInboundAttachmentFilename(att.FileName);
            const rawMime = att.ContentType.split(';')[0].trim().toLowerCase();
            const ext = extractLowerExtension(safeFileName);
            const sizeBytes = att.ContentBytes.byteLength;
            const sha256Hex = crypto.createHash('sha256').update(att.ContentBytes).digest('hex');
            const safeContentType = normalizeInboundAttachmentMime(att.ContentType, safeFileName);

            let blockedReason: string | null = null;
            if (idx >= MAX_INBOUND_ATTACHMENT_COUNT) {
                blockedReason = `Attachment count limit (${MAX_INBOUND_ATTACHMENT_COUNT}) exceeded.`;
            } else if (BLOCKED_INBOUND_ATTACHMENT_EXTENSIONS.has(ext) || BLOCKED_INBOUND_ATTACHMENT_MIMES.has(rawMime)) {
                blockedReason = `Blocked executable or active script attachment type (${ext || rawMime}).`;
            } else if (sizeBytes > MAX_INBOUND_ATTACHMENT_BYTES) {
                blockedReason = `Attachment exceeds per-file limit (${MAX_INBOUND_ATTACHMENT_BYTES} bytes).`;
            } else if (runningTotalBytes + sizeBytes > MAX_INBOUND_TOTAL_ATTACHMENT_BYTES) {
                blockedReason = `Combined attachments exceed per-message limit (${MAX_INBOUND_TOTAL_ATTACHMENT_BYTES} bytes).`;
            }

            if (blockedReason) {
                storedRefs.push({
                    FileID: null,
                    FileName: safeFileName,
                    ContentType: safeContentType,
                    SizeBytes: sizeBytes,
                    Sha256Hex: sha256Hex,
                    ...(att.ContentID ? { ContentID: att.ContentID } : {}),
                    Blocked: true,
                    BlockedReason: blockedReason,
                });
                continue;
            }

            runningTotalBytes += sizeBytes;
            let uploadRes: { FileID: string | null; ErrorMessage?: string };
            try {
                uploadRes = await persistFn(att, {
                    ProviderKey: providerKey,
                    CredentialID: credentialId,
                    SafeFileName: safeFileName,
                    SafeContentType: safeContentType,
                    Sha256Hex: sha256Hex,
                });
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                return {
                    Success: false,
                    ErrorMessage: `Failed to persist inbound attachment '${safeFileName}': ${msg}`,
                };
            }

            // Fail closed (503 retryable) whenever durable persistence fails or storage is unconfigured.
            if (uploadRes.FileID === null) {
                return {
                    Success: false,
                    ErrorMessage:
                        uploadRes.ErrorMessage ?? `Failed to persist inbound attachment '${safeFileName}'.`,
                };
            }

            storedRefs.push({
                FileID: uploadRes.FileID,
                FileName: safeFileName,
                ContentType: safeContentType,
                SizeBytes: sizeBytes,
                Sha256Hex: sha256Hex,
                ...(att.ContentID ? { ContentID: att.ContentID } : {}),
                ...(uploadRes.FileID === null && uploadRes.ErrorMessage
                    ? { BlockedReason: uploadRes.ErrorMessage }
                    : {}),
            });
        }

        notification.StoredAttachments = storedRefs;
        // Strip raw binary buffers only after durable storage succeeds so WorkQueue stays binary-free.
        delete notification.BinaryAttachments;
    }
    return { Success: true };
}

/**
 * Providers whose inbound webhooks are authenticated by their own cryptographic signature ONLY (provider key → the
 * proof, for log reasons). They never fall back to a shared secret / subscription ClientStateHash.
 */
const SIGNATURE_ONLY_PROVIDERS: ReadonlyMap<string, string> = new Map([
    ['twilio', 'Twilio X-Twilio-Signature'],
    ['telnyx', 'Telnyx Ed25519 webhook signature'],
    ['signalwire', 'SignalWire webhook signature'],
]);

/**
 * Providers whose verification key/secret must come from the route's own credential, never from a global environment
 * variable: otherwise a credential without the key (or one that failed to decrypt) would verify webhooks signed for the
 * server-wide account and route them into this credential's subscriptions.
 */
const CREDENTIAL_SCOPED_VERIFICATION_PROVIDERS: ReadonlySet<string> = new Set(['postmark', 'telnyx', 'signalwire']);

export function VerifyInboundNotificationAuthentication(
    ctx: ResolvedInboundIngressContext,
    parseResult: ParseNotificationResult,
    headers: Record<string, string>
): { Authenticated: boolean; Reason: string } {
    const key = ctx.ProviderKey.trim().toLowerCase();
    const expectedHashes = collectExpectedSecretHashes(ctx);

    const signatureOnly = SIGNATURE_ONLY_PROVIDERS.get(key);
    if (signatureOnly) {
        // Carriers that sign every webhook cryptographically: the signature (and, for Telnyx, its replay window) is the
        // only accepted proof. No shared-secret / ClientStateHash fallback, which would bypass both.
        if (parseResult.SignatureValid === true) {
            return { Authenticated: true, Reason: `${signatureOnly} verified.` };
        }
        return { Authenticated: false, Reason: `Invalid, stale or missing ${signatureOnly}.` };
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
    // No subscription says which channel this is: SMS carriers (Twilio, Telnyx, SignalWire, …) are SMS, the rest email.
    if (IsSmsCarrierProviderKey(providerKey)) {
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
    const persistAttachment = options.PersistInboundAttachment ?? defaultPersistInboundAttachment;

    const defaultBodyParser = BodyParser.raw({ type: '*/*', limit: DEFAULT_INBOUND_BODY_LIMIT });
    const emailMultipartBodyParser = BodyParser.raw({ type: '*/*', limit: EMAIL_MULTIPART_INBOUND_BODY_LIMIT });

    if (options.RateLimit) {
        router.use(CreateRouteRateLimiter('commsWebhooks', options.RateLimit));
    }

    const resolveAndPreAuthMiddleware: express.RequestHandler = (req, res, next) => {
        void (async () => {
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

            const headers = normalizeHeaders(req.headers);
            const preAuth = VerifyPreParseHeaderAuthentication(ctx, headers);
            if (preAuth.Checked && !preAuth.Authenticated) {
                LogError(
                    `[CommsInbound] Refused unauthenticated inbound request pre-parse for '${providerKey}/${credentialId}': ${preAuth.Reason}`
                );
                res.status(401).json({ error: 'Unauthorized inbound communication webhook.' });
                return;
            }

            res.locals['commsInboundContext'] = ctx;
            res.locals['commsInboundHeaders'] = headers;
            res.locals['commsInboundProviderKey'] = providerKey;
            res.locals['commsInboundCredentialId'] = credentialId;
            next();
        })().catch((err) => {
            LogError(
                `[CommsInbound] Unhandled error in inbound pre-auth middleware: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            if (!res.headersSent) {
                res.status(500).json({ error: 'Internal server error handling inbound notification.' });
            }
        });
    };

    const scopedRawBodyParser: express.RequestHandler = (req, res, next) => {
        const providerKey = String(res.locals['commsInboundProviderKey'] ?? '');
        const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '';
        if (isEmailMultipartRequest(providerKey, contentType)) {
            emailMultipartBodyParser(req, res, next);
            return;
        }
        defaultBodyParser(req, res, next);
    };

    const handleInboundRequest = async (req: express.Request, res: express.Response): Promise<void> => {
        const ctx = res.locals['commsInboundContext'] as ResolvedInboundIngressContext | undefined;
        const headers = (res.locals['commsInboundHeaders'] as Record<string, string> | undefined) ?? normalizeHeaders(req.headers);
        const providerKey = String(res.locals['commsInboundProviderKey'] ?? req.params['providerKey'] ?? '').trim().toLowerCase();
        const credentialId = String(res.locals['commsInboundCredentialId'] ?? req.params['credentialId'] ?? '').trim();

        if (!ctx) {
            res.status(404).json({ error: 'Inbound provider or credential configuration not found.' });
            return;
        }

        const isMultipart = (headers['content-type'] ?? '').toLowerCase().includes('multipart/form-data');
        const rawBodyBuffer = Buffer.isBuffer(req.body) ? req.body : undefined;
        // Never coerce binary multipart/form-data buffers through UTF-8 (corrupts binary attachments).
        const rawBody = isMultipart
            ? typeof req.body === 'string'
                ? req.body
                : ''
            : Buffer.isBuffer(req.body)
              ? req.body.toString('utf8')
              : typeof req.body === 'string'
                ? req.body
                : '';
        const queryParams = normalizeQueryParams(req.query);

        const webhookInput: WebhookNotificationInput = {
            RawBody: rawBody,
            ...(rawBodyBuffer ? { RawBodyBuffer: rawBodyBuffer } : {}),
            Headers: headers,
            QueryParams: queryParams,
            RequestUrl: resolveRequestUrl(req),
        };

        // Disable global env-var verification-key fallback (Postmark webhook secret, TELNYX_PUBLIC_KEY,
        // SIGNALWIRE_SIGNING_KEY) so a per-credential route is only ever verified with its own credential.
        const parseCredentials =
            CREDENTIAL_SCOPED_VERIFICATION_PROVIDERS.has(providerKey)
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
        // documented specification requires an unauthenticated validation token echo (Microsoft Graph).
        if (
            parseResult.Handshake &&
            PRE_AUTH_HANDSHAKE_PROVIDER_KEYS.has(providerKey) &&
            (!parseResult.Notifications || parseResult.Notifications.length === 0)
        ) {
            const responseBody = parseResult.Handshake.ResponseBody ?? '';
            if (responseBody.length > MAX_HANDSHAKE_TOKEN_LENGTH) {
                res.status(400).json({ error: 'Validation handshake token exceeds maximum length.' });
                return;
            }
            res.status(parseResult.Handshake.ResponseStatus ?? 200)
                .set('Content-Type', 'text/plain; charset=utf-8')
                .set('Cache-Control', 'no-store')
                .send(responseBody);
            return;
        }

        // Defense-in-depth fail-closed authentication check covering all providers (including Twilio HMAC,
        // SendGrid Event Webhook ECDSA, Postmark, and Microsoft Graph ClientState).
        const authResult = VerifyInboundNotificationAuthentication(ctx, parseResult, headers);
        if (!authResult.Authenticated) {
            LogError(
                `[CommsInbound] Refused unauthenticated inbound request for '${providerKey}/${credentialId}': ${authResult.Reason}`
            );
            res.status(401).json({ error: 'Unauthorized inbound communication webhook.' });
            return;
        }

        const receivedAtISO = new Date().toISOString();
        const messageNotifications = (parseResult.Notifications ?? []).filter((n) => n.Kind === 'message');

        // Persist binary attachments to MJ File Storage and replace inline buffers with opaque refs
        // BEFORE enqueuing onto WorkQueue.
        if (messageNotifications.length > 0) {
            const storageRes = await persistNotificationBinaryAttachments(
                messageNotifications,
                providerKey,
                credentialId,
                persistAttachment
            );
            if (!storageRes.Success) {
                LogError(
                    `[CommsInbound] Attachment storage failed for '${providerKey}/${credentialId}': ${storageRes.ErrorMessage ?? 'unknown error'}`
                );
                res.status(503).json({ error: 'Unable to persist inbound attachment; retry later.' });
                return;
            }
        }

        const matchSubscriptionForNotification = (
            notification: NonNullable<ParseNotificationResult['Notifications']>[number]
        ): InboundIngressSubscription | null => {
            if (ctx.Subscriptions.length === 0) {
                return null;
            }
            if (notification.SubscriptionID) {
                const bySubId = ctx.Subscriptions.find(
                    (s) => s.ProviderSubscriptionID === notification.SubscriptionID
                );
                if (bySubId) return bySubId;
            }
            if (notification.ClientState) {
                const hash = ComputeClientStateHash(notification.ClientState);
                const byState = ctx.Subscriptions.find(
                    (s) => s.ClientStateHash && timingSafeHexOrUtf8Equal(s.ClientStateHash, hash)
                );
                if (byState) return byState;
            }
            const candidateAddr = (notification.Identifier ?? notification.Message?.To ?? '').trim().toLowerCase();
            if (candidateAddr) {
                const byAddr = ctx.Subscriptions.find(
                    (s) => s.AddressOrMailbox && s.AddressOrMailbox.trim().toLowerCase() === candidateAddr
                );
                if (byAddr) return byAddr;
            }
            return ctx.Subscriptions[0] ?? null;
        };

        const workItems: CommsInboundWorkPayload[] = messageNotifications.map((notification) => {
            const matchedSub = matchSubscriptionForNotification(notification);
            const { Channel, BaseMessageTypeID } = inferChannelFromProviderAndSubscription(
                providerKey,
                matchedSub?.BaseMessageTypeID
            );
            return {
                ProviderKey: providerKey,
                CommunicationProviderID: ctx.CommunicationProviderID,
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
        resolveAndPreAuthMiddleware,
        scopedRawBodyParser,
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

    router.get('/:providerKey/:credentialId', resolveAndPreAuthMiddleware, (req, res) => {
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
