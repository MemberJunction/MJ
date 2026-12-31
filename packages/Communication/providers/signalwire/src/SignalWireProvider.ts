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
    SignalWireApiError,
    SignalWireInboundMedia,
    SignalWireInboundNotificationData,
    SignalWireIncomingPhoneNumber,
    SignalWireIncomingPhoneNumberList,
    SignalWireMessageList,
    SignalWireMessageRecord,
} from './SignalWireTypes';
import { IsJsonContentType, VerifySignalWireWebhookSignature } from './SignalWireWebhookVerifier';

/** The registered provider name (`MJ: Communication Providers`.`Name`). */
export const SIGNALWIRE_PROVIDER_NAME = 'SignalWire';

/** SignalWire space hosts live under this domain; credentials are never sent anywhere else. */
const SIGNALWIRE_SPACE_DOMAIN = '.signalwire.com';

/** SignalWire resource SIDs are UUIDs; a phone number never matches this. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Compatibility API path prefix (Twilio 2010-04-01 shape under `/api/laml`). */
const LAML_API_PREFIX = '/api/laml/2010-04-01/Accounts';

/**
 * Most media items read from one inbound MMS webhook. SignalWire (like Twilio) delivers at most 10 per message; it also
 * matches the engine's `MAX_NORMALIZED_MEDIA_ITEMS`, so nothing above it would be kept anyway.
 */
export const MAX_SIGNALWIRE_MEDIA_ITEMS = 10;

/**
 * Per-request SignalWire credentials. Every field falls back to its `SIGNALWIRE_*` environment variable unless
 * `disableEnvironmentFallback` is set.
 */
export interface SignalWireCredentials extends ProviderCredentialsBase {
    /** Project ID (Compatibility AccountSid / Basic-auth username). */
    projectId?: string;
    /** API token (Basic-auth password, secret). */
    apiToken?: string;
    /** Space URL, e.g. `example.signalwire.com`. */
    spaceUrl?: string;
    /** Default sending number (E.164). */
    phoneNumber?: string;
    /** Webhook Signing Key (secret), used to verify inbound webhooks. */
    signingKey?: string;
    /** Country calling code applied to numbers stored without one (e.g. `1`). */
    defaultCountryCode?: string;
}

interface ResolvedSignalWireCredentials {
    projectId: string;
    apiToken: string;
    spaceHost: string;
    phoneNumber: string;
    signingKey: string;
    defaultCountryCode: string;
}

interface SignalWireCallResult<T> {
    Ok: boolean;
    Status: number;
    Data?: T;
    /** Redacted, human-readable error (never contains the token or signing key). */
    Error?: string;
}

interface SignalWireOutboundMessage {
    to: string;
    from: string;
    body: string;
    mediaUrls: string[];
}

/**
 * SignalWire SMS/MMS provider over the Compatibility (LaML) REST API — plain `fetch`, no SDK.
 *
 * - **Send / reply / forward / list**: `/Messages.json` with Basic auth (Project ID + API token), E.164 recipients,
 *   MMS via repeated `MediaUrl`, `Retry-After`-aware retries on 429/503 only.
 * - **Inbound (inline push)**: {@link ParseNotification} verifies `X-SignalWire-Signature` (HMAC, timing-safe) with the
 *   space's Signing Key and returns the full message inline.
 * - **Subscriptions**: point an incoming number's `SmsUrl` at MJ, or clear it.
 *
 * Secrets are never logged: errors are redacted and numbers are masked in log lines.
 */
@RegisterClass(BaseCommunicationProvider, SIGNALWIRE_PROVIDER_NAME)
export class SignalWireProvider extends BaseCommunicationProvider {
    /** Retry/transport knobs for every REST call (tests inject `FetchImpl` / `Sleep`). */
    public RetryOptions: RetryAfterFetchOptions = {};

    public override getSupportedOperations(): ProviderOperation[] {
        return [
            'SendSingleMessage',
            'GetMessages',
            'ForwardMessage',
            'ReplyToMessage',
            'CreateSubscription',
            'DeleteSubscription',
            'ParseNotification',
            // CreateDraft / RenewSubscription do not apply (real-time messaging; number webhooks never expire).
        ];
    }

    // ── credentials ──────────────────────────────────────────────────────────────

    private resolveCredentials(credentials?: SignalWireCredentials): ResolvedSignalWireCredentials {
        const noFallback = credentials?.disableEnvironmentFallback ?? false;
        return {
            projectId: resolveCredentialValue(credentials?.projectId, Config.SIGNALWIRE_PROJECT_ID, noFallback) ?? '',
            apiToken: resolveCredentialValue(credentials?.apiToken, Config.SIGNALWIRE_API_TOKEN, noFallback) ?? '',
            spaceHost: NormalizeSpaceHost(resolveCredentialValue(credentials?.spaceUrl, Config.SIGNALWIRE_SPACE_URL, noFallback) ?? ''),
            phoneNumber: resolveCredentialValue(credentials?.phoneNumber, Config.SIGNALWIRE_PHONE_NUMBER, noFallback) ?? '',
            signingKey: resolveCredentialValue(credentials?.signingKey, Config.SIGNALWIRE_SIGNING_KEY, noFallback) ?? '',
            defaultCountryCode: resolveCredentialValue(credentials?.defaultCountryCode, Config.SIGNALWIRE_DEFAULT_COUNTRY_CODE, noFallback) ?? '',
        };
    }

    /** Throws a clear (secret-free) error naming whatever REST credential is missing or unsafe. */
    private requireRestCredentials(creds: ResolvedSignalWireCredentials): void {
        const missing: string[] = [];
        if (!creds.projectId) missing.push('projectId');
        if (!creds.apiToken) missing.push('apiToken');
        if (!creds.spaceHost) missing.push('spaceUrl');
        if (missing.length > 0) {
            throw new Error(`Missing required credential(s) for SignalWire: ${missing.join(', ')} (a spaceUrl must be a *${SIGNALWIRE_SPACE_DOMAIN} host)`);
        }
    }

    private apiBase(creds: ResolvedSignalWireCredentials): string {
        return `https://${creds.spaceHost}${LAML_API_PREFIX}/${encodeURIComponent(creds.projectId)}`;
    }

    // ── sending ──────────────────────────────────────────────────────────────────

    /** Sends one SMS (or MMS when `ContextData.mediaUrls` holds http(s) URLs). Honors `DryRun`. */
    public async SendSingleMessage(message: ProcessedMessage, credentials?: SignalWireCredentials): Promise<MessageResult> {
        let creds: ResolvedSignalWireCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireRestCredentials(creds);
            const outbound = this.buildOutbound(message.To, message.From, message.ProcessedBody, message.ContextData, creds);
            if (typeof outbound === 'string') {
                return { Message: message, Success: false, Error: outbound };
            }
            if (message.DryRun) {
                LogStatus(`[DryRun] SignalWire: ${outbound.mediaUrls.length ? 'MMS' : 'SMS'} payload constructed for ${MaskPhoneNumber(outbound.to)} — external send skipped`);
                return { Message: message, Success: true, Error: '', DryRun: true };
            }
            const sent = await this.postMessage(outbound, creds);
            if (!sent.Ok) {
                return { Message: message, Success: false, Error: sent.Error ?? 'SignalWire send failed' };
            }
            LogStatus(`SignalWire ${outbound.mediaUrls.length ? 'MMS' : 'SMS'} accepted for ${MaskPhoneNumber(outbound.to)} (sid: ${sent.Data?.sid ?? 'unknown'})`);
            return { Message: message, Success: true, Error: '', ProviderMessageID: sent.Data?.sid };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error sending message via SignalWire: ${text}`);
            return { Message: message, Success: false, Error: text };
        }
    }

    private buildOutbound(
        rawTo: string | undefined,
        rawFrom: string | undefined,
        body: string | undefined,
        contextData: Record<string, unknown> | undefined,
        creds: ResolvedSignalWireCredentials,
    ): SignalWireOutboundMessage | string {
        if (!rawTo) {
            return 'Recipient not specified';
        }
        const to = NormalizeE164(rawTo, creds.defaultCountryCode);
        if (!to) {
            return `Recipient ${MaskPhoneNumber(rawTo)} is not a valid E.164 phone number`;
        }
        const fromCandidate = (rawFrom ?? '').trim() || creds.phoneNumber;
        if (!fromCandidate) {
            return 'SignalWire sender not configured: set a From number (SIGNALWIRE_PHONE_NUMBER)';
        }
        const from = NormalizeE164(fromCandidate, creds.defaultCountryCode) ?? fromCandidate;
        const mediaUrls = ReadMediaUrls(contextData);
        const text = body ?? '';
        if (!text && mediaUrls.length === 0) {
            return 'Message has no body and no media';
        }
        return { to, from, body: text, mediaUrls };
    }

    private async postMessage(outbound: SignalWireOutboundMessage, creds: ResolvedSignalWireCredentials): Promise<SignalWireCallResult<SignalWireMessageRecord>> {
        const form = new URLSearchParams({ To: outbound.to, From: outbound.from });
        if (outbound.body) form.append('Body', outbound.body);
        for (const url of outbound.mediaUrls) form.append('MediaUrl', url);
        return this.call<SignalWireMessageRecord>(creds, 'POST', '/Messages.json', form);
    }

    // ── retrieval, reply, forward ────────────────────────────────────────────────

    /**
     * Lists messages (newest first). `Identifier` (or `ContextData.to`) filters by recipient; `ContextData.from` by
     * sender; `ContextData.dateSent` (YYYY-MM-DD) by day.
     */
    public async GetMessages(params: GetMessagesParams, credentials?: SignalWireCredentials): Promise<GetMessagesResult> {
        let creds: ResolvedSignalWireCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireRestCredentials(creds);
            const query = new URLSearchParams();
            const to = params.Identifier || readString(params.ContextData?.to);
            const from = readString(params.ContextData?.from);
            const dateSent = readString(params.ContextData?.dateSent);
            if (to) query.set('To', NormalizeE164(to, creds.defaultCountryCode) ?? to);
            if (from) query.set('From', NormalizeE164(from, creds.defaultCountryCode) ?? from);
            if (dateSent) query.set('DateSent', dateSent);
            if (params.NumMessages > 0) query.set('PageSize', String(params.NumMessages));
            const listed = await this.call<SignalWireMessageList>(creds, 'GET', `/Messages.json${query.size ? `?${query.toString()}` : ''}`);
            if (!listed.Ok) {
                return { Success: false, Messages: [], ErrorMessage: listed.Error };
            }
            const records = listed.Data?.messages ?? [];
            return { Success: true, Messages: records.map((r) => toGetMessageMessage(r)), SourceData: records };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error fetching messages from SignalWire: ${text}`);
            return { Success: false, Messages: [], ErrorMessage: text };
        }
    }

    /** Replies to a message: the reply goes to the other party, sent from the number that received the original. */
    public async ReplyToMessage(params: ReplyToMessageParams, credentials?: SignalWireCredentials): Promise<ReplyToMessageResult> {
        if (!params.MessageID) {
            return { Success: false, ErrorMessage: 'Message ID not provided' };
        }
        let creds: ResolvedSignalWireCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireRestCredentials(creds);
            const original = await this.fetchMessage(params.MessageID, creds);
            if (!original.Ok || !original.Data) {
                return { Success: false, ErrorMessage: original.Error ?? 'Original message not found' };
            }
            const { counterparty, ourNumber } = conversationParties(original.Data);
            if (!counterparty) {
                return { Success: false, ErrorMessage: 'Could not determine recipient for reply' };
            }
            const outbound = this.buildOutbound(counterparty, params.Message.From || ourNumber, params.Message.ProcessedBody, params.Message.ContextData, creds);
            if (typeof outbound === 'string') {
                return { Success: false, ErrorMessage: outbound };
            }
            const sent = await this.postMessage(outbound, creds);
            return sent.Ok ? { Success: true, Result: sent.Data } : { Success: false, ErrorMessage: sent.Error };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error replying to message via SignalWire: ${text}`);
            return { Success: false, ErrorMessage: text };
        }
    }

    /** Forwards a message's text to each recipient as a new message. */
    public async ForwardMessage(params: ForwardMessageParams, credentials?: SignalWireCredentials): Promise<ForwardMessageResult> {
        if (!params.MessageID || !params.ToRecipients || params.ToRecipients.length === 0) {
            return { Success: false, ErrorMessage: 'Message ID or recipients not provided' };
        }
        let creds: ResolvedSignalWireCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireRestCredentials(creds);
            const original = await this.fetchMessage(params.MessageID, creds);
            if (!original.Ok || !original.Data) {
                return { Success: false, ErrorMessage: original.Error ?? 'Original message not found' };
            }
            const body = buildForwardBody(original.Data, params.Message);
            const results: SignalWireMessageRecord[] = [];
            for (const recipient of params.ToRecipients) {
                const outbound = this.buildOutbound(recipient, undefined, body, undefined, creds);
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
            LogError(`Error forwarding message via SignalWire: ${text}`);
            return { Success: false, ErrorMessage: text };
        }
    }

    public async CreateDraft(_params: CreateDraftParams, _credentials?: SignalWireCredentials): Promise<CreateDraftResult> {
        return {
            Success: false,
            ErrorMessage: 'SignalWire does not support creating draft messages. Drafts are only supported by email providers with mailbox access (Gmail, MS Graph).',
        };
    }

    private async fetchMessage(sid: string, creds: ResolvedSignalWireCredentials): Promise<SignalWireCallResult<SignalWireMessageRecord>> {
        return this.call<SignalWireMessageRecord>(creds, 'GET', `/Messages/${encodeURIComponent(sid)}.json`);
    }

    // ── push subscriptions (inbound-parse mode) ──────────────────────────────────
    //
    // Like Twilio, each incoming number carries an inbound-SMS webhook (SmsUrl). A "subscription" points it at MJ;
    // deleting clears it. Number webhooks never expire, so there is no RenewSubscription.

    /**
     * Points an incoming number's `SmsUrl` at `NotificationUrl`. `Identifier` is an E.164 number or a number SID.
     *
     * @returns `SubscriptionID` = the incoming-number SID; `ExpiresAt` undefined (never expires).
     */
    public override async CreateSubscription(params: CreateSubscriptionParams, credentials?: SignalWireCredentials): Promise<SubscriptionResult> {
        if (!params.Identifier) {
            return { Success: false, ErrorMessage: 'CreateSubscription requires an Identifier (an E.164 phone number or an incoming-number SID)' };
        }
        if (!params.NotificationUrl || !params.NotificationUrl.toLowerCase().startsWith('https://')) {
            return { Success: false, ErrorMessage: 'NotificationUrl must be an https:// URL' };
        }
        let creds: ResolvedSignalWireCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireRestCredentials(creds);
            const sid = await this.resolveNumberSid(params.Identifier, creds);
            if (typeof sid !== 'string') {
                return { Success: false, ErrorMessage: sid.Error };
            }
            const updated = await this.call<SignalWireIncomingPhoneNumber>(
                creds,
                'POST',
                `/IncomingPhoneNumbers/${encodeURIComponent(sid)}.json`,
                new URLSearchParams({ SmsUrl: params.NotificationUrl, SmsMethod: 'POST' }),
            );
            if (!updated.Ok) {
                return { Success: false, ErrorMessage: `Error creating subscription: ${updated.Error}` };
            }
            return { Success: true, SubscriptionID: sid, ExpiresAt: undefined, Result: updated.Data };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error creating subscription via SignalWire: ${text}`);
            return { Success: false, ErrorMessage: `Error creating subscription: ${text}` };
        }
    }

    /** Clears the number's `SmsUrl`. Idempotent: a 404 counts as success. */
    public override async DeleteSubscription(params: DeleteSubscriptionParams, credentials?: SignalWireCredentials): Promise<BaseMessageResult> {
        if (!params.SubscriptionID) {
            return { Success: false, ErrorMessage: 'DeleteSubscription requires a SubscriptionID (the incoming-number SID)' };
        }
        let creds: ResolvedSignalWireCredentials | undefined;
        try {
            creds = this.resolveCredentials(credentials);
            this.requireRestCredentials(creds);
            const updated = await this.call<SignalWireIncomingPhoneNumber>(
                creds,
                'POST',
                `/IncomingPhoneNumbers/${encodeURIComponent(params.SubscriptionID)}.json`,
                new URLSearchParams({ SmsUrl: '' }),
            );
            if (updated.Ok || updated.Status === 404) {
                return { Success: true };
            }
            return { Success: false, ErrorMessage: `Error deleting subscription: ${updated.Error}` };
        } catch (error: unknown) {
            const text = this.redactError(error, creds);
            LogError(`Error deleting subscription via SignalWire: ${text}`);
            return { Success: false, ErrorMessage: `Error deleting subscription: ${text}` };
        }
    }

    private async resolveNumberSid(identifier: string, creds: ResolvedSignalWireCredentials): Promise<string | { Error: string }> {
        const value = identifier.trim();
        if (UUID_SHAPE.test(value)) {
            return value;
        }
        const number = NormalizeE164(value, creds.defaultCountryCode);
        if (!number) {
            return { Error: `Identifier ${MaskPhoneNumber(value)} is neither an E.164 number nor an incoming-number SID` };
        }
        const listed = await this.call<SignalWireIncomingPhoneNumberList>(creds, 'GET', `/IncomingPhoneNumbers.json?${new URLSearchParams({ PhoneNumber: number }).toString()}`);
        if (!listed.Ok) {
            return { Error: `Error looking up number ${MaskPhoneNumber(number)}: ${listed.Error}` };
        }
        const sid = (listed.Data?.incoming_phone_numbers ?? [])[0]?.sid;
        return sid || { Error: `No phone number matching '${MaskPhoneNumber(number)}' found on this SignalWire project` };
    }

    // ── inbound webhooks ─────────────────────────────────────────────────────────

    /**
     * Parses and verifies a SignalWire Compatibility messaging webhook (form-encoded cXML parameters). Pure (no
     * network), never throws.
     *
     * - Unparseable / non-form body → `Success: false`, 400.
     * - Inbound SMS/MMS (`SmsStatus=received`) → one INLINE `message` notification (media in `RawData.Media`).
     * - Status callbacks (`MessageStatus=delivered`, …) are acknowledged with no notifications.
     *
     * `SignatureValid` reflects the timing-safe HMAC check; the notification is still returned when it is false so the
     * consumer decides (the same contract as the Twilio provider).
     */
    public override async ParseNotification(input: WebhookNotificationInput, credentials?: SignalWireCredentials): Promise<ParseNotificationResult> {
        const params = parseFormBody(input);
        if (!params) {
            return {
                Success: false,
                ErrorMessage: 'Malformed SignalWire notification body: expected Compatibility (application/x-www-form-urlencoded) webhook parameters',
                Notifications: [],
                SuggestedResponseStatus: 400,
            };
        }
        const signatureValid = this.verifySignature(input, credentials);
        const status = (params.SmsStatus ?? params.MessageStatus ?? 'received').toLowerCase();
        if (status !== 'received') {
            return { Success: true, SignatureValid: signatureValid, Notifications: [], SuggestedResponseStatus: 200 };
        }
        return { Success: true, SignatureValid: signatureValid, Notifications: [toInboundNotification(params)], SuggestedResponseStatus: 200 };
    }

    private verifySignature(input: WebhookNotificationInput, credentials?: SignalWireCredentials): boolean {
        try {
            const creds = this.resolveCredentials(credentials);
            const result = VerifySignalWireWebhookSignature({
                RawBody: input.RawBody,
                Headers: input.Headers ?? {},
                RequestUrl: input.RequestUrl,
                SigningKey: creds.signingKey,
            });
            if (!result.Valid) {
                LogStatus(`SignalWire webhook signature rejected (${result.Reason})`);
            }
            return result.Valid;
        } catch (error: unknown) {
            LogError(`Error verifying SignalWire webhook signature: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    public override GetSubscriptionCapabilities(): SubscriptionCapabilities {
        return {
            MaxLifetimeMinutes: undefined, // number webhooks never expire
            SupportedChangeTypes: ['created'],
            RequiresEndpointValidation: false,
            SupportsSubscriptionManagement: true,
            DeliversPayloadInline: true,
        };
    }

    // ── transport ────────────────────────────────────────────────────────────────

    /** One Compatibility API call with Basic auth, Retry-After handling, JSON decoding and redacted errors. */
    private async call<T>(creds: ResolvedSignalWireCredentials, method: 'GET' | 'POST', path: string, form?: URLSearchParams): Promise<SignalWireCallResult<T>> {
        const basic = Buffer.from(`${creds.projectId}:${creds.apiToken}`, 'utf8').toString('base64');
        const response = await FetchWithRetryAfter(
            `${this.apiBase(creds)}${path}`,
            {
                method,
                headers: {
                    Authorization: `Basic ${basic}`,
                    Accept: 'application/json',
                    ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
                },
                ...(form ? { body: form.toString() } : {}),
            },
            this.RetryOptions,
        );
        const decoded = await readJson<T & SignalWireApiError>(response);
        if (response.ok) {
            return { Ok: true, Status: response.status, Data: decoded ?? undefined };
        }
        return { Ok: false, Status: response.status, Error: this.describeHttpError(response, decoded, creds, basic) };
    }

    private describeHttpError(response: Response, decoded: SignalWireApiError | null, creds: ResolvedSignalWireCredentials, basic: string): string {
        const detail = [decoded?.code, decoded?.message].filter((p) => p !== undefined && p !== null && String(p).length > 0).join(' ');
        const retryAfter = response.headers.get('retry-after');
        const throttle = response.status === 429 ? ` (rate limited${retryAfter ? `; Retry-After ${retryAfter}` : ''})` : '';
        return RedactSecrets(`SignalWire API error (HTTP ${response.status})${throttle}${detail ? `: ${detail}` : ''}`, [creds.apiToken, creds.signingKey, basic]);
    }

    private redactError(error: unknown, creds?: ResolvedSignalWireCredentials): string {
        const text = error instanceof Error ? error.message : String(error);
        const token = creds?.apiToken ?? Config.SIGNALWIRE_API_TOKEN;
        const projectId = creds?.projectId ?? Config.SIGNALWIRE_PROJECT_ID;
        const basic = token ? Buffer.from(`${projectId}:${token}`, 'utf8').toString('base64') : '';
        return RedactSecrets(text, [token, creds?.signingKey ?? Config.SIGNALWIRE_SIGNING_KEY, basic]);
    }
}

// ── pure helpers ───────────────────────────────────────────────────────────────

/**
 * Turns a configured Space URL into a bare host, or `''` when it is not a SignalWire space host (so Basic-auth
 * credentials are never sent to an arbitrary server by a typo or an injected value).
 */
export function NormalizeSpaceHost(spaceUrl: string): string {
    const trimmed = spaceUrl.trim();
    if (!trimmed) {
        return '';
    }
    let host: string;
    try {
        host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).hostname.toLowerCase();
    } catch {
        return '';
    }
    return host.endsWith(SIGNALWIRE_SPACE_DOMAIN) && host.length > SIGNALWIRE_SPACE_DOMAIN.length ? host : '';
}

async function readJson<T>(response: Response): Promise<T | null> {
    try {
        const text = await response.text();
        return text ? (JSON.parse(text) as T) : null;
    } catch {
        return null;
    }
}

function readString(value: string | number | undefined | null): string {
    return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

/** Form-encoded webhook parameters, or `null` when the body is empty, JSON, or yields no parameters. */
function parseFormBody(input: WebhookNotificationInput | undefined): Record<string, string> | null {
    const raw = input?.RawBody ?? '';
    if (!raw || IsJsonContentType(input?.Headers?.['content-type']) || raw.trimStart().startsWith('{') || raw.trimStart().startsWith('[')) {
        return null;
    }
    const params = Object.fromEntries(new URLSearchParams(raw));
    return Object.keys(params).length > 0 ? params : null;
}

function conversationParties(record: SignalWireMessageRecord): { counterparty: string; ourNumber: string } {
    const from = record.from ?? '';
    const to = record.to ?? '';
    return (record.direction ?? '').startsWith('outbound') ? { counterparty: to, ourNumber: from } : { counterparty: from, ourNumber: to };
}

function buildForwardBody(original: SignalWireMessageRecord, comment: string | undefined): string {
    const prefix = comment ? `${comment}\n\n` : '';
    return `${prefix}Forwarded message:\nFrom: ${original.from ?? 'unknown'}\n${original.body ?? ''}`;
}

function toDate(value: string | null | undefined): Date | undefined {
    if (!value) return undefined;
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? undefined : at;
}

function toGetMessageMessage(record: SignalWireMessageRecord): GetMessageMessage {
    return {
        From: record.from ?? '',
        To: record.to ?? '',
        ToRecipients: record.to ? [record.to] : [],
        Direction: (record.direction ?? '').startsWith('outbound') ? 'Outbound' : 'Inbound',
        Body: record.body ?? '',
        ExternalSystemRecordID: record.sid,
        ThreadID: record.sid,
        CreatedAt: toDate(record.date_created),
        SentAt: toDate(record.date_sent),
    };
}

/**
 * Declared media count, clamped to `[0, MAX_SIGNALWIRE_MEDIA_ITEMS]`. Anything that is not a plain non-negative integer
 * counts as no media. This runs before the webhook is authenticated, so the loop bound must never come from the caller.
 */
export function BoundedNumMedia(raw: string | undefined): number {
    const value = raw ?? '';
    if (!/^\d+$/.test(value)) {
        return 0;
    }
    // Long digit strings are "many" without ever being converted (they can exceed Number's safe-integer range).
    return value.length > String(MAX_SIGNALWIRE_MEDIA_ITEMS).length ? MAX_SIGNALWIRE_MEDIA_ITEMS : Math.min(Number(value), MAX_SIGNALWIRE_MEDIA_ITEMS);
}

function toInboundMedia(params: Record<string, string>): SignalWireInboundMedia[] {
    const count = BoundedNumMedia(params.NumMedia);
    const media: SignalWireInboundMedia[] = [];
    for (let i = 0; i < count; i++) {
        const url = params[`MediaUrl${i}`];
        if (url) {
            media.push({ Url: url, ContentType: params[`MediaContentType${i}`] ?? null });
        }
    }
    return media;
}

function toInboundNotification(params: Record<string, string>): NormalizedNotification {
    const messageSid = params.MessageSid ?? params.SmsMessageSid ?? null;
    const rawData: SignalWireInboundNotificationData = {
        MessageSid: messageSid,
        AccountSid: params.AccountSid ?? null,
        Media: toInboundMedia(params),
        Params: params,
    };
    const message: GetMessageMessage = {
        From: params.From ?? '',
        To: params.To ?? '',
        ToRecipients: params.To ? [params.To] : [],
        Direction: 'Inbound',
        Body: params.Body ?? '',
        ExternalSystemRecordID: messageSid ?? undefined,
    };
    return {
        Kind: 'message',
        ChangeType: 'created',
        MessageIDs: messageSid ? [messageSid] : [],
        Identifier: params.To,
        Message: message,
        RawData: rawData,
    };
}
