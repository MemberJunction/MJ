import {
    BaseCommunicationProvider,
    BaseMessageResult,
    CreateDraftParams,
    CreateDraftResult,
    CreateSubscriptionParams,
    DeleteSubscriptionParams,
    FetchWithRetryAfter,
    ForwardMessageParams,
    ForwardMessageResult,
    GetMessageMessage,
    GetMessagesParams,
    GetMessagesResult,
    MaskPhoneNumber,
    MessageResult,
    NormalizeE164,
    NormalizedNotification,
    ParseNotificationResult,
    ProcessedMessage,
    ProviderCredentialsBase,
    ProviderOperation,
    ReadMediaUrls,
    RedactSecrets,
    ReplyToMessageParams,
    ReplyToMessageResult,
    resolveCredentialValue,
    RetryAfterFetchOptions,
    SubscriptionCapabilities,
    SubscriptionResult,
    WebhookNotificationInput,
} from '@memberjunction/communication-types';
import { RegisterClass } from '@memberjunction/global';
import { LogError, LogStatus } from '@memberjunction/core';
import * as Config from './config';
import {
    TelnyxApiResponse,
    TelnyxInboundMedia,
    TelnyxInboundNotificationData,
    TelnyxMessageRecord,
    TelnyxMessagingProfileRecord,
    TelnyxPhoneNumberRecord,
    TelnyxWebhookEnvelope,
} from './TelnyxTypes';
import { TELNYX_SIGNATURE_HEADER, TELNYX_TIMESTAMP_HEADER, VerifyTelnyxWebhookSignature } from './TelnyxWebhookVerifier';

/** The registered provider name (`MJ: Communication Providers`.`Name`). */
export const TELNYX_PROVIDER_NAME = 'Telnyx';

/** Telnyx resource IDs (messaging profiles, messages) are UUIDs; a phone number never matches this. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Telnyx webhook event type for an inbound SMS/MMS. */
export const TELNYX_INBOUND_MESSAGE_EVENT = 'message.received';

/**
 * Per-request Telnyx credentials. Every field falls back to its `TELNYX_*` environment variable unless
 * `disableEnvironmentFallback` is set.
 */
export interface TelnyxCredentials extends ProviderCredentialsBase {
    /** API v2 key (secret). */
    apiKey?: string;
    /** Default sending number (E.164). */
    phoneNumber?: string;
    /** Messaging profile to send through and whose webhook subscriptions manage. */
    messagingProfileId?: string;
    /** Webhook signing public key (base64 Ed25519). Not secret, but required to trust inbound webhooks. */
    publicKey?: string;
    /** Country calling code applied to numbers stored without one (e.g. `1`). */
    defaultCountryCode?: string;
    /** Replay window for webhook timestamps, in seconds. */
    webhookToleranceSeconds?: number;
}

/** Credentials after merging the request with the environment. */
interface ResolvedTelnyxCredentials {
    apiKey: string;
    phoneNumber: string;
    messagingProfileId: string;
    publicKey: string;
    defaultCountryCode: string;
    webhookToleranceSeconds: number;
    baseUrl: string;
}

/** The outcome of one Telnyx REST call, already decoded and redacted. */
interface TelnyxCallResult<T> {
    Ok: boolean;
    Status: number;
    Data?: T;
    /** Redacted, human-readable error (never contains the API key). */
    Error?: string;
}

/** What an outbound send needs after validation. */
interface TelnyxOutboundMessage {
    to: string;
    from: string;
    text: string;
    mediaUrls: string[];
}

/**
 * Telnyx SMS/MMS provider (Telnyx Messaging API v2, plain `fetch`, no SDK).
 *
 * - **Send / reply / forward**: `POST /v2/messages`, E.164-normalized recipients, MMS via `media_urls`, and
 *   `Retry-After`-aware retries on 429/503 only (never on ambiguous failures, so an SMS is not sent twice).
 * - **Inbound (inline push)**: {@link ParseNotification} verifies the Ed25519 `telnyx-signature-ed25519` signature with
 *   a replay window and returns the full message inline.
 * - **Subscriptions**: point a messaging profile's `webhook_url` at MJ (CreateSubscription) or clear it.
 *
 * Secrets are never logged: errors are redacted and numbers are masked in log lines.
 */
@RegisterClass(BaseCommunicationProvider, TELNYX_PROVIDER_NAME)
export class TelnyxProvider extends BaseCommunicationProvider {
    /** Retry/transport knobs for every REST call (tests inject `FetchImpl` / `Sleep`). */
    public RetryOptions: RetryAfterFetchOptions = {};

    public override getSupportedOperations(): ProviderOperation[] {
        return [
            'SendSingleMessage',
            'ForwardMessage',
            'ReplyToMessage',
            'CreateSubscription',
            'DeleteSubscription',
            'ParseNotification',
            // GetMessages lists nothing: Telnyx has no message-list API. It only re-fetches messages by ID
            // (ContextData.MessageIDs); inbound traffic arrives through ParseNotification.
            // CreateDraft / RenewSubscription do not apply (real-time messaging; webhooks never expire).
        ];
    }

    // ── credentials ──────────────────────────────────────────────────────────────

    private resolveCredentials(credentials?: TelnyxCredentials): ResolvedTelnyxCredentials {
        const noFallback = credentials?.disableEnvironmentFallback ?? false;
        const tolerance = resolveCredentialValue(credentials?.webhookToleranceSeconds, Config.TELNYX_WEBHOOK_TOLERANCE_SECONDS, noFallback);
        return {
            apiKey: resolveCredentialValue(credentials?.apiKey, Config.TELNYX_API_KEY, noFallback) ?? '',
            phoneNumber: resolveCredentialValue(credentials?.phoneNumber, Config.TELNYX_PHONE_NUMBER, noFallback) ?? '',
            messagingProfileId: resolveCredentialValue(credentials?.messagingProfileId, Config.TELNYX_MESSAGING_PROFILE_ID, noFallback) ?? '',
            publicKey: resolveCredentialValue(credentials?.publicKey, Config.TELNYX_PUBLIC_KEY, noFallback) ?? '',
            defaultCountryCode: resolveCredentialValue(credentials?.defaultCountryCode, Config.TELNYX_DEFAULT_COUNTRY_CODE, noFallback) ?? '',
            // Only a finite, positive tolerance is honoured; NaN / Infinity / ≤0 would weaken or disable the replay window.
            webhookToleranceSeconds: typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance > 0 ? tolerance : Config.TELNYX_WEBHOOK_TOLERANCE_SECONDS,
            baseUrl: Config.TELNYX_API_BASE_URL.replace(/\/+$/, ''),
        };
    }

    /** Throws a clear (secret-free) error when the API key is missing. */
    private requireApiKey(creds: ResolvedTelnyxCredentials): void {
        if (!creds.apiKey) {
            throw new Error('Missing required credential for Telnyx: apiKey (set TELNYX_API_KEY or pass credentials.apiKey)');
        }
    }

    // ── sending ──────────────────────────────────────────────────────────────────

    /**
     * Sends one SMS (or MMS when `ContextData.mediaUrls` holds http(s) URLs). Honors `DryRun`.
     */
    public async SendSingleMessage(message: ProcessedMessage, credentials?: TelnyxCredentials): Promise<MessageResult> {
        let creds: ResolvedTelnyxCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireApiKey(creds);
            const outbound = this.buildOutbound(message.To, message.From, message.ProcessedBody, message.ContextData, creds);
            if (typeof outbound === 'string') {
                return { Message: message, Success: false, Error: outbound };
            }
            if (message.DryRun) {
                LogStatus(`[DryRun] Telnyx: ${outbound.mediaUrls.length ? 'MMS' : 'SMS'} payload constructed for ${MaskPhoneNumber(outbound.to)} — external send skipped`);
                return { Message: message, Success: true, Error: '', DryRun: true };
            }
            const sent = await this.postMessage(outbound, creds);
            if (!sent.Ok) {
                return { Message: message, Success: false, Error: sent.Error ?? 'Telnyx send failed' };
            }
            LogStatus(`Telnyx ${outbound.mediaUrls.length ? 'MMS' : 'SMS'} accepted for ${MaskPhoneNumber(outbound.to)} (id: ${sent.Data?.id ?? 'unknown'})`);
            return { Message: message, Success: true, Error: '', ProviderMessageID: sent.Data?.id };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error sending message via Telnyx: ${text}`);
            return { Message: message, Success: false, Error: text };
        }
    }

    /**
     * Validates and normalizes an outbound message. Returns a user-facing error string instead of throwing.
     */
    private buildOutbound(
        rawTo: string | undefined,
        rawFrom: string | undefined,
        body: string | undefined,
        contextData: Record<string, unknown> | undefined,
        creds: ResolvedTelnyxCredentials,
    ): TelnyxOutboundMessage | string {
        if (!rawTo) {
            return 'Recipient not specified';
        }
        const to = NormalizeE164(rawTo, creds.defaultCountryCode);
        if (!to) {
            return `Recipient ${MaskPhoneNumber(rawTo)} is not a valid E.164 phone number`;
        }
        const fromCandidate = (rawFrom ?? '').trim() || creds.phoneNumber;
        const from = fromCandidate ? NormalizeE164(fromCandidate, creds.defaultCountryCode) ?? fromCandidate : '';
        if (!from && !creds.messagingProfileId) {
            return 'Telnyx sender not configured: set a From number (TELNYX_PHONE_NUMBER) or a messaging profile (TELNYX_MESSAGING_PROFILE_ID)';
        }
        const mediaUrls = ReadMediaUrls(contextData);
        const text = body ?? '';
        if (!text && mediaUrls.length === 0) {
            return 'Message has no body and no media';
        }
        return { to, from, text, mediaUrls };
    }

    private async postMessage(outbound: TelnyxOutboundMessage, creds: ResolvedTelnyxCredentials): Promise<TelnyxCallResult<TelnyxMessageRecord>> {
        const payload: Record<string, string | string[]> = { to: outbound.to, text: outbound.text };
        if (outbound.from) payload.from = outbound.from;
        if (creds.messagingProfileId) payload.messaging_profile_id = creds.messagingProfileId;
        if (outbound.mediaUrls.length > 0) {
            payload.media_urls = outbound.mediaUrls;
            payload.type = 'MMS';
        }
        return this.call<TelnyxMessageRecord>(creds, 'POST', '/messages', payload);
    }

    // ── retrieval, reply, forward ────────────────────────────────────────────────

    /**
     * Telnyx has no message-list endpoint. This re-fetches specific messages by ID (`ContextData.MessageIDs`) — the
     * IDs a {@link ParseNotification} result carries — and otherwise reports that listing is unsupported.
     */
    public async GetMessages(params: GetMessagesParams, credentials?: TelnyxCredentials): Promise<GetMessagesResult> {
        const ids = readStringArray(params.ContextData?.MessageIDs);
        if (ids.length === 0) {
            return {
                Success: false,
                Messages: [],
                ErrorMessage: 'Telnyx has no message-list API. Pass ContextData.MessageIDs to re-fetch specific messages, or receive inbound SMS via webhook subscriptions.',
            };
        }
        let creds: ResolvedTelnyxCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireApiKey(creds);
            const records: TelnyxMessageRecord[] = [];
            for (const id of ids) {
                const fetched = await this.fetchMessage(id, creds);
                if (!fetched.Ok || !fetched.Data) {
                    return { Success: false, Messages: [], ErrorMessage: fetched.Error ?? `Telnyx message ${id} not found` };
                }
                records.push(fetched.Data);
            }
            return { Success: true, Messages: records.map((r) => toGetMessageMessage(r)), SourceData: records };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error fetching messages from Telnyx: ${text}`);
            return { Success: false, Messages: [], ErrorMessage: text };
        }
    }

    /** Replies to a message: the reply goes to the other party, sent from the number that received the original. */
    public async ReplyToMessage(params: ReplyToMessageParams, credentials?: TelnyxCredentials): Promise<ReplyToMessageResult> {
        if (!params.MessageID) {
            return { Success: false, ErrorMessage: 'Message ID not provided' };
        }
        let creds: ResolvedTelnyxCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireApiKey(creds);
            const original = await this.fetchMessage(params.MessageID, creds);
            if (!original.Ok || !original.Data) {
                return { Success: false, ErrorMessage: original.Error ?? 'Original message not found' };
            }
            const { counterparty, ourNumber } = conversationParties(original.Data);
            if (!counterparty) {
                return { Success: false, ErrorMessage: 'Could not determine recipient for reply' };
            }
            const from = params.Message.From || ourNumber || creds.phoneNumber;
            const outbound = this.buildOutbound(counterparty, from, params.Message.ProcessedBody, params.Message.ContextData, creds);
            if (typeof outbound === 'string') {
                return { Success: false, ErrorMessage: outbound };
            }
            const sent = await this.postMessage(outbound, creds);
            return sent.Ok ? { Success: true, Result: sent.Data } : { Success: false, ErrorMessage: sent.Error };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error replying to message via Telnyx: ${text}`);
            return { Success: false, ErrorMessage: text };
        }
    }

    /** Forwards a message's text (and MMS media) to each recipient as a new message. */
    public async ForwardMessage(params: ForwardMessageParams, credentials?: TelnyxCredentials): Promise<ForwardMessageResult> {
        if (!params.MessageID || !params.ToRecipients || params.ToRecipients.length === 0) {
            return { Success: false, ErrorMessage: 'Message ID or recipients not provided' };
        }
        let creds: ResolvedTelnyxCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireApiKey(creds);
            const original = await this.fetchMessage(params.MessageID, creds);
            if (!original.Ok || !original.Data) {
                return { Success: false, ErrorMessage: original.Error ?? 'Original message not found' };
            }
            const body = buildForwardBody(original.Data, params.Message);
            const mediaUrls = (original.Data.media ?? []).map((m) => m.url).filter((u): u is string => typeof u === 'string');
            const results: TelnyxMessageRecord[] = [];
            for (const recipient of params.ToRecipients) {
                const outbound = this.buildOutbound(recipient, undefined, body, { mediaUrls }, creds);
                if (typeof outbound === 'string') {
                    return { Success: false, ErrorMessage: outbound, Result: results };
                }
                const sent = await this.postMessage(outbound, creds);
                if (!sent.Ok) {
                    return { Success: false, ErrorMessage: sent.Error, Result: results };
                }
                if (sent.Data) results.push(sent.Data);
            }
            return { Success: true, Result: results };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error forwarding message via Telnyx: ${text}`);
            return { Success: false, ErrorMessage: text };
        }
    }

    public async CreateDraft(_params: CreateDraftParams, _credentials?: TelnyxCredentials): Promise<CreateDraftResult> {
        return {
            Success: false,
            ErrorMessage: 'Telnyx does not support creating draft messages. Drafts are only supported by email providers with mailbox access (Gmail, MS Graph).',
        };
    }

    private async fetchMessage(id: string, creds: ResolvedTelnyxCredentials): Promise<TelnyxCallResult<TelnyxMessageRecord>> {
        return this.call<TelnyxMessageRecord>(creds, 'GET', `/messages/${encodeURIComponent(id)}`);
    }

    // ── push subscriptions (inbound-parse mode) ──────────────────────────────────
    //
    // Telnyx delivers inbound SMS to the webhook URL on the MESSAGING PROFILE a number belongs to. A "subscription" is
    // therefore that profile's webhook_url pointing at MJ; deleting it clears the URL. Note this affects every number
    // on the profile. Webhooks never expire, so there is no RenewSubscription.

    /**
     * Points a messaging profile's webhook at `NotificationUrl`. `Identifier` is a messaging profile ID, or an E.164
     * number (resolved to its profile); when omitted the configured `messagingProfileId` is used.
     *
     * @returns `SubscriptionID` = the messaging profile ID; `ExpiresAt` undefined (never expires).
     */
    public override async CreateSubscription(params: CreateSubscriptionParams, credentials?: TelnyxCredentials): Promise<SubscriptionResult> {
        if (!params.NotificationUrl || !params.NotificationUrl.toLowerCase().startsWith('https://')) {
            return { Success: false, ErrorMessage: 'NotificationUrl must be an https:// URL' };
        }
        let creds: ResolvedTelnyxCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireApiKey(creds);
            const profileId = await this.resolveMessagingProfileId(params.Identifier, creds);
            if (typeof profileId !== 'string') {
                return { Success: false, ErrorMessage: profileId.Error };
            }
            const updated = await this.call<TelnyxMessagingProfileRecord>(creds, 'PATCH', `/messaging_profiles/${encodeURIComponent(profileId)}`, {
                webhook_url: params.NotificationUrl,
                webhook_api_version: '2',
            });
            if (!updated.Ok) {
                return { Success: false, ErrorMessage: `Error creating subscription: ${updated.Error}` };
            }
            return { Success: true, SubscriptionID: profileId, ExpiresAt: undefined, Result: updated.Data };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error creating subscription via Telnyx: ${text}`);
            return { Success: false, ErrorMessage: `Error creating subscription: ${text}` };
        }
    }

    /** Clears the messaging profile's webhook URL. Idempotent: a 404 counts as success. */
    public override async DeleteSubscription(params: DeleteSubscriptionParams, credentials?: TelnyxCredentials): Promise<BaseMessageResult> {
        if (!params.SubscriptionID) {
            return { Success: false, ErrorMessage: 'DeleteSubscription requires a SubscriptionID (the messaging profile ID)' };
        }
        let creds: ResolvedTelnyxCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireApiKey(creds);
            const updated = await this.call<TelnyxMessagingProfileRecord>(creds, 'PATCH', `/messaging_profiles/${encodeURIComponent(params.SubscriptionID)}`, {
                webhook_url: null,
            });
            if (updated.Ok || updated.Status === 404) {
                return { Success: true };
            }
            return { Success: false, ErrorMessage: `Error deleting subscription: ${updated.Error}` };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error deleting subscription via Telnyx: ${text}`);
            return { Success: false, ErrorMessage: `Error deleting subscription: ${text}` };
        }
    }

    /** A messaging profile ID from an explicit ID, an E.164 number (looked up), or the configured default. */
    private async resolveMessagingProfileId(identifier: string | undefined, creds: ResolvedTelnyxCredentials): Promise<string | { Error: string }> {
        const value = (identifier ?? '').trim();
        if (!value) {
            return creds.messagingProfileId || { Error: 'CreateSubscription requires an Identifier (messaging profile ID or E.164 number) or a configured TELNYX_MESSAGING_PROFILE_ID' };
        }
        if (UUID_SHAPE.test(value)) {
            return value; // a messaging profile ID (Telnyx profile IDs are UUIDs)
        }
        const asNumber = NormalizeE164(value, creds.defaultCountryCode);
        if (!asNumber) {
            return { Error: `Identifier ${MaskPhoneNumber(value)} is neither a messaging profile ID nor an E.164 number` };
        }
        const lookup = await this.call<TelnyxPhoneNumberRecord[]>(
            creds,
            'GET',
            `/phone_numbers?filter[phone_number]=${encodeURIComponent(asNumber)}&page[size]=1`,
        );
        if (!lookup.Ok) {
            return { Error: `Error looking up number ${MaskPhoneNumber(asNumber)}: ${lookup.Error}` };
        }
        const match = (lookup.Data ?? [])[0];
        if (!match) {
            return { Error: `No phone number matching '${MaskPhoneNumber(asNumber)}' found on this Telnyx account` };
        }
        return match.messaging_profile_id || { Error: `Number ${MaskPhoneNumber(asNumber)} is not assigned to a messaging profile` };
    }

    // ── inbound webhooks ─────────────────────────────────────────────────────────

    /**
     * Parses and verifies a Telnyx messaging webhook. Pure (no network), never throws.
     *
     * - Unparseable JSON → `Success: false`, 400.
     * - `message.received` → one INLINE `message` notification (SMS text + MMS media in `RawData.Media`).
     * - Other events (delivery status, etc.) are acknowledged with no notifications.
     *
     * `SignatureValid` reflects the Ed25519 check including the replay window; the notification is still returned when
     * it is false so the consumer decides (the same contract as the Twilio provider).
     */
    public override async ParseNotification(input: WebhookNotificationInput, credentials?: TelnyxCredentials): Promise<ParseNotificationResult> {
        const envelope = parseEnvelope(input?.RawBody);
        if (!envelope) {
            return { Success: false, ErrorMessage: 'Malformed Telnyx notification body: expected a JSON webhook envelope', Notifications: [], SuggestedResponseStatus: 400 };
        }
        const signatureValid = this.verifySignature(input, credentials);
        const eventType = envelope.data?.event_type ?? '';
        const payload = asRecord(envelope.data?.payload);
        if (eventType !== TELNYX_INBOUND_MESSAGE_EVENT || !payload) {
            return { Success: true, SignatureValid: signatureValid, Notifications: [], SuggestedResponseStatus: 200 };
        }
        return { Success: true, SignatureValid: signatureValid, Notifications: [toInboundNotification(envelope, payload)], SuggestedResponseStatus: 200 };
    }

    private verifySignature(input: WebhookNotificationInput, credentials?: TelnyxCredentials): boolean {
        try {
            const creds = this.resolveCredentials(credentials);
            const result = VerifyTelnyxWebhookSignature({
                RawBody: input.RawBody,
                RawBodyBuffer: input.RawBodyBuffer,
                Signature: input.Headers?.[TELNYX_SIGNATURE_HEADER],
                Timestamp: input.Headers?.[TELNYX_TIMESTAMP_HEADER],
                PublicKey: creds.publicKey,
                ToleranceSeconds: creds.webhookToleranceSeconds,
            });
            if (!result.Valid) {
                LogStatus(`Telnyx webhook signature rejected (${result.Reason})`);
            }
            return result.Valid;
        } catch (error: unknown) {
            LogError(`Error verifying Telnyx webhook signature: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    public override GetSubscriptionCapabilities(): SubscriptionCapabilities {
        return {
            MaxLifetimeMinutes: undefined, // Telnyx webhooks never expire
            SupportedChangeTypes: ['created'],
            RequiresEndpointValidation: false,
            SupportsSubscriptionManagement: true,
            DeliversPayloadInline: true,
        };
    }

    // ── transport ────────────────────────────────────────────────────────────────

    /** One Telnyx REST call with Bearer auth, Retry-After handling, JSON decoding and redacted errors. */
    private async call<T>(
        creds: ResolvedTelnyxCredentials,
        method: 'GET' | 'POST' | 'PATCH',
        path: string,
        body?: Record<string, string | string[] | null>,
    ): Promise<TelnyxCallResult<T>> {
        const response = await FetchWithRetryAfter(
            `${creds.baseUrl}${path}`,
            {
                method,
                headers: {
                    Authorization: `Bearer ${creds.apiKey}`,
                    Accept: 'application/json',
                    ...(body ? { 'Content-Type': 'application/json' } : {}),
                },
                ...(body ? { body: JSON.stringify(body) } : {}),
            },
            this.RetryOptions,
        );
        const decoded = await readJson<TelnyxApiResponse<T>>(response);
        if (response.ok) {
            return { Ok: true, Status: response.status, Data: decoded?.data };
        }
        return { Ok: false, Status: response.status, Error: this.describeHttpError(response, decoded, creds) };
    }

    private describeHttpError(response: Response, decoded: TelnyxApiResponse<unknown> | null, creds: ResolvedTelnyxCredentials): string {
        const details = (decoded?.errors ?? [])
            .map((e) => [e.code, e.title, e.detail].filter((p) => typeof p === 'string' && p.length > 0).join(' '))
            .filter((s) => s.length > 0)
            .join('; ');
        const retryAfter = response.headers.get('retry-after');
        const throttle = response.status === 429 ? ` (rate limited${retryAfter ? `; Retry-After ${retryAfter}` : ''})` : '';
        const text = `Telnyx API error (HTTP ${response.status})${throttle}${details ? `: ${details}` : ''}`;
        return RedactSecrets(text, [creds.apiKey]);
    }

    private redactError(error: unknown, creds?: ResolvedTelnyxCredentials): string {
        const text = error instanceof Error ? error.message : String(error);
        return RedactSecrets(text, [creds?.apiKey ?? Config.TELNYX_API_KEY]);
    }
}

// ── pure helpers ───────────────────────────────────────────────────────────────

async function readJson<T>(response: Response): Promise<T | null> {
    try {
        const text = await response.text();
        return text ? (JSON.parse(text) as T) : null;
    } catch {
        return null;
    }
}

function parseEnvelope(rawBody: string | undefined): TelnyxWebhookEnvelope | null {
    if (!rawBody) {
        return null;
    }
    try {
        const parsed: TelnyxWebhookEnvelope | null = JSON.parse(rawBody);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.data && typeof parsed.data === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function readStringArray(value: string[] | string | undefined | null): string[] {
    if (Array.isArray(value)) {
        return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    }
    return typeof value === 'string' && value.trim() ? [value.trim()] : [];
}

/** Who the other party is, and which of our numbers was used, for a stored message. */
function conversationParties(record: TelnyxMessageRecord): { counterparty: string; ourNumber: string } {
    const fromNumber = record.from?.phone_number ?? '';
    const toNumber = record.to?.[0]?.phone_number ?? '';
    return record.direction === 'outbound' ? { counterparty: toNumber, ourNumber: fromNumber } : { counterparty: fromNumber, ourNumber: toNumber };
}

function buildForwardBody(original: TelnyxMessageRecord, comment: string | undefined): string {
    const prefix = comment ? `${comment}\n\n` : '';
    return `${prefix}Forwarded message:\nFrom: ${original.from?.phone_number ?? 'unknown'}\n${original.text ?? ''}`;
}

function toDate(value: string | null | undefined): Date | undefined {
    if (!value) return undefined;
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? undefined : at;
}

/**
 * Webhook JSON is untrusted and parsed before authentication: every field read below is shape-checked so a hostile
 * body (`"to":"x"`, `"media":[null]`, numbers where strings belong, …) is coerced away instead of throwing.
 */
function asRecord<T extends object>(value: T | null | undefined): T | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function asString(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

/** The elements of `value` that are plain objects; `[]` when it is not an array. */
function objectItems<T extends object>(value: readonly T[] | null | undefined): T[] {
    return Array.isArray(value) ? value.filter((item): item is T => asRecord(item) !== null) : [];
}

function toGetMessageMessage(record: TelnyxMessageRecord): GetMessageMessage {
    const recipients = objectItems(record.to)
        .map((t) => asString(t.phone_number))
        .filter((n): n is string => n !== undefined);
    return {
        From: asString(asRecord(record.from)?.phone_number) ?? '',
        To: recipients[0] ?? '',
        ToRecipients: recipients,
        Direction: record.direction === 'outbound' ? 'Outbound' : 'Inbound',
        Body: asString(record.text) ?? '',
        Subject: asString(record.subject),
        ExternalSystemRecordID: asString(record.id),
        ReceivedAt: toDate(asString(record.received_at)),
        SentAt: toDate(asString(record.sent_at)),
    };
}

function toInboundMedia(record: TelnyxMessageRecord): TelnyxInboundMedia[] {
    return objectItems(record.media)
        .filter((m) => typeof m.url === 'string' && m.url.length > 0)
        .map((m) => ({
            Url: m.url as string,
            ContentType: asString(m.content_type) ?? null,
            SizeBytes: typeof m.size === 'number' && Number.isFinite(m.size) ? m.size : null,
        }));
}

function toInboundNotification(envelope: TelnyxWebhookEnvelope, payload: TelnyxMessageRecord): NormalizedNotification {
    const message = toGetMessageMessage(payload);
    message.Direction = 'Inbound';
    const rawData: TelnyxInboundNotificationData = {
        EventType: asString(envelope.data?.event_type) ?? TELNYX_INBOUND_MESSAGE_EVENT,
        EventID: asString(envelope.data?.id) ?? null,
        MessageType: asString(payload.type) ?? null,
        MessagingProfileID: asString(payload.messaging_profile_id) ?? null,
        Media: toInboundMedia(payload),
        Payload: payload,
    };
    return {
        Kind: 'message',
        ChangeType: 'created',
        MessageIDs: message.ExternalSystemRecordID ? [message.ExternalSystemRecordID] : [],
        Identifier: message.To || undefined,
        Message: message,
        RawData: rawData,
    };
}
