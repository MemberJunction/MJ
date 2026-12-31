import crypto from "node:crypto";
import dns from "node:dns/promises";
import {
    BaseCommunicationProvider,
    BaseMessageResult,
    CompactParsedHeaders,
    ExtractEmailThreadingHeaders,
    InboundBinaryAttachment,
    CreateDomainAuthParams,
    CreateDomainAuthResult,
    CreateDraftParams,
    CreateDraftResult,
    CreateSubscriptionParams,
    DeleteDomainAuthParams,
    DeleteSubscriptionParams,
    DomainDNSRecord,
    ForwardMessageParams,
    ForwardMessageResult,
    GetMessageMessage,
    GetMessagesParams,
    GetMessagesResult,
    MessageResult,
    NormalizedActivityEvent,
    NormalizedActivityEventType,
    NormalizedNotification,
    ParseEmailAddressList,
    ParseNotificationResult,
    ParseRfc5322Headers,
    ProcessedMessage,
    ProviderCredentialsBase,
    ProviderOperation,
    ReplyToMessageParams,
    ReplyToMessageResult,
    resolveCredentialValue,
    ScrubUrlCredentials,
    SubscriptionCapabilities,
    SubscriptionResult,
    validateRequiredCredentials,
    VerifyDomainAuthParams,
    VerifyDomainAuthResult,
    WebhookNotificationInput
} from "@memberjunction/communication-types";
import { RegisterClass } from "@memberjunction/global";
import sgMail, { MailDataRequired } from '@sendgrid/mail';
import { API_KEY } from "./config";
import { LogError, LogStatus } from "@memberjunction/core";
import { DrainResponseBody } from "@memberjunction/network-utils";

/**
 * Credentials for SendGrid email provider.
 *
 * @example
 * ```typescript
 * // Use with SendSingleMessage
 * await provider.SendSingleMessage(message, {
 *     apiKey: 'SG.your-api-key'
 * });
 *
 * // Disable environment fallback
 * await provider.SendSingleMessage(message, {
 *     apiKey: 'SG.your-api-key',
 *     disableEnvironmentFallback: true
 * });
 * ```
 */
export interface SendGridCredentials extends ProviderCredentialsBase {
    /**
     * SendGrid API key. Typically starts with 'SG.'
     * If not provided, falls back to COMMUNICATION_VENDOR_API_KEY__SENDGRID environment variable.
     */
    apiKey?: string;
    /**
     * SendGrid Event Webhook ECDSA public verification key (PEM or base64 SPKI DER).
     * Used by {@link ParseNotification} to verify `X-Twilio-Email-Event-Webhook-Signature`.
     */
    webhookVerificationKey?: string;
    /**
     * When true, skips the 10-minute replay window check (used by queued workers re-verifying
     * signatures that were already validated at HTTP ingress).
     */
    skipReplayWindow?: boolean;
    /**
     * Shared secret embedded as Basic Auth password (`https://mj:<secret>@...`) on SendGrid
     * Inbound Parse webhook URLs. Never logged or stored in subscription records.
     */
    inboundSharedSecret?: string;
    /** Alias for {@link inboundSharedSecret}. */
    webhookSecret?: string;
}

/**
 * Implementation of the SendGrid provider for sending and receiving messages.
 *
 * @remarks
 * SendGrid is a transactional email service. This provider supports:
 * - Sending single messages
 * - Sending to multiple recipients (via engine)
 * - Inbound email via the SendGrid **Inbound Parse Webhook** (push notifications):
 *   - {@link CreateSubscription} / {@link DeleteSubscription} manage the hostname→URL
 *     Inbound Parse mapping via SendGrid's REST API
 *     (`/v3/user/webhooks/parse/settings`).
 *   - {@link ParseNotification} parses the inbound `multipart/form-data` POST that
 *     SendGrid delivers to the consumer's URL. This is INLINE delivery: the POST body
 *     contains the ENTIRE parsed email, so {@link NormalizedNotification.Message} is
 *     populated and there is NO re-fetch (SendGrid has no inbound-retrieval API).
 *
 * It does NOT support:
 * - Fetching messages (no inbox access / no inbound-retrieval API)
 * - Forwarding messages
 * - Replying to messages
 * - Creating drafts
 *
 * ## SECURITY CAVEAT (Inbound Parse)
 * SendGrid Inbound Parse is **unsigned** — there is no cryptographic signature on the
 * inbound POST and no expiry on the registration. Because the message is delivered inline
 * (the payload IS the data path), a forged notification is NOT harmless. Consumers MUST
 * protect the notification endpoint out-of-band: use a hard-to-guess URL secret path
 * and/or network controls (IP allow-listing, private ingress). {@link ParseNotification}
 * therefore always returns `SignatureValid: undefined` (no scheme to verify).
 *
 * @example
 * ```typescript
 * // Using environment credentials (default)
 * await engine.SendSingleMessage('SendGrid', 'Standard Email', message);
 *
 * // Using per-request credentials
 * await engine.SendSingleMessage('SendGrid', 'Standard Email', message, undefined, false, {
 *     apiKey: 'SG.customer-specific-key'
 * });
 * ```
 */
@RegisterClass(BaseCommunicationProvider, 'SendGrid')
export class SendGridProvider extends BaseCommunicationProvider {
    /**
     * Returns the list of operations supported by the SendGrid provider.
     * SendGrid is a transactional email service for OUTBOUND, plus INBOUND via the
     * Inbound Parse Webhook (subscription management + inbound notification parsing).
     * It does NOT support mailbox operations like fetching messages, folders, or
     * attachments (there is no inbound-retrieval API).
     */
    public override getSupportedOperations(): ProviderOperation[] {
        return [
            'SendSingleMessage',
            // Inbound Parse Webhook: register/unregister the hostname→URL mapping and
            // parse the inline multipart/form-data POST SendGrid delivers.
            'CreateSubscription',
            'DeleteSubscription',
            'ParseNotification',
            // Sending Domain Authentication (SPF / DKIM / Return-Path)
            'CreateDomainAuthentication',
            'VerifyDomainAuthentication',
            'DeleteDomainAuthentication'
            // Note: no GetMessages/ForwardMessage/ReplyToMessage/CreateDraft (no inbox).
            // No RenewSubscription — Inbound Parse settings never expire.
        ];
    }

    /**
     * Sends a single message using SendGrid.
     * @param message - The processed message to send
     * @param credentials - Optional SendGrid credentials override
     */
    public async SendSingleMessage(
        message: ProcessedMessage,
        credentials?: SendGridCredentials
    ): Promise<MessageResult> {
        // Resolve credentials: request values override env vars
        const disableFallback = credentials?.disableEnvironmentFallback ?? false;

        const apiKey = resolveCredentialValue(
            credentials?.apiKey,
            API_KEY,
            disableFallback
        );

        // Validate required credentials
        validateRequiredCredentials({ apiKey }, ['apiKey'], 'SendGrid');

        const from: string = message.From;
        // Set API key for this request
        sgMail.setApiKey(apiKey!);

        const msg = this.buildSendGridMessage(message, from);

        // DRY RUN: full pipeline ran (credential resolution/validation + complete SendGrid
        // payload construction above) — stop at the transport boundary, never calling SendGrid.
        if (message.DryRun) {
            LogStatus(`[DryRun] SendGrid: payload constructed for ${msg.to} — external send skipped`);
            return {
                Message: message,
                Success: true,
                Error: '',
                DryRun: true
            };
        }

        try {
            const result = await sgMail.send(msg);
            if (result && result.length > 0 && result[0].statusCode >= 200 && result[0].statusCode < 300) {
                const providerMessageId = extractHeaderCaseInsensitive(result[0].headers, 'x-message-id');
                LogStatus(`Email sent to ${msg.to}: ${result[0].statusCode}`);
                return {
                    Message: message,
                    Success: true,
                    Error: '',
                    ...(providerMessageId ? { ProviderMessageID: providerMessageId } : {})
                };
            }
            else {
                const status = result?.[0]?.statusCode ?? '?';
                const body = safeStringify(result?.[0]?.body);
                LogError(
                    `SendGrid rejected email to ${msg.to} — status ${status}. ` +
                    `From: ${from}. Response: ${body}`
                );
                return {
                    Message: message,
                    Success: false,
                    Error: `SendGrid ${status}: ${body}`
                };
            }
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            const status = (error as { code?: number })?.code ?? '?';
            const body = (error as { response?: { body?: unknown } })?.response?.body;
            const bodyText = safeStringify(body);
            const sendGridMessages = extractSendGridErrorMessages(body);
            const combined =
                sendGridMessages.length > 0
                    ? `SendGrid ${status}: ${sendGridMessages.join('; ')}`
                    : `SendGrid ${status}: ${errorMessage}`;

            LogError(
                `${combined} — sending email to ${msg.to}. ` +
                `From: ${from}. Subject: "${message.Subject ?? '(none)'}". ` +
                `Full SendGrid response body: ${bodyText}`
            );

            return {
                Message: message,
                Success: false,
                Error: combined
            };
        }
    }

    /**
     * Fetches messages from the provider.
     * @remarks SendGrid does not support fetching messages (no inbox access).
     */
    public async GetMessages(
        params: GetMessagesParams,
        credentials?: SendGridCredentials
    ): Promise<GetMessagesResult> {
        throw new Error("SendGridProvider does not support fetching messages");
    }

    /**
     * Forwards a message to another client using the provider.
     * @remarks SendGrid does not support forwarding messages.
     */
    public ForwardMessage(
        params: ForwardMessageParams,
        credentials?: SendGridCredentials
    ): Promise<ForwardMessageResult> {
        throw new Error("SendGridProvider does not support forwarding messages");
    }

    /**
     * Replies to a message using the provider.
     * @remarks SendGrid does not support replying to messages.
     */
    public ReplyToMessage(
        params: ReplyToMessageParams,
        credentials?: SendGridCredentials
    ): Promise<ReplyToMessageResult> {
        throw new Error("SendGridProvider does not support replying to messages");
    }

    /**
     * Creates a draft message using the provider.
     * @remarks SendGrid does not support creating drafts (no mailbox access).
     */
    public async CreateDraft(
        params: CreateDraftParams,
        credentials?: SendGridCredentials
    ): Promise<CreateDraftResult> {
        return {
            Success: false,
            ErrorMessage: 'SendGrid does not support creating draft messages. Drafts are only supported by email providers with mailbox access (Gmail, MS Graph).'
        };
    }

    /**
     * Builds the `@sendgrid/mail` payload from a {@link ProcessedMessage}.
     * Passes `message.Headers` verbatim (never prefixing `X-`), disables SendGrid
     * open/click tracking when MJ first-party tracking is active, and injects only
     * `customArgs: { mj_log_id }` (never PII `CorrelationData`).
     */
    private buildSendGridMessage(message: ProcessedMessage, from: string): MailDataRequired {
        const msg: MailDataRequired = {
            to: message.To,
            from: {
                email: from,
                name: message.FromName
            },
            cc: message.CCRecipients,
            bcc: message.BCCRecipients,
            subject: message.ProcessedSubject,
            text: message.ProcessedBody,
            html: message.ProcessedHTMLBody,
            trackingSettings: this.buildTrackingSettings(message)
        };

        if (message.Headers && Object.keys(message.Headers).length > 0) {
            msg.headers = { ...message.Headers };
        }

        const logId = message.CorrelationLogID;
        if (typeof logId === 'string' && logId.trim().length > 0) {
            msg.customArgs = { mj_log_id: logId };
        }

        if (message.Attachments && message.Attachments.length > 0) {
            msg.attachments = message.Attachments.map((att) => ({
                content: att.ContentBase64,
                filename: att.FileName,
                type: att.ContentType,
                disposition: 'attachment',
            }));
        }

        if (message.SendAt) {
            msg.sendAt = Math.floor(message.SendAt.getTime() / 1000);
        }

        return msg;
    }

    /**
     * Builds `trackingSettings` for SendGrid. Subscription tracking is always disabled;
     * `openTracking` and `clickTracking` are disabled when MJ first-party tracking is active.
     */
    private buildTrackingSettings(message: ProcessedMessage): NonNullable<MailDataRequired['trackingSettings']> {
        const disableTracking = Boolean(message.DisableProviderTracking);

        const settings: NonNullable<MailDataRequired['trackingSettings']> = {
            subscriptionTracking: { enable: false }
        };
        if (disableTracking) {
            settings.openTracking = { enable: false };
            settings.clickTracking = { enable: false };
        }
        return settings;
    }

    // ========================================================================
    // PUSH-NOTIFICATION SUBSCRIPTIONS (Inbound Parse Webhook)
    // SendGrid Inbound Parse is INLINE-mode: the inbound POST carries the full parsed
    // email, so ParseNotification populates NormalizedNotification.Message and there is
    // no re-fetch. Management (create/delete the hostname→URL mapping) rides SendGrid's
    // REST API via the global fetch. The provider is stateless — the consumer persists
    // the hostname (the DELETE key). No RenewSubscription: settings never expire.
    // ========================================================================

    /** SendGrid REST endpoint for the Inbound Parse settings collection. */
    private static readonly PARSE_SETTINGS_URL = 'https://api.sendgrid.com/v3/user/webhooks/parse/settings';

    /**
     * Resolves and validates the SendGrid API key using the same precedence as
     * {@link SendSingleMessage} (request value overrides env, respecting
     * `disableEnvironmentFallback`). Throws when no key can be resolved; callers invoke
     * this inside a try/catch so a missing key surfaces as a `Success: false` result.
     */
    private resolveApiKey(credentials?: SendGridCredentials): string {
        const disableFallback = credentials?.disableEnvironmentFallback ?? false;
        const apiKey = resolveCredentialValue(credentials?.apiKey, API_KEY, disableFallback);
        validateRequiredCredentials({ apiKey }, ['apiKey'], 'SendGrid');
        return apiKey!;
    }

    /**
     * Registers a hostname→URL Inbound Parse mapping with SendGrid so inbound email to
     * `params.Identifier` (the receiving hostname/subdomain, e.g. `parse.example.com`) is
     * POSTed to `params.NotificationUrl`.
     *
     * The returned `SubscriptionID` is the hostname itself — it is the key SendGrid uses
     * for {@link DeleteSubscription}. `ExpiresAt` is always `undefined` (Inbound Parse
     * settings never expire).
     *
     * @param params - Identifier (receiving hostname) and NotificationUrl (https endpoint)
     * @param credentials - Optional SendGrid credentials override for this request
     * @returns Promise<SubscriptionResult> - hostname as SubscriptionID on success
     */
    public override async CreateSubscription(
        params: CreateSubscriptionParams,
        credentials?: SendGridCredentials
    ): Promise<SubscriptionResult> {
        // Fail-fast input validation (before any network call).
        if (!params.Identifier) {
            return { Success: false, ErrorMessage: 'CreateSubscription requires Identifier (the receiving hostname, e.g. "parse.example.com")' };
        }
        if (!params.NotificationUrl || !params.NotificationUrl.toLowerCase().startsWith('https://')) {
            return { Success: false, ErrorMessage: 'NotificationUrl must be an https:// URL' };
        }

        const authUrlResult = this.buildInboundParseWebhookUrl(params.NotificationUrl, credentials);
        if (!authUrlResult.Url) {
            return {
                Success: false,
                ErrorMessage: authUrlResult.ErrorMessage ?? 'Invalid NotificationUrl for SendGrid Inbound Parse'
            };
        }

        try {
            const apiKey = this.resolveApiKey(credentials);
            const resp = await fetch(SendGridProvider.PARSE_SETTINGS_URL, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    hostname: params.Identifier,
                    url: authUrlResult.Url,
                    spam_check: false,
                    send_raw: false
                })
            });

            const text = await resp.text();
            const scrubbedText = ScrubUrlCredentials(text);
            if (!resp.ok) {
                LogError(`SendGrid Inbound Parse create failed for hostname '${params.Identifier}' — status ${resp.status}. Response: ${scrubbedText}`);
                return {
                    Success: false,
                    ErrorMessage: `SendGrid Inbound Parse create failed: ${resp.status} ${scrubbedText}`
                };
            }

            return {
                Success: true,
                SubscriptionID: params.Identifier, // hostname is the DELETE key
                ExpiresAt: undefined,               // Inbound Parse settings never expire
                Result: this.scrubSubscriptionResult(this.safeParseJsonObject(scrubbedText))
            };
        } catch (ex) {
            const scrubbedMessage = ScrubUrlCredentials(ex instanceof Error ? ex.message : String(ex));
            LogError(`Error creating SendGrid Inbound Parse subscription: ${scrubbedMessage}`);
            return {
                Success: false,
                ErrorMessage: `Error creating subscription: ${scrubbedMessage}`
            };
        }
    }

    /**
     * Deletes an Inbound Parse mapping by hostname (`params.SubscriptionID`). Idempotent:
     * a 404 (mapping already gone) is treated as success.
     *
     * @param params - SubscriptionID is the hostname returned by {@link CreateSubscription}
     * @param credentials - Optional SendGrid credentials override for this request
     * @returns Promise<BaseMessageResult> - Result of the delete operation
     */
    public override async DeleteSubscription(
        params: DeleteSubscriptionParams,
        credentials?: SendGridCredentials
    ): Promise<BaseMessageResult> {
        try {
            const apiKey = this.resolveApiKey(credentials);
            const url = `${SendGridProvider.PARSE_SETTINGS_URL}/${encodeURIComponent(params.SubscriptionID)}`;
            const resp = await fetch(url, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${apiKey}` }
            });

            if (resp.ok || resp.status === 404) {
                // 404 = already gone; deletion is idempotent from the consumer's perspective.
                await DrainResponseBody(resp);
                return { Success: true };
            }

            const text = await resp.text();
            LogError(`SendGrid Inbound Parse delete failed for hostname '${params.SubscriptionID}' — status ${resp.status}. Response: ${text}`);
            return {
                Success: false,
                ErrorMessage: `SendGrid Inbound Parse delete failed: ${resp.status} ${text}`
            };
        } catch (ex) {
            LogError('Error deleting SendGrid Inbound Parse subscription', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error deleting subscription: ${ex instanceof Error ? ex.message : String(ex)}`
            };
        }
    }

    /**
     * Parses an inbound SendGrid Inbound Parse notification. PURE: no network calls, and
     * safe on hostile/garbage input — never throws; returns `Success: false` with a 400
     * suggested status on malformed payloads.
     *
     * The body is `multipart/form-data`; the boundary is read from the
     * `content-type` header. The full parsed email is delivered inline, so this populates
     * {@link NormalizedNotification.Message} directly (INLINE mode — no re-fetch).
     *
     * `SignatureValid` is always `undefined`: Inbound Parse has NO signature scheme. See
     * the class-level SECURITY CAVEAT — consumers must protect the endpoint out-of-band.
     *
     * Binary attachment parts are preserved verbatim in `NormalizedNotification.BinaryAttachments`
     * when `RawBodyBuffer` is supplied (with zero UTF-8 coercion), alongside `RawData.attachmentCount`.
     *
     * @param input - Transport-neutral capture of the inbound webhook request
     * @param _credentials - Unused (no signature scheme to verify)
     * @returns Promise<ParseNotificationResult> - One normalized notification, inline Message populated
     */
    public override async ParseNotification(
        input: WebhookNotificationInput,
        credentials?: SendGridCredentials
    ): Promise<ParseNotificationResult> {
        const contentType = extractHeaderCaseInsensitive(input?.Headers, 'content-type') ?? '';
        if (contentType.toLowerCase().includes('application/json')) {
            return this.parseEventWebhook(input, credentials);
        }
        if (!contentType.toLowerCase().includes('multipart/form-data')) {
            return {
                Success: false,
                ErrorMessage: 'Expected multipart/form-data or application/json content-type for SendGrid webhook',
                Notifications: [],
                SuggestedResponseStatus: 400
            };
        }
        return this.parseInboundParseNotification(input);
    }

    /**
     * Parses a SendGrid Event Webhook JSON batch (`application/json`).
     * Verifies the ECDSA signature and 10-minute replay window against `RawBody` when
     * `credentials.webhookVerificationKey` is provided, then normalizes every event into
     * a {@link NormalizedNotification} (`Kind: 'activity'`).
     */
    private parseEventWebhook(
        input: WebhookNotificationInput,
        credentials?: SendGridCredentials
    ): ParseNotificationResult {
        const fail = (msg: string, status = 400, signatureValid?: boolean): ParseNotificationResult => ({
            Success: false,
            ErrorMessage: msg,
            SignatureValid: signatureValid,
            Notifications: [],
            SuggestedResponseStatus: status
        });

        const rawBody = input?.RawBody;
        if (!rawBody || rawBody.trim().length === 0) {
            return fail('Empty notification body');
        }

        const verificationKey = credentials?.webhookVerificationKey;
        if (!verificationKey) {
            return fail('Missing SendGrid Event Webhook verification key', 401, false);
        }
        const sig = extractHeaderCaseInsensitive(input?.Headers, 'x-twilio-email-event-webhook-signature');
        const ts = extractHeaderCaseInsensitive(input?.Headers, 'x-twilio-email-event-webhook-timestamp');
        if (!sig || !ts) {
            return fail('Missing SendGrid Event Webhook signature or timestamp header', 401, false);
        }
        const skipReplayWindow = Boolean(credentials?.skipReplayWindow);
        const verification = VerifySendGridWebhookSignature(
            verificationKey,
            rawBody,
            sig,
            ts,
            Math.floor(Date.now() / 1000),
            skipReplayWindow,
        );
        if (!verification.Valid) {
            return fail(verification.Reason ?? 'Invalid SendGrid Event Webhook signature', 401, false);
        }
        const signatureValid = true;

        let parsed: unknown;
        try {
            parsed = JSON.parse(rawBody);
        } catch (ex) {
            return fail(`Invalid JSON in SendGrid Event Webhook: ${ex instanceof Error ? ex.message : String(ex)}`, 400, signatureValid);
        }

        if (!Array.isArray(parsed)) {
            return fail('Expected JSON array for SendGrid Event Webhook payload', 400, signatureValid);
        }

        const activityEvents: NormalizedActivityEvent[] = [];
        const messageIds = new Set<string>();
        for (const item of parsed) {
            const mapped = mapSendGridEventToActivity(item);
            if (mapped) {
                activityEvents.push(mapped);
                if (mapped.ProviderMessageID) {
                    messageIds.add(mapped.ProviderMessageID);
                }
            }
        }

        const notification: NormalizedNotification = {
            Kind: 'activity',
            MessageIDs: [...messageIds],
            ActivityEvents: activityEvents,
            RawData: parsed
        };

        return {
            Success: true,
            SignatureValid: signatureValid,
            Notifications: [notification],
            SuggestedResponseStatus: 200
        };
    }

    /**
     * Parses a SendGrid Inbound Parse `multipart/form-data` POST into a single inline-message
     * {@link NormalizedNotification}.
     */
    private parseInboundParseNotification(input: WebhookNotificationInput): ParseNotificationResult {
        const fail = (msg: string): ParseNotificationResult => ({
            Success: false,
            ErrorMessage: msg,
            Notifications: [],
            SuggestedResponseStatus: 400
        });

        const contentType = extractHeaderCaseInsensitive(input?.Headers, 'content-type') ?? '';
        const boundary = this.extractBoundary(contentType);
        if (!boundary) {
            return fail('Missing multipart boundary in content-type header');
        }

        const rawBuffer = this.resolveInboundRawBuffer(input);
        if (!rawBuffer || rawBuffer.length === 0) {
            return fail('Empty notification body');
        }

        let fields: Record<string, string>;
        let attachmentCount: number;
        let binaryAttachments: InboundBinaryAttachment[];
        try {
            const parsed = this.parseMultipartFormDataFromBuffer(rawBuffer, boundary);
            fields = parsed.Fields;
            attachmentCount = parsed.AttachmentCount;
            binaryAttachments = parsed.BinaryAttachments;
        } catch (ex) {
            return fail(`Failed to parse multipart body: ${ex instanceof Error ? ex.message : String(ex)}`);
        }

        if (Object.keys(fields).length === 0 && attachmentCount === 0) {
            return fail('No form fields found in multipart body');
        }

        const from = fields['from'] ?? '';
        const to = fields['to'] ?? '';
        const cc = fields['cc'] ?? '';
        const subject = fields['subject'] ?? '';
        const text = fields['text'] ?? '';
        const html = fields['html'] ?? '';

        const parsedHeaders = ParseRfc5322Headers(fields['headers']);
        const compactHeaders = CompactParsedHeaders(parsedHeaders);
        const threading = ExtractEmailThreadingHeaders(compactHeaders);
        const envelopeInfo = this.parseSendGridEnvelope(fields['envelope'], to);

        const rawData: Record<string, unknown> = { ...fields };
        if (attachmentCount > 0) {
            rawData['attachmentCount'] = attachmentCount;
        }
        if (envelopeInfo.EnvelopeFrom !== undefined) {
            rawData['envelopeFrom'] = envelopeInfo.EnvelopeFrom;
        }
        if (envelopeInfo.DeliveryRecipients.length > 0) {
            rawData['envelopeTo'] = envelopeInfo.DeliveryRecipients;
        }

        const message: GetMessageMessage = {
            From: from,
            To: to,
            ToRecipients: ParseEmailAddressList(to),
            CCRecipients: ParseEmailAddressList(cc),
            Subject: subject,
            Body: text || html || '', // INLINE payload — prefer plain text, fall back to HTML
            ...(html ? { HTMLBody: html } : {}),
            ...(threading.InternetMessageID ? { InternetMessageID: threading.InternetMessageID, ExternalSystemRecordID: threading.InternetMessageID } : {}),
            ...(threading.InReplyTo ? { InReplyTo: threading.InReplyTo } : {}),
            ...(threading.References.length > 0 ? { References: threading.References } : {}),
            ...(Object.keys(compactHeaders).length > 0 ? { Headers: compactHeaders } : {}),
        };

        const notification: NormalizedNotification = {
            Kind: 'message',
            ChangeType: 'created',
            MessageIDs: threading.InternetMessageID ? [threading.InternetMessageID] : [],
            Identifier: envelopeInfo.Identifier,
            ...(envelopeInfo.DeliveryRecipients.length > 0 ? { DeliveryRecipients: envelopeInfo.DeliveryRecipients } : {}),
            ...(binaryAttachments.length > 0 ? { BinaryAttachments: binaryAttachments } : {}),
            Message: message,
            RawData: rawData
        };

        return {
            Success: true,
            SignatureValid: undefined, // Inbound Parse is unsigned — no scheme to verify
            Notifications: [notification],
            SuggestedResponseStatus: 200
        };
    }

    /**
     * Returns SendGrid's Inbound Parse subscription capabilities. Inbound Parse settings
     * never expire (no `MaxLifetimeMinutes`), watch only inbound-created messages, need no
     * endpoint validation handshake, are manageable via the REST API, and deliver the full
     * payload inline.
     */
    public override GetSubscriptionCapabilities(): SubscriptionCapabilities {
        return {
            MaxLifetimeMinutes: undefined, // Inbound Parse settings never expire
            SupportedChangeTypes: ['created'],
            RequiresEndpointValidation: false,
            SupportsSubscriptionManagement: true,
            DeliversPayloadInline: true
        };
    }

    /**
     * Standardizes Basic Auth URL construction for SendGrid Inbound Parse webhooks.
     * When `credentials.inboundSharedSecret` or `webhookSecret` is configured and the URL
     * has no userinfo, embeds `mj:<secret>`. Rejects mismatched userinfo fail-closed.
     */
    private buildInboundParseWebhookUrl(
        notificationUrl: string,
        credentials?: SendGridCredentials
    ): { Url?: string; ErrorMessage?: string } {
        let parsed: URL;
        try {
            parsed = new URL(notificationUrl);
        } catch {
            return { ErrorMessage: 'NotificationUrl is not a valid URL' };
        }

        const configuredSecrets = [credentials?.inboundSharedSecret, credentials?.webhookSecret]
            .map((v) => v?.trim() ?? '')
            .filter((v) => v.length > 0);

        if (parsed.username || parsed.password) {
            if (configuredSecrets.length === 0) {
                return { Url: parsed.toString() };
            }
            const decodedPassword = this.safeDecodeUriComponent(parsed.password);
            if (decodedPassword && configuredSecrets.includes(decodedPassword)) {
                return { Url: parsed.toString() };
            }
            return {
                ErrorMessage:
                    'NotificationUrl contains Basic Auth credentials that do not match the configured inboundSharedSecret/webhookSecret.'
            };
        }

        if (configuredSecrets.length > 0) {
            parsed.username = 'mj';
            parsed.password = configuredSecrets[0];
        }
        return { Url: parsed.toString() };
    }

    private safeDecodeUriComponent(value: string): string {
        try {
            return decodeURIComponent(value);
        } catch {
            return value;
        }
    }

    private scrubSubscriptionResult(
        result: Record<string, unknown> | undefined
    ): Record<string, unknown> | undefined {
        if (!result) {
            return undefined;
        }
        const cleaned: Record<string, unknown> = { ...result };
        if (typeof cleaned['url'] === 'string') {
            cleaned['url'] = ScrubUrlCredentials(cleaned['url']);
        }
        return cleaned;
    }

    /**
     * Resolves raw webhook payload bytes, preferring `RawBodyBuffer` to avoid UTF-8 coercion
     * of binary multipart attachments.
     */
    private resolveInboundRawBuffer(input: WebhookNotificationInput | undefined): Buffer | null {
        if (input?.RawBodyBuffer && input.RawBodyBuffer.byteLength > 0) {
            return Buffer.from(input.RawBodyBuffer.buffer, input.RawBodyBuffer.byteOffset, input.RawBodyBuffer.byteLength);
        }
        if (input?.RawBody && input.RawBody.trim().length > 0) {
            return Buffer.from(input.RawBody, 'utf8');
        }
        return null;
    }

    /**
     * Extracts the multipart boundary from a `content-type` header value. Handles both
     * quoted (`boundary="xyz"`) and unquoted (`boundary=xyz`) forms. Returns `undefined`
     * when no boundary is present.
     */
    private extractBoundary(contentType: string): string | undefined {
        const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
        return match?.[1] ?? match?.[2] ?? undefined;
    }

    /**
     * Binary-safe `multipart/form-data` parser operating directly on `Buffer` slices.
     * Text form fields are UTF-8 decoded into `Fields`; file attachment parts (carrying
     * `filename=` or `filename*=`) are preserved verbatim as `Uint8Array` bytes in
     * `BinaryAttachments` with zero UTF-8 coercion.
     */
    private parseMultipartFormDataFromBuffer(
        rawBuffer: Buffer,
        boundary: string
    ): {
        Fields: Record<string, string>;
        AttachmentCount: number;
        BinaryAttachments: InboundBinaryAttachment[];
    } {
        const fields: Record<string, string> = {};
        const binaryAttachments: InboundBinaryAttachment[] = [];
        let attachmentCount = 0;
        const parts = this.extractMultipartPartBuffers(rawBuffer, boundary);

        for (const part of parts) {
            const split = this.splitPartHeadersAndBody(part);
            if (!split) {
                continue;
            }

            const headerText = split.HeaderBuf.toString('utf8');
            const bodyBuf = split.BodyBuf;
            const disposition = this.parsePartContentDisposition(headerText);
            if (!disposition) {
                continue;
            }

            if (disposition.FileName !== undefined) {
                attachmentCount++;
                binaryAttachments.push({
                    FileName: disposition.FileName,
                    ContentType: this.extractPartHeader(headerText, 'content-type') ?? 'application/octet-stream',
                    ContentBytes: Uint8Array.from(bodyBuf),
                    ...(disposition.ContentID ? { ContentID: disposition.ContentID } : {}),
                    FieldName: disposition.FieldName,
                });
                continue;
            }

            fields[disposition.FieldName] = bodyBuf.toString('utf8');
        }

        return { Fields: fields, AttachmentCount: attachmentCount, BinaryAttachments: binaryAttachments };
    }

    /**
     * RFC 2046 §5.1.1 binary-safe multipart delimiter-line scanner.
     * Matches `--<boundary>` ONLY when preceded by start-of-body or a line break (`\r\n` or `\n`)
     * and followed by optional transport padding (`[ \t]*`) + line break, `--` (closing delimiter),
     * or end-of-buffer. Embedded boundary-like bytes inside binary attachments are never split.
     */
    private extractMultipartPartBuffers(buf: Buffer, boundary: string): Buffer[] {
        const delimiter = Buffer.from(`--${boundary}`, 'latin1');
        const matches: Array<{ PartEnd: number; NextStart: number; IsClosing: boolean }> = [];
        let searchPos = 0;
        let requireCrLf: boolean | null = null;

        while (searchPos <= buf.length - delimiter.length) {
            const idx = buf.indexOf(delimiter, searchPos);
            if (idx === -1) {
                break;
            }
            const lineStartCheck = this.checkPrecedingLineBreak(buf, idx, requireCrLf === true);
            const afterIdx = idx + delimiter.length;
            const suffixCheck = this.checkFollowingDelimiterLineEnd(buf, afterIdx, requireCrLf === true);
            if (lineStartCheck.Valid && suffixCheck.Valid) {
                if (requireCrLf === null && !suffixCheck.IsClosing) {
                    // Lock line-ending framing from the first valid delimiter line so bare LF inside
                    // CRLF-framed binary attachment bytes cannot trigger a false boundary split.
                    requireCrLf = suffixCheck.UsedCrLf;
                }
                matches.push({
                    PartEnd: lineStartCheck.PartEnd,
                    NextStart: suffixCheck.NextStart,
                    IsClosing: suffixCheck.IsClosing,
                });
                searchPos = suffixCheck.NextStart;
                if (suffixCheck.IsClosing) {
                    break;
                }
            } else {
                searchPos = idx + 1;
            }
        }

        const parts: Buffer[] = [];
        for (let i = 0; i < matches.length - 1; i++) {
            const current = matches[i];
            const next = matches[i + 1];
            if (current.IsClosing) {
                break;
            }
            if (next.PartEnd >= current.NextStart) {
                parts.push(buf.subarray(current.NextStart, next.PartEnd));
            }
        }
        return parts;
    }

    private checkPrecedingLineBreak(
        buf: Buffer,
        idx: number,
        requireCrLf: boolean
    ): { Valid: boolean; PartEnd: number } {
        if (idx === 0) {
            return { Valid: true, PartEnd: 0 };
        }
        if (idx >= 2 && buf[idx - 2] === 0x0d && buf[idx - 1] === 0x0a) {
            return { Valid: true, PartEnd: idx - 2 };
        }
        if (!requireCrLf && buf[idx - 1] === 0x0a) {
            return { Valid: true, PartEnd: idx - 1 };
        }
        return { Valid: false, PartEnd: idx };
    }

    private checkFollowingDelimiterLineEnd(
        buf: Buffer,
        afterIdx: number,
        requireCrLf: boolean
    ): { Valid: boolean; NextStart: number; IsClosing: boolean; UsedCrLf: boolean } {
        if (afterIdx + 2 <= buf.length && buf[afterIdx] === 0x2d && buf[afterIdx + 1] === 0x2d) {
            let pos = afterIdx + 2;
            while (pos < buf.length && (buf[pos] === 0x20 || buf[pos] === 0x09)) {
                pos++;
            }
            if (pos === buf.length) {
                return { Valid: true, NextStart: pos, IsClosing: true, UsedCrLf: false };
            }
            if (pos + 1 < buf.length && buf[pos] === 0x0d && buf[pos + 1] === 0x0a) {
                return { Valid: true, NextStart: pos + 2, IsClosing: true, UsedCrLf: true };
            }
            if (!requireCrLf && buf[pos] === 0x0a) {
                return { Valid: true, NextStart: pos + 1, IsClosing: true, UsedCrLf: false };
            }
            return { Valid: false, NextStart: afterIdx, IsClosing: false, UsedCrLf: false };
        }

        let pos = afterIdx;
        while (pos < buf.length && (buf[pos] === 0x20 || buf[pos] === 0x09)) {
            pos++;
        }
        if (pos + 1 < buf.length && buf[pos] === 0x0d && buf[pos + 1] === 0x0a) {
            return { Valid: true, NextStart: pos + 2, IsClosing: false, UsedCrLf: true };
        }
        if (!requireCrLf && pos < buf.length && buf[pos] === 0x0a) {
            return { Valid: true, NextStart: pos + 1, IsClosing: false, UsedCrLf: false };
        }
        return { Valid: false, NextStart: afterIdx, IsClosing: false, UsedCrLf: false };
    }

    private splitPartHeadersAndBody(part: Buffer): { HeaderBuf: Buffer; BodyBuf: Buffer } | null {
        const crlfSep = Buffer.from('\r\n\r\n', 'latin1');
        const crlfIdx = part.indexOf(crlfSep);
        if (crlfIdx !== -1) {
            return { HeaderBuf: part.subarray(0, crlfIdx), BodyBuf: part.subarray(crlfIdx + 4) };
        }
        const lfSep = Buffer.from('\n\n', 'latin1');
        const lfIdx = part.indexOf(lfSep);
        if (lfIdx !== -1) {
            return { HeaderBuf: part.subarray(0, lfIdx), BodyBuf: part.subarray(lfIdx + 2) };
        }
        return null;
    }

    private parsePartContentDisposition(
        headerText: string
    ): { FieldName: string; FileName?: string; ContentID?: string } | null {
        const disposition = /content-disposition:\s*form-data;([^\r\n]*)/i.exec(headerText);
        if (!disposition) {
            return null;
        }
        const params = disposition[1];
        const nameMatch = /\bname="([^"]*)"/i.exec(params);
        if (!nameMatch) {
            return null;
        }
        const filenameExtMatch = /\bfilename\*=([^;\r\n]+)/i.exec(params);
        const filenameMatch = /\bfilename="([^"]*)"/i.exec(params) ?? /\bfilename=([^;\s\r\n]+)/i.exec(params);
        let fileName: string | undefined;
        if (filenameExtMatch) {
            const rawExt = filenameExtMatch[1].trim().replace(/^"(.*)"$/, '$1');
            const parts = rawExt.split("''");
            fileName = parts.length >= 2 ? this.safeDecodeUriComponent(parts.slice(1).join("''")) : rawExt;
        } else if (filenameMatch) {
            fileName = filenameMatch[1];
        }
        const rawCid = this.extractPartHeader(headerText, 'content-id');
        const contentID = rawCid ? rawCid.replace(/^<+|>+$/g, '').trim() : undefined;
        return {
            FieldName: nameMatch[1],
            ...(fileName !== undefined ? { FileName: fileName } : {}),
            ...(contentID ? { ContentID: contentID } : {}),
        };
    }

    private extractPartHeader(headerText: string, headerName: string): string | undefined {
        const lines = headerText.replace(/\r\n/g, '\n').split('\n');
        const target = `${headerName.toLowerCase()}:`;
        for (const line of lines) {
            if (line.toLowerCase().startsWith(target)) {
                return line.slice(target.length).trim();
            }
        }
        return undefined;
    }

    /**
     * Parses SendGrid's `envelope` JSON (`{ "to": [...], "from": "..." }`) into all normalized
     * SMTP delivery recipients, the primary identifier, and the SMTP `envelope.from`.
     * Falls back to parsing the `to` header when `envelope` is absent or malformed.
     */
    private parseSendGridEnvelope(
        envelope: string | undefined,
        toField: string
    ): { Identifier?: string; DeliveryRecipients: string[]; EnvelopeFrom?: string } {
        const recipients: string[] = [];
        const seen = new Set<string>();
        let envelopeFrom: string | undefined;

        const addRecipient = (raw: string): void => {
            const parsed = ParseEmailAddressList(raw);
            const candidates = parsed.length > 0 ? parsed : [raw.trim()];
            for (const candidate of candidates) {
                const normalized = candidate.trim().toLowerCase();
                if (normalized && normalized.includes('@') && !seen.has(normalized)) {
                    seen.add(normalized);
                    recipients.push(normalized);
                }
            }
        };

        if (envelope) {
            try {
                const parsed: unknown = JSON.parse(envelope);
                if (parsed && typeof parsed === 'object') {
                    const obj = parsed as { to?: unknown; from?: unknown };
                    if (typeof obj.from === 'string') {
                        envelopeFrom = obj.from;
                    }
                    if (Array.isArray(obj.to)) {
                        for (const entry of obj.to) {
                            if (typeof entry === 'string') {
                                addRecipient(entry);
                            }
                        }
                    } else if (typeof obj.to === 'string') {
                        addRecipient(obj.to);
                    }
                }
            } catch {
                // Fall through to raw 'to' field below
            }
        }

        if (recipients.length === 0 && toField) {
            addRecipient(toField);
        }

        return {
            Identifier: recipients[0] ?? (toField || undefined),
            DeliveryRecipients: recipients,
            ...(envelopeFrom !== undefined ? { EnvelopeFrom: envelopeFrom } : {}),
        };
    }

        private safeParseJsonObject(text: string): Record<string, unknown> | undefined {
        if (!text) {
            return undefined;
        }
        try {
            const parsed: unknown = JSON.parse(text);
            return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
        } catch {
            return undefined;
        }
    }

    // ========================================================================
    // SENDING DOMAIN AUTHENTICATION & SUPPRESSION SYNC
    // ========================================================================

    private static readonly WHITELABEL_DOMAINS_URL = 'https://api.sendgrid.com/v3/whitelabel/domains';
    private static readonly SUPPRESSION_BASE_URL = 'https://api.sendgrid.com/v3/suppression';
    private static readonly GLOBAL_UNSUB_URL = 'https://api.sendgrid.com/v3/asm/suppressions/global';

    /**
     * Registers a sending domain with SendGrid (`/v3/whitelabel/domains`) and returns
     * the required CNAME/TXT DNS records for DKIM, SPF, and Return-Path.
     */
    public override async CreateDomainAuthentication(
        params: CreateDomainAuthParams,
        credentials?: SendGridCredentials
    ): Promise<CreateDomainAuthResult> {
        if (!params.Domain) {
            return { Success: false, ErrorMessage: 'CreateDomainAuthentication requires Domain', DNSRecords: [] };
        }
        try {
            const apiKey = this.resolveApiKey(credentials);
            const payload: Record<string, unknown> = {
                domain: params.Domain,
                automatic_security: params.AutomaticSecurity ?? true
            };
            if (params.Subdomain?.trim()) {
                payload['subdomain'] = params.Subdomain.trim();
            }
            if (params.CustomDkimSelector?.trim()) {
                payload['custom_dkim_selector'] = params.CustomDkimSelector.trim();
            }
            if (typeof params.CustomSpf === 'boolean') {
                payload['custom_spf'] = params.CustomSpf;
            }
            if (typeof params.Default === 'boolean') {
                payload['default'] = params.Default;
            }
            const resp = await fetch(SendGridProvider.WHITELABEL_DOMAINS_URL, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const text = await resp.text();
            if (!resp.ok) {
                return { Success: false, ErrorMessage: `SendGrid domain create failed: ${resp.status} ${text}`, DNSRecords: [] };
            }
            const data = this.safeParseJsonObject(text) as SendGridDomainCreateResponse | undefined;
            return {
                Success: true,
                ProviderDomainID: data?.id !== undefined ? String(data.id) : undefined,
                DNSRecords: mapSendGridDnsRecords(data?.dns)
            };
        } catch (ex) {
            return {
                Success: false,
                ErrorMessage: `Error creating domain authentication: ${ex instanceof Error ? ex.message : String(ex)}`,
                DNSRecords: []
            };
        }
    }

    /**
     * Validates a previously registered SendGrid domain (`/v3/whitelabel/domains/:id/validate`)
     * and performs a `_dmarc.<domain>` TXT DNS lookup to verify DMARC policy presence.
     *
     * The validate endpoint reports only a valid flag and a reason per record, so the records'
     * real hosts and values are read from the domain itself (`GET /v3/whitelabel/domains/:id`)
     * and annotated with the validation results. If that read fails, no SendGrid records are
     * returned (only DMARC) — never placeholders, which a caller would store over the real ones.
     */
    public override async VerifyDomainAuthentication(
        params: VerifyDomainAuthParams,
        credentials?: SendGridCredentials
    ): Promise<VerifyDomainAuthResult> {
        if (!params.ProviderDomainID || !params.Domain) {
            return { Success: false, ErrorMessage: 'VerifyDomainAuthentication requires ProviderDomainID and Domain', Verified: false, DNSRecords: [] };
        }
        try {
            const apiKey = this.resolveApiKey(credentials);
            const domainUrl = `${SendGridProvider.WHITELABEL_DOMAINS_URL}/${encodeURIComponent(params.ProviderDomainID)}`;
            const resp = await fetch(`${domainUrl}/validate`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
            });
            const text = await resp.text();
            if (!resp.ok) {
                return { Success: false, ErrorMessage: `SendGrid domain validate failed: ${resp.status} ${text}`, Verified: false, DNSRecords: [] };
            }
            const data = this.safeParseJsonObject(text) as SendGridDomainValidateResponse | undefined;
            const records = await this.readDomainDnsRecords(domainUrl, apiKey, data?.validation_results);
            const dmarcRecord = await checkDmarcTxtRecord(params.Domain);
            records.push(dmarcRecord);
            const verified = Boolean(data?.valid) && dmarcRecord.Validated;
            return { Success: true, Verified: verified, DNSRecords: records };
        } catch (ex) {
            return {
                Success: false,
                ErrorMessage: `Error verifying domain authentication: ${ex instanceof Error ? ex.message : String(ex)}`,
                Verified: false,
                DNSRecords: []
            };
        }
    }

    /**
     * Reads a registered domain's DNS records with their real hosts and values, annotated with the
     * validation results. Returns an empty list when the domain cannot be read.
     */
    private async readDomainDnsRecords(
        domainUrl: string,
        apiKey: string,
        validation: SendGridDomainValidateResponse['validation_results'],
    ): Promise<DomainDNSRecord[]> {
        const resp = await fetch(domainUrl, {
            method: 'GET',
            headers: { 'Authorization': `Bearer ${apiKey}` }
        });
        if (!resp.ok) {
            await DrainResponseBody(resp);
            return [];
        }
        const domain = this.safeParseJsonObject(await resp.text()) as SendGridDomainCreateResponse | undefined;
        return mapSendGridDnsRecords(domain?.dns, validation);
    }

    /**
     * Deletes a sending domain authentication registration from SendGrid.
     * Idempotent: treats 404 (already deleted) as success.
     */
    public override async DeleteDomainAuthentication(
        params: DeleteDomainAuthParams,
        credentials?: SendGridCredentials
    ): Promise<BaseMessageResult> {
        if (!params.ProviderDomainID) {
            return { Success: false, ErrorMessage: 'DeleteDomainAuthentication requires ProviderDomainID' };
        }
        try {
            const apiKey = this.resolveApiKey(credentials);
            const url = `${SendGridProvider.WHITELABEL_DOMAINS_URL}/${encodeURIComponent(params.ProviderDomainID)}`;
            const resp = await fetch(url, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${apiKey}` }
            });
            if (resp.ok || resp.status === 404) {
                await DrainResponseBody(resp);
                return { Success: true };
            }
            const text = await resp.text();
            return { Success: false, ErrorMessage: `SendGrid domain delete failed: ${resp.status} ${text}` };
        } catch (ex) {
            return { Success: false, ErrorMessage: `Error deleting domain authentication: ${ex instanceof Error ? ex.message : String(ex)}` };
        }
    }

    /**
     * Clears a SendGrid suppression entry for `email` when MJ revokes a block.
     * When `suppressionType` is omitted, clears across bounces, blocks, invalid_emails,
     * spam_reports, and global unsubscribes. Idempotent on 404.
     */
    public async RemoveSuppression(
        email: string,
        suppressionType?: SendGridSuppressionType,
        credentials?: SendGridCredentials
    ): Promise<BaseMessageResult> {
        const normalized = email.trim().toLowerCase();
        if (!normalized) {
            return { Success: false, ErrorMessage: 'RemoveSuppression requires a non-empty email address' };
        }
        try {
            const apiKey = this.resolveApiKey(credentials);
            const types: SendGridSuppressionType[] = suppressionType
                ? [suppressionType]
                : ['bounces', 'blocks', 'invalid_emails', 'spam_reports', 'unsubscribes'];

            for (const type of types) {
                const url = buildSuppressionDeleteUrl(type, normalized);
                const resp = await fetch(url, {
                    method: 'DELETE',
                    headers: { 'Authorization': `Bearer ${apiKey}` }
                });
                if (resp.ok || resp.status === 404) {
                    await DrainResponseBody(resp);
                    continue;
                }
                const text = await resp.text();
                return { Success: false, ErrorMessage: `SendGrid suppression delete (${type}) failed: ${resp.status} ${text}` };
            }
            return { Success: true };
        } catch (ex) {
            return { Success: false, ErrorMessage: `Error removing suppression: ${ex instanceof Error ? ex.message : String(ex)}` };
        }
    }
}

/**
 * The SendGrid suppression lists {@link SendGridProvider.RemoveSuppression} can clear.
 * `'unsubscribes'` is the global unsubscribe list.
 */
export type SendGridSuppressionType = 'bounces' | 'blocks' | 'spam_reports' | 'invalid_emails' | 'unsubscribes';

/**
 * Maps an already-verified array of raw SendGrid webhook event objects into NormalizedActivityEvent[].
 */
export function NormalizeSendGridWebhookEvents(items: unknown[]): NormalizedActivityEvent[] {
    const out: NormalizedActivityEvent[] = [];
    for (const item of items) {
        const mapped = mapSendGridEventToActivity(item);
        if (mapped) {
            out.push(mapped);
        }
    }
    return out;
}

/** How far a SendGrid webhook timestamp may be from the receiver's clock, in seconds (10 minutes). */
export const SENDGRID_WEBHOOK_REPLAY_WINDOW_SECONDS = 600;

/**
 * Checks a SendGrid Event Webhook timestamp header: that it parses, and (unless `skipReplayWindow`)
 * that it falls within {@link SENDGRID_WEBHOOK_REPLAY_WINDOW_SECONDS} of `nowSeconds`.
 *
 * Cheap and key-free, so a receiver can run it before loading a verification key and reject a
 * stale or malformed request without touching credentials.
 */
export function CheckSendGridWebhookTimestamp(
    timestampHeader: string,
    nowSeconds: number = Math.floor(Date.now() / 1000),
    skipReplayWindow: boolean = false,
): { Valid: boolean; Reason?: string } {
    const parsedTs = Number(timestampHeader);
    if (!Number.isFinite(parsedTs) || timestampHeader.trim().length === 0) {
        return { Valid: false, Reason: 'Invalid webhook timestamp header' };
    }
    if (!skipReplayWindow && Math.abs(nowSeconds - parsedTs) > SENDGRID_WEBHOOK_REPLAY_WINDOW_SECONDS) {
        return { Valid: false, Reason: 'Webhook timestamp outside 10-minute replay window' };
    }
    return { Valid: true };
}

/**
 * Verifies a SendGrid Event Webhook ECDSA P-256 signature and 10-minute replay window
 * over the exact raw request body (`timestamp + rawBody`).
 */
export function VerifySendGridWebhookSignature(
    publicKey: string,
    rawBody: string | Buffer,
    signatureBase64: string,
    timestampHeader: string,
    nowSeconds: number = Math.floor(Date.now() / 1000),
    skipReplayWindow: boolean = false,
): { Valid: boolean; Reason?: string } {
    const timestampCheck = CheckSendGridWebhookTimestamp(timestampHeader, nowSeconds, skipReplayWindow);
    if (!timestampCheck.Valid) {
        return timestampCheck;
    }
    try {
        const keyInput = publicKey.includes('-----BEGIN')
            ? publicKey
            : crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
        const verifier = crypto.createVerify('SHA256');
        verifier.update(timestampHeader);
        verifier.update(rawBody);
        verifier.end();
        const valid = verifier.verify(keyInput, signatureBase64, 'base64');
        return valid ? { Valid: true } : { Valid: false, Reason: 'ECDSA signature mismatch' };
    } catch (ex) {
        return { Valid: false, Reason: `Signature verification error: ${ex instanceof Error ? ex.message : String(ex)}` };
    }
}

/**
 * Shape SendGrid returns in `error.response.body` on 4xx/5xx — e.g.,
 * `{ errors: [{ message, field, help }], id, ... }`. We keep this loose because
 * SendGrid occasionally adds or omits fields between API versions.
 */
interface SendGridErrorBody {
    errors?: Array<{ message?: string; field?: string | null; help?: string | null }>;
}

/**
 * Pull human-readable messages out of the SendGrid error body. Returns an
 * empty array when the body doesn't match the expected shape (e.g., proxy
 * error, HTML, malformed JSON) so the caller can fall back to the raw string.
 */
function extractSendGridErrorMessages(body: unknown): string[] {
    if (!body || typeof body !== 'object') return [];
    const errors = (body as SendGridErrorBody).errors;
    if (!Array.isArray(errors)) return [];
    return errors
        .map((e) => {
            const parts: string[] = [];
            if (e.message) parts.push(e.message);
            if (e.field) parts.push(`field=${e.field}`);
            if (e.help) parts.push(`help=${e.help}`);
            return parts.join(' ');
        })
        .filter((s) => s.length > 0);
}

/**
 * `JSON.stringify` that never throws — important in logging paths where a
 * circular reference in the response object would otherwise replace a useful
 * error with a secondary crash.
 */
function safeStringify(value: unknown): string {
    if (value === undefined) return 'undefined';
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

function extractHeaderCaseInsensitive(
    headers: Record<string, string | string[] | undefined> | undefined,
    target: string
): string | undefined {
    if (!headers) return undefined;
    const lowerTarget = target.toLowerCase();
    for (const [key, val] of Object.entries(headers)) {
        if (key.toLowerCase() === lowerTarget) {
            if (typeof val === 'string') return val;
            if (Array.isArray(val) && val.length > 0) return val[0];
        }
    }
    return undefined;
}

function buildSuppressionDeleteUrl(type: SendGridSuppressionType, normalizedEmail: string): string {
    const encoded = encodeURIComponent(normalizedEmail);
    if (type === 'unsubscribes') {
        return `https://api.sendgrid.com/v3/asm/suppressions/global/${encoded}`;
    }
    return `https://api.sendgrid.com/v3/suppression/${type}/${encoded}`;
}

interface SendGridWebhookEventPayload {
    email?: string;
    timestamp?: number;
    event?: string;
    sg_event_id?: string;
    sg_message_id?: string;
    mj_log_id?: string;
    sg_machine_open?: boolean;
    url?: string;
    ip?: string;
    useragent?: string;
    reason?: string;
    status?: string;
    type?: string;
    bounce_classification?: string;
}

function mapSendGridEventToActivity(raw: unknown): NormalizedActivityEvent | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const ev = raw as SendGridWebhookEventPayload;
    const eventType = mapSendGridEventType(ev);
    if (!eventType) return undefined;

    const activity: NormalizedActivityEvent = {
        CommunicationProviderID: '',
        NormalizedAddress: typeof ev.email === 'string' ? ev.email.trim().toLowerCase() : '',
        EventType: eventType,
        OccurredAt: typeof ev.timestamp === 'number' ? new Date(ev.timestamp * 1000) : new Date(),
        IsMachineEvent: ev.event === 'open' ? Boolean(ev.sg_machine_open) : false,
        RawPayload: raw as Record<string, unknown>
    };

    if (typeof ev.mj_log_id === 'string' && ev.mj_log_id.length > 0) activity.CommunicationLogID = ev.mj_log_id;
    if (typeof ev.sg_event_id === 'string') activity.ProviderEventID = ev.sg_event_id;
    if (typeof ev.sg_message_id === 'string') activity.ProviderMessageID = ev.sg_message_id;
    if (typeof ev.url === 'string') activity.TargetURL = ev.url;
    if (typeof ev.ip === 'string') activity.IPAddress = ev.ip;
    if (typeof ev.useragent === 'string') activity.UserAgent = ev.useragent;
    if (typeof ev.status === 'string') activity.BounceCode = ev.status;
    if (typeof ev.reason === 'string') activity.BounceReason = ev.reason;
    if (ev.event === 'dropped') activity.DropReason = mapSendGridDropReason(ev.reason);

    return activity;
}

function mapSendGridEventType(ev: SendGridWebhookEventPayload): NormalizedActivityEventType | undefined {
    switch (ev.event) {
        case 'processed':
            return 'Queued';
        case 'delivered':
            return 'Delivered';
        case 'deferred':
            return 'Deferred';
        case 'bounce':
            return mapSendGridBounceType(ev);
        case 'dropped':
            return 'Dropped';
        case 'open':
            return 'Opened';
        case 'click':
            return 'Clicked';
        case 'spamreport':
            return 'Spam Complaint';
        case 'unsubscribe':
        case 'group_unsubscribe':
            return 'Unsubscribed';
        default:
            return undefined;
    }
}

const SOFT_BOUNCE_CLASSIFICATIONS = new Set([
    'technical',
    'technical failure',
    'content',
    'reputation',
    'frequency/volume',
    'frequency or volume too high',
    'mailbox unavailable',
    'soft'
]);

function mapSendGridBounceType(ev: SendGridWebhookEventPayload): 'Hard Bounce' | 'Soft Bounce' {
    const classification = ev.bounce_classification?.trim().toLowerCase();
    if (classification === 'invalid address' || classification === 'hard') {
        return 'Hard Bounce';
    }
    if (classification && SOFT_BOUNCE_CLASSIFICATIONS.has(classification)) {
        return 'Soft Bounce';
    }
    const bounceType = ev.type?.trim().toLowerCase();
    if (bounceType === 'blocked' || bounceType === 'soft') {
        return 'Soft Bounce';
    }
    if (bounceType === 'bounce' || bounceType === 'hard') {
        return 'Hard Bounce';
    }
    if (typeof ev.status === 'string' && ev.status.startsWith('4')) {
        return 'Soft Bounce';
    }
    return 'Hard Bounce';
}

function mapSendGridDropReason(reason: string | undefined): string | undefined {
    if (!reason) return undefined;
    const lower = reason.trim().toLowerCase();
    if (lower.includes('invalid')) return 'Invalid';
    if (lower.includes('bounced')) return 'Bounced Address';
    if (lower.includes('unsubscribed')) return 'Unsubscribed Address';
    if (lower.includes('spam')) return 'Spam Reporting Address';
    return reason;
}

interface SendGridDnsEntry {
    host?: string;
    type?: string;
    data?: string;
    valid?: boolean;
}

interface SendGridDomainCreateResponse {
    id?: number | string;
    dns?: {
        mail_cname?: SendGridDnsEntry;
        mail_server?: SendGridDnsEntry;
        subdomain_spf?: SendGridDnsEntry;
        dkim1?: SendGridDnsEntry;
        dkim2?: SendGridDnsEntry;
        dkim?: SendGridDnsEntry;
        spf?: SendGridDnsEntry;
    };
}

interface SendGridValidationEntry {
    valid?: boolean;
    reason?: string | null;
}

interface SendGridDomainValidateResponse {
    valid?: boolean;
    validation_results?: {
        mail_cname?: SendGridValidationEntry;
        mail_server?: SendGridValidationEntry;
        subdomain_spf?: SendGridValidationEntry;
        dkim1?: SendGridValidationEntry;
        dkim2?: SendGridValidationEntry;
        dkim?: SendGridValidationEntry;
        spf?: SendGridValidationEntry;
    };
}

function mapSendGridDnsRecords(
    dnsMap: SendGridDomainCreateResponse['dns'],
    validation?: SendGridDomainValidateResponse['validation_results'],
): DomainDNSRecord[] {
    if (!dnsMap) return [];
    const entries: Array<[keyof NonNullable<SendGridDomainCreateResponse['dns']>, DomainDNSRecord['Purpose']]> = [
        ['mail_cname', 'ReturnPath'],
        ['mail_server', 'ReturnPath'],
        ['dkim1', 'DKIM'],
        ['dkim2', 'DKIM'],
        ['dkim', 'DKIM'],
        ['spf', 'SPF'],
        ['subdomain_spf', 'SPF']
    ];
    const records: DomainDNSRecord[] = [];
    for (const [key, purpose] of entries) {
        const entry = dnsMap[key];
        if (!entry?.host || !entry?.data) continue;
        const upperType = entry.type?.toUpperCase();
        const recordType: DomainDNSRecord['Type'] =
            upperType === 'TXT' || upperType === 'MX' ? upperType : 'CNAME';
        const result = validation?.[key];
        records.push({
            Type: recordType,
            Purpose: purpose,
            Host: entry.host,
            Value: entry.data,
            Validated: result ? Boolean(result.valid) : Boolean(entry.valid),
            ...(result?.reason ? { LastError: result.reason } : {})
        });
    }
    return records;
}

async function checkDmarcTxtRecord(domain: string): Promise<DomainDNSRecord> {
    const host = `_dmarc.${domain}`;
    try {
        const txtRecords = await dns.resolveTxt(host);
        const flattened = txtRecords.map((chunks) => chunks.join(''));
        const dmarc = flattened.find((val) => val.trim().toLowerCase().startsWith('v=dmarc1'));
        if (dmarc) {
            return { Type: 'TXT', Purpose: 'DMARC', Host: host, Value: dmarc, Validated: true };
        }
        return {
            Type: 'TXT',
            Purpose: 'DMARC',
            Host: host,
            Value: '',
            Validated: false,
            LastError: 'No valid v=DMARC1 TXT record found'
        };
    } catch (ex) {
        return {
            Type: 'TXT',
            Purpose: 'DMARC',
            Host: host,
            Value: '',
            Validated: false,
            LastError: ex instanceof Error ? ex.message : String(ex)
        };
    }
}