import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import {
    BaseCommunicationProvider,
    BaseMessageResult,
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
    ProcessedMessage,
    ProviderCredentialsBase,
    ProviderOperation,
    ReplyToMessageParams,
    ReplyToMessageResult,
    resolveCredentialValue,
    SubscriptionCapabilities,
    SubscriptionResult,
    validateRequiredCredentials,
    VerifyDomainAuthParams,
    VerifyDomainAuthResult,
    WebhookNotificationInput,
} from '@memberjunction/communication-types';
import { LogError, LogStatus } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { DrainResponseBody } from '@memberjunction/network-utils';
import { ACCOUNT_TOKEN, MESSAGE_STREAM, SERVER_TOKEN, WEBHOOK_SECRET } from './config.js';

/**
 * Credentials for the Postmark email provider.
 *
 * @example
 * ```typescript
 * await provider.SendSingleMessage(message, {
 *     serverToken: 'your-postmark-server-token'
 * });
 * ```
 */
export interface PostmarkCredentials extends ProviderCredentialsBase {
    /**
     * Postmark Server API token (`X-Postmark-Server-Token`).
     * Falls back to `apiKey`, then `COMMUNICATION_VENDOR_API_KEY__POSTMARK` /
     * `COMMUNICATION_VENDOR_SERVER_TOKEN__POSTMARK`.
     */
    serverToken?: string;
    /**
     * Alias for `serverToken` so standard MJ `API Key` credentials work without extra mapping.
     */
    apiKey?: string;
    /**
     * Postmark Account API token (`X-Postmark-Account-Token`), required for Sending Domain
     * Authentication operations (`/domains`). Falls back to `COMMUNICATION_VENDOR_ACCOUNT_TOKEN__POSTMARK`.
     */
    accountToken?: string;
    /**
     * Postmark Message Stream ID (defaults to `'outbound'`).
     * Falls back to `COMMUNICATION_VENDOR_MESSAGE_STREAM__POSTMARK`.
     */
    messageStream?: string;
    /**
     * Shared secret verified against `X-MJ-Webhook-Secret`, `X-Postmark-Webhook-Secret`,
     * `Authorization: Bearer`, or `Authorization: Basic` on Postmark Event and Inbound webhooks.
     * Falls back to `COMMUNICATION_VENDOR_WEBHOOK_SECRET__POSTMARK`.
     */
    webhookSecret?: string;
    /**
     * Alias for `webhookSecret` matching `CommsInboundHandler` credential conventions.
     */
    inboundSharedSecret?: string;
    /**
     * Optional HTTP Basic Auth username configured on the Postmark webhook URL.
     */
    webhookBasicAuthUsername?: string;
    /**
     * Optional HTTP Basic Auth password configured on the Postmark webhook URL.
     */
    webhookBasicAuthPassword?: string;
}

/**
 * Suppression category accepted by {@link PostmarkProvider.RemoveSuppression}.
 * Postmark manages suppressions per message stream rather than per-category list,
 * so any standard MJ suppression type maps to the stream's `/suppressions/delete` endpoint.
 */
export type PostmarkSuppressionType =
    | 'bounces'
    | 'blocks'
    | 'spam_reports'
    | 'invalid_emails'
    | 'unsubscribes'
    | string;

const POSTMARK_API_BASE = 'https://api.postmarkapp.com';
const DEFAULT_MESSAGE_STREAM = 'outbound';
const DEFAULT_RETURN_PATH_CNAME = 'pm.mtasv.net';
// Leaves ~76 KB headroom below WorkQueue's 262,144-byte item envelope ceiling for UTF-8 JSON-serialized inbound bodies.
const INBOUND_BODY_TRUNCATION_BYTES = 180_000;
// Postmark GET /domains max page size per API docs.
const POSTMARK_DOMAINS_PAGE_SIZE = 500;
// Upper bound on GET /domains pages scanned when looking up an already-existing domain.
const POSTMARK_DOMAINS_MAX_PAGES = 20;
// Prefix on `ProviderDomainID` marking a Postmark domain MJ connected to but did not create.
const POSTMARK_ADOPTED_DOMAIN_PREFIX = 'adopted:';

/**
 * Implementation of the Postmark transactional email provider as a full peer of SendGrid.
 *
 * @remarks
 * Supports:
 * - Outbound email sending (`POST /email`) with custom headers, first-party tracking disable,
 *   `mj_log_id` metadata correlation, `ProviderMessageID` capture, and `DryRun`.
 * - Inbound webhook management (`PUT /server` for `InboundDomain` / `InboundHookUrl`) and
 *   inline JSON inbound email parsing via {@link ParseNotification}.
 * - Outbound Event Webhook parsing (`Delivery`, `Bounce`, `SpamComplaint`, `Open`, `Click`,
 *   `SubscriptionChange`) with constant-time shared-secret / HTTP Basic Auth verification.
 * - Sending Domain Authentication (`POST /domains`, `PUT /domains/:id/verifyDKIM`,
 *   `PUT /domains/:id/verifyReturnPath`, `DELETE /domains/:id`) plus `_dmarc.<domain>` DNS check.
 * - Suppression removal (`POST /message-streams/:stream/suppressions/delete`).
 *
 * Does NOT support mailbox operations (`GetMessages`, `ForwardMessage`, `ReplyToMessage`, `CreateDraft`).
 */
@RegisterClass(BaseCommunicationProvider, 'Postmark')
export class PostmarkProvider extends BaseCommunicationProvider {
    public override getSupportedOperations(): ProviderOperation[] {
        return [
            'SendSingleMessage',
            'CreateSubscription',
            'DeleteSubscription',
            'ParseNotification',
            'CreateDomainAuthentication',
            'VerifyDomainAuthentication',
            'DeleteDomainAuthentication',
        ];
    }

    /**
     * Sends a single email message using Postmark's `POST /email` API.
     */
    public async SendSingleMessage(
        message: ProcessedMessage,
        credentials?: PostmarkCredentials
    ): Promise<MessageResult> {
        const serverToken = this.resolveServerToken(credentials);
        const from = message.From;
        const payload = this.buildPostmarkEmailPayload(message, from, credentials);

        if (message.DryRun) {
            LogStatus(`[DryRun] Postmark: payload constructed for ${payload.To} — external send skipped`);
            return {
                Message: message,
                Success: true,
                Error: '',
                DryRun: true,
            };
        }

        return this.dispatchEmailPayload(message, payload, from, serverToken);
    }

    /**
     * Fetches messages from the provider.
     * @remarks Postmark does not support fetching messages (no inbox access).
     */
    public async GetMessages(
        _params: GetMessagesParams,
        _credentials?: PostmarkCredentials
    ): Promise<GetMessagesResult> {
        throw new Error('PostmarkProvider does not support fetching messages');
    }

    /**
     * Forwards a message to another recipient.
     * @remarks Postmark does not support forwarding messages.
     */
    public ForwardMessage(
        _params: ForwardMessageParams,
        _credentials?: PostmarkCredentials
    ): Promise<ForwardMessageResult> {
        throw new Error('PostmarkProvider does not support forwarding messages');
    }

    /**
     * Replies to a message.
     * @remarks Postmark does not support replying to messages.
     */
    public ReplyToMessage(
        _params: ReplyToMessageParams,
        _credentials?: PostmarkCredentials
    ): Promise<ReplyToMessageResult> {
        throw new Error('PostmarkProvider does not support replying to messages');
    }

    /**
     * Creates a draft message.
     * @remarks Postmark does not support creating drafts (no mailbox access).
     */
    public async CreateDraft(
        _params: CreateDraftParams,
        _credentials?: PostmarkCredentials
    ): Promise<CreateDraftResult> {
        return {
            Success: false,
            ErrorMessage:
                'Postmark does not support creating draft messages. Drafts are only supported by email providers with mailbox access (Gmail, MS Graph).',
        };
    }

    // ========================================================================
    // PUSH-NOTIFICATION SUBSCRIPTIONS (Inbound Webhook Management)
    // ========================================================================

    /**
     * Configures the Postmark server's Inbound Domain and Inbound Webhook URL via `PUT /server`.
     * Embeds Basic Auth userinfo into `InboundHookUrl` (from existing URL userinfo, credential
     * Basic Auth / webhookSecret, or `params.ClientState`) because Postmark inbound webhooks can
     * only authenticate via URL userinfo. Fails fast if no authentication can be embedded.
     */
    public override async CreateSubscription(
        params: CreateSubscriptionParams,
        credentials?: PostmarkCredentials
    ): Promise<SubscriptionResult> {
        if (!params.Identifier) {
            return {
                Success: false,
                ErrorMessage: 'CreateSubscription requires Identifier (the receiving inbound domain, e.g. "inbound.example.com")',
            };
        }
        if (!params.NotificationUrl || !params.NotificationUrl.toLowerCase().startsWith('https://')) {
            return { Success: false, ErrorMessage: 'NotificationUrl must be an https:// URL' };
        }

        const authUrlResult = buildAuthenticatedInboundUrl(
            params.NotificationUrl,
            params.ClientState,
            credentials
        );
        if (!authUrlResult.Url) {
            return {
                Success: false,
                ErrorMessage: authUrlResult.ErrorMessage ?? 'Unable to construct authenticated Postmark InboundHookUrl',
            };
        }

        try {
            const serverToken = this.resolveServerToken(credentials);
            const headers = buildPostmarkHeaders('server', serverToken);

            // Guard against silently overwriting a different active inbound subscription on the same Postmark server.
            const getResp = await fetch(`${POSTMARK_API_BASE}/server`, { method: 'GET', headers });
            const getText = await getResp.text();
            if (!getResp.ok) {
                LogError(
                    `Postmark server pre-read failed before creating subscription for '${params.Identifier}' — status ${getResp.status}. Response: ${getText}`
                );
                return {
                    Success: false,
                    ErrorMessage: `Postmark server pre-read failed: ${getResp.status} ${getText}`,
                };
            }
            const currentServer = safeParseJsonObject(getText) as PostmarkServerResponse | undefined;
            if (!currentServer) {
                return {
                    Success: false,
                    ErrorMessage: 'Postmark server pre-read returned an unparsable response',
                };
            }
            const conflictError = detectServerInboundConflict(
                currentServer,
                params.Identifier,
                params.NotificationUrl
            );
            if (conflictError) {
                return { Success: false, ErrorMessage: conflictError };
            }

            const resp = await fetch(`${POSTMARK_API_BASE}/server`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({
                    InboundDomain: params.Identifier,
                    InboundHookUrl: authUrlResult.Url,
                }),
            });

            const text = await resp.text();
            if (!resp.ok) {
                LogError(
                    `Postmark Inbound Webhook create failed for domain '${params.Identifier}' — status ${resp.status}. Response: ${text}`
                );
                return {
                    Success: false,
                    ErrorMessage: `Postmark Inbound Webhook create failed: ${resp.status} ${text}`,
                };
            }

            return {
                Success: true,
                SubscriptionID: params.Identifier,
                ExpiresAt: undefined,
                Result: sanitizePostmarkServerResult(safeParseJsonObject(text)),
            };
        } catch (ex) {
            LogError('Error creating Postmark Inbound Webhook subscription', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error creating subscription: ${ex instanceof Error ? ex.message : String(ex)}`,
            };
        }
    }

    /**
     * Clears the Postmark server's Inbound Webhook URL and Inbound Domain via `PUT /server`,
     * ONLY if the server's current `InboundDomain` matches `params.SubscriptionID` (preventing
     * deletion of one subscription from disabling inbound mail for another active domain).
     * Idempotent on 404 or when a different domain is currently active.
     */
    public override async DeleteSubscription(
        params: DeleteSubscriptionParams,
        credentials?: PostmarkCredentials
    ): Promise<BaseMessageResult> {
        if (!params.SubscriptionID || params.SubscriptionID.trim().length === 0) {
            return {
                Success: false,
                ErrorMessage: 'DeleteSubscription requires SubscriptionID',
            };
        }
        try {
            const serverToken = this.resolveServerToken(credentials);
            const headers = buildPostmarkHeaders('server', serverToken);

            const getResp = await fetch(`${POSTMARK_API_BASE}/server`, { method: 'GET', headers });
            if (getResp.status === 404) {
                await DrainResponseBody(getResp);
                return { Success: true };
            }
            const getText = await getResp.text();
            if (!getResp.ok) {
                LogError(
                    `Postmark server read failed before deleting '${params.SubscriptionID}' — status ${getResp.status}. Response: ${getText}`
                );
                return {
                    Success: false,
                    ErrorMessage: `Postmark server read failed: ${getResp.status} ${getText}`,
                };
            }
            const currentServer = safeParseJsonObject(getText) as { InboundDomain?: string } | undefined;
            const currentDomain = currentServer?.InboundDomain?.trim().toLowerCase() ?? '';
            const targetDomain = params.SubscriptionID.trim().toLowerCase();
            if (currentDomain !== targetDomain) {
                return { Success: true };
            }

            const resp = await fetch(`${POSTMARK_API_BASE}/server`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({ InboundHookUrl: '', InboundDomain: '' }),
            });

            if (resp.ok || resp.status === 404) {
                await DrainResponseBody(resp);
                return { Success: true };
            }

            const text = await resp.text();
            LogError(
                `Postmark Inbound Webhook delete failed for '${params.SubscriptionID}' — status ${resp.status}. Response: ${text}`
            );
            return {
                Success: false,
                ErrorMessage: `Postmark Inbound Webhook delete failed: ${resp.status} ${text}`,
            };
        } catch (ex) {
            LogError('Error deleting Postmark Inbound Webhook subscription', undefined, ex);
            return {
                Success: false,
                ErrorMessage: `Error deleting subscription: ${ex instanceof Error ? ex.message : String(ex)}`,
            };
        }
    }

    /**
     * Parses a Postmark JSON webhook request — either an outbound Event Webhook (`RecordType` present)
     * or an Inbound Email Webhook (inline JSON email payload). Pure and safe on malformed input.
     */
    public override async ParseNotification(
        input: WebhookNotificationInput,
        credentials?: PostmarkCredentials
    ): Promise<ParseNotificationResult> {
        const rawBody = input?.RawBody;
        if (!rawBody || rawBody.trim().length === 0) {
            return buildParseFailure('Empty notification body', 400);
        }

        const contentType = extractHeaderCaseInsensitive(input?.Headers, 'content-type') ?? '';
        if (contentType && !contentType.toLowerCase().includes('application/json')) {
            return buildParseFailure('Expected application/json content-type for Postmark webhook', 400);
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(rawBody);
        } catch (ex) {
            return buildParseFailure(
                `Invalid JSON in Postmark webhook: ${ex instanceof Error ? ex.message : String(ex)}`,
                400
            );
        }

        if (isPostmarkEventPayload(parsed)) {
            return this.parseEventWebhook(input, parsed, credentials);
        }
        if (isPostmarkInboundPayload(parsed)) {
            return this.parseInboundNotification(input, parsed, credentials);
        }
        return buildParseFailure('Unrecognized Postmark webhook payload structure', 400);
    }

    public override GetSubscriptionCapabilities(): SubscriptionCapabilities {
        return {
            MaxLifetimeMinutes: undefined,
            SupportedChangeTypes: ['created'],
            RequiresEndpointValidation: false,
            SupportsSubscriptionManagement: true,
            DeliversPayloadInline: true,
        };
    }

    // ========================================================================
    // SENDING DOMAIN AUTHENTICATION & SUPPRESSION SYNC
    // ========================================================================

    /**
     * Registers a sending domain with Postmark (`POST /domains`) and returns the required
     * DKIM TXT and Return-Path CNAME DNS records.
     *
     * When the domain already exists in the Postmark account it is ADOPTED rather than created:
     * the returned `ProviderDomainID` carries the `adopted:` prefix so that
     * {@link DeleteDomainAuthentication} never deletes a Postmark domain MJ did not create, and a
     * Return-Path is added only when the existing domain has none (an existing one is never changed).
     */
    public override async CreateDomainAuthentication(
        params: CreateDomainAuthParams,
        credentials?: PostmarkCredentials
    ): Promise<CreateDomainAuthResult> {
        if (!params.Domain) {
            return { Success: false, ErrorMessage: 'CreateDomainAuthentication requires Domain', DNSRecords: [] };
        }
        try {
            const accountToken = this.resolveAccountToken(credentials);
            const headers = buildPostmarkHeaders('account', accountToken);
            const returnPathDomain = params.Subdomain
                ? `${params.Subdomain}.${params.Domain}`
                : `pm-bounces.${params.Domain}`;
            const resp = await fetch(`${POSTMARK_API_BASE}/domains`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    Name: params.Domain,
                    ReturnPathDomain: returnPathDomain,
                }),
            });
            const text = await resp.text();
            if (!resp.ok) {
                if (isPostmarkDuplicateDomainError(resp.status, text)) {
                    const existing = await this.lookupExistingDomain(params.Domain, headers);
                    if (existing && existing.ID !== undefined) {
                        return this.adoptExistingDomain(
                            existing,
                            returnPathDomain,
                            headers,
                            params.ExistingProviderDomainID
                        );
                    }
                }
                return {
                    Success: false,
                    ErrorMessage: `Postmark domain create failed: ${resp.status} ${text}`,
                    DNSRecords: [],
                };
            }
            const data = safeParseJsonObject(text) as PostmarkDomainResponse | undefined;
            return {
                Success: true,
                ProviderDomainID: data?.ID !== undefined ? String(data.ID) : undefined,
                DNSRecords: mapPostmarkDnsRecords(data),
            };
        } catch (ex) {
            return {
                Success: false,
                ErrorMessage: `Error creating domain authentication: ${ex instanceof Error ? ex.message : String(ex)}`,
                DNSRecords: [],
            };
        }
    }

    /**
     * Verifies DKIM (`PUT /domains/:id/verifyDKIM`), Return-Path (`PUT /domains/:id/verifyReturnPath`),
     * and `_dmarc.<domain>` TXT DNS record presence.
     */
    public override async VerifyDomainAuthentication(
        params: VerifyDomainAuthParams,
        credentials?: PostmarkCredentials
    ): Promise<VerifyDomainAuthResult> {
        if (!params.ProviderDomainID || !params.Domain) {
            return {
                Success: false,
                ErrorMessage: 'VerifyDomainAuthentication requires ProviderDomainID and Domain',
                Verified: false,
                DNSRecords: [],
            };
        }
        try {
            const accountToken = this.resolveAccountToken(credentials);
            const { DomainID: postmarkDomainId } = parsePostmarkProviderDomainId(params.ProviderDomainID);
            const domainBase = `${POSTMARK_API_BASE}/domains/${encodeURIComponent(postmarkDomainId)}`;
            const headers = buildPostmarkHeaders('account', accountToken);

            const [dkimResp, returnPathResp] = await Promise.all([
                fetch(`${domainBase}/verifyDKIM`, { method: 'PUT', headers }),
                fetch(`${domainBase}/verifyReturnPath`, { method: 'PUT', headers }),
            ]);

            const [dkimText, returnPathText] = await Promise.all([dkimResp.text(), returnPathResp.text()]);
            if (!dkimResp.ok) {
                return {
                    Success: false,
                    ErrorMessage: `Postmark DKIM verify failed: ${dkimResp.status} ${dkimText}`,
                    Verified: false,
                    DNSRecords: [],
                };
            }
            if (!returnPathResp.ok) {
                return {
                    Success: false,
                    ErrorMessage: `Postmark Return-Path verify failed: ${returnPathResp.status} ${returnPathText}`,
                    Verified: false,
                    DNSRecords: [],
                };
            }

            const dkimData = safeParseJsonObject(dkimText) as PostmarkDomainResponse | undefined;
            const rpData = safeParseJsonObject(returnPathText) as PostmarkDomainResponse | undefined;
            const merged = mergePostmarkDomainResponses(dkimData, rpData);
            const records = mapPostmarkDnsRecords(merged);
            const dmarcRecord = await checkDmarcTxtRecord(params.Domain);
            records.push(dmarcRecord);

            const verified =
                Boolean(merged?.DKIMVerified) &&
                Boolean(merged?.ReturnPathDomainVerified) &&
                dmarcRecord.Validated;

            return { Success: true, Verified: verified, DNSRecords: records };
        } catch (ex) {
            return {
                Success: false,
                ErrorMessage: `Error verifying domain authentication: ${ex instanceof Error ? ex.message : String(ex)}`,
                Verified: false,
                DNSRecords: [],
            };
        }
    }

    /**
     * Deletes a sending domain registration from Postmark (`DELETE /domains/:id`). Idempotent on 404.
     *
     * A domain that was adopted (it already existed in the Postmark account when MJ connected it,
     * marked by the `adopted:` prefix on `ProviderDomainID`) is NOT deleted from Postmark: it may be
     * in use by other applications on the same account. The call succeeds without a network request
     * so MJ can still release its own record.
     */
    public override async DeleteDomainAuthentication(
        params: DeleteDomainAuthParams,
        credentials?: PostmarkCredentials
    ): Promise<BaseMessageResult> {
        if (!params.ProviderDomainID) {
            return { Success: false, ErrorMessage: 'DeleteDomainAuthentication requires ProviderDomainID' };
        }
        const { DomainID: postmarkDomainId, Adopted } = parsePostmarkProviderDomainId(params.ProviderDomainID);
        if (Adopted) {
            return { Success: true };
        }
        try {
            const accountToken = this.resolveAccountToken(credentials);
            const url = `${POSTMARK_API_BASE}/domains/${encodeURIComponent(postmarkDomainId)}`;
            const resp = await fetch(url, {
                method: 'DELETE',
                headers: buildPostmarkHeaders('account', accountToken),
            });
            if (resp.ok || resp.status === 404) {
                await DrainResponseBody(resp);
                return { Success: true };
            }
            const text = await resp.text();
            return { Success: false, ErrorMessage: `Postmark domain delete failed: ${resp.status} ${text}` };
        } catch (ex) {
            return {
                Success: false,
                ErrorMessage: `Error deleting domain authentication: ${ex instanceof Error ? ex.message : String(ex)}`,
            };
        }
    }

    /**
     * Removes a suppression entry for `email` on the configured Postmark message stream
     * (`POST /message-streams/:stream/suppressions/delete`).
     */
    public async RemoveSuppression(
        email: string,
        _suppressionType?: PostmarkSuppressionType,
        credentials?: PostmarkCredentials
    ): Promise<BaseMessageResult> {
        const normalized = email.trim().toLowerCase();
        if (!normalized) {
            return { Success: false, ErrorMessage: 'RemoveSuppression requires a non-empty email address' };
        }
        try {
            const serverToken = this.resolveServerToken(credentials);
            const stream = this.resolveMessageStream(credentials);
            const url = `${POSTMARK_API_BASE}/message-streams/${encodeURIComponent(stream)}/suppressions/delete`;
            const resp = await fetch(url, {
                method: 'POST',
                headers: buildPostmarkHeaders('server', serverToken),
                body: JSON.stringify({
                    Suppressions: [{ EmailAddress: normalized }],
                }),
            });

            if (resp.status === 404) {
                await DrainResponseBody(resp);
                return { Success: true };
            }
            const text = await resp.text();
            if (!resp.ok) {
                return {
                    Success: false,
                    ErrorMessage: `Postmark suppression delete failed: ${resp.status} ${text}`,
                };
            }

            const data = safeParseJsonObject(text) as PostmarkSuppressionDeleteResponse | undefined;
            const entry = data?.Suppressions?.[0];
            if (entry && entry.Status && entry.Status.toLowerCase() !== 'deleted') {
                return {
                    Success: false,
                    ErrorMessage: `Postmark suppression delete returned ${entry.Status}: ${entry.Message ?? 'unable to delete suppression'}`,
                };
            }
            return { Success: true };
        } catch (ex) {
            return {
                Success: false,
                ErrorMessage: `Error removing suppression: ${ex instanceof Error ? ex.message : String(ex)}`,
            };
        }
    }

    // ========================================================================
    // PRIVATE HELPERS
    // ========================================================================

    private resolveServerToken(credentials?: PostmarkCredentials): string {
        const disableFallback = credentials?.disableEnvironmentFallback ?? false;
        const requestToken = credentials?.serverToken ?? credentials?.apiKey;
        const serverToken = resolveCredentialValue(requestToken, SERVER_TOKEN, disableFallback);
        validateRequiredCredentials({ serverToken }, ['serverToken'], 'Postmark');
        return serverToken!;
    }

    private resolveAccountToken(credentials?: PostmarkCredentials): string {
        const disableFallback = credentials?.disableEnvironmentFallback ?? false;
        const accountToken = resolveCredentialValue(credentials?.accountToken, ACCOUNT_TOKEN, disableFallback);
        validateRequiredCredentials({ accountToken }, ['accountToken'], 'Postmark');
        return accountToken!;
    }

    private resolveMessageStream(credentials?: PostmarkCredentials): string {
        const disableFallback = credentials?.disableEnvironmentFallback ?? false;
        const resolved = resolveCredentialValue(credentials?.messageStream, MESSAGE_STREAM, disableFallback);
        return resolved && resolved.trim().length > 0 ? resolved.trim() : DEFAULT_MESSAGE_STREAM;
    }

    private buildPostmarkEmailPayload(
        message: ProcessedMessage,
        from: string,
        credentials?: PostmarkCredentials
    ): PostmarkSendEmailRequest {
        const payload: PostmarkSendEmailRequest = {
            From: formatFromAddress(from, message.FromName),
            To: message.To,
            Subject: message.ProcessedSubject,
            TextBody: message.ProcessedBody,
            HtmlBody: message.ProcessedHTMLBody,
            MessageStream: this.resolveMessageStream(credentials),
        };

        if (message.CCRecipients && message.CCRecipients.length > 0) {
            payload.Cc = message.CCRecipients.join(', ');
        }
        if (message.BCCRecipients && message.BCCRecipients.length > 0) {
            payload.Bcc = message.BCCRecipients.join(', ');
        }
        if (message.Headers && Object.keys(message.Headers).length > 0) {
            payload.Headers = Object.entries(message.Headers).map(([Name, Value]) => ({ Name, Value }));
        }

        const logId = message.CorrelationLogID;
        if (typeof logId === 'string' && logId.trim().length > 0) {
            payload.Metadata = { mj_log_id: logId };
        }

        if (message.DisableProviderTracking) {
            payload.TrackOpens = false;
            payload.TrackLinks = 'None';
        }

        return payload;
    }

    private async dispatchEmailPayload(
        message: ProcessedMessage,
        payload: PostmarkSendEmailRequest,
        from: string,
        serverToken: string
    ): Promise<MessageResult> {
        try {
            const resp = await fetch(`${POSTMARK_API_BASE}/email`, {
                method: 'POST',
                headers: buildPostmarkHeaders('server', serverToken),
                body: JSON.stringify(payload),
            });
            const text = await resp.text();
            const data = safeParseJsonObject(text) as PostmarkSendEmailResponse | undefined;

            if (resp.ok && (data?.ErrorCode === undefined || data.ErrorCode === 0)) {
                const providerMessageId = data?.MessageID;
                LogStatus(`Email sent via Postmark to ${payload.To}: ${resp.status}`);
                return {
                    Message: message,
                    Success: true,
                    Error: '',
                    ...(providerMessageId ? { ProviderMessageID: providerMessageId } : {}),
                };
            }

            const errCode = data?.ErrorCode !== undefined ? ` (ErrorCode ${data.ErrorCode})` : '';
            const detail = data?.Message || text || 'Unknown Postmark error';
            const combined = `Postmark ${resp.status}${errCode}: ${detail}`;
            LogError(`${combined} — sending email to ${payload.To}. From: ${from}. Subject: "${message.Subject ?? '(none)'}"`);
            return {
                Message: message,
                Success: false,
                Error: combined,
            };
        } catch (ex) {
            const errorMessage = ex instanceof Error ? ex.message : String(ex);
            const combined = `Postmark request failed: ${errorMessage}`;
            LogError(`${combined} — sending email to ${payload.To}. From: ${from}.`);
            return {
                Message: message,
                Success: false,
                Error: combined,
            };
        }
    }

    private parseEventWebhook(
        input: WebhookNotificationInput,
        parsed: PostmarkWebhookEventPayload | PostmarkWebhookEventPayload[],
        credentials?: PostmarkCredentials
    ): ParseNotificationResult {
        const auth = VerifyPostmarkWebhookAuth(input?.Headers, credentials);
        if (!auth.Valid) {
            return buildParseFailure(auth.Reason ?? 'Postmark webhook authentication failed', 401, false);
        }

        const items = Array.isArray(parsed) ? parsed : [parsed];
        const activityEvents = NormalizePostmarkWebhookEvents(items);
        const messageIds = new Set<string>();
        for (const ev of activityEvents) {
            if (ev.ProviderMessageID) {
                messageIds.add(ev.ProviderMessageID);
            }
        }

        const notification: NormalizedNotification = {
            Kind: 'activity',
            MessageIDs: [...messageIds],
            ActivityEvents: activityEvents,
            RawData: parsed,
        };

        return {
            Success: true,
            SignatureValid: true,
            Notifications: [notification],
            SuggestedResponseStatus: 200,
        };
    }

    private parseInboundNotification(
        input: WebhookNotificationInput,
        payload: PostmarkInboundWebhookPayload,
        credentials?: PostmarkCredentials
    ): ParseNotificationResult {
        // Evaluate configured webhook auth without short-circuiting with 401 so
        // CommsInboundHandler can still fall back to Subscription.ClientStateHash
        // when a credential holds a different secret.
        const auth = VerifyPostmarkWebhookAuth(input?.Headers, credentials);

        const from = payload.From || payload.FromFull?.Email || '';
        const toHeader = payload.To || payload.OriginalRecipient || '';
        // Prefer OriginalRecipient for Message.To so InboundCommsProcessor routes on the
        // actual receiving address even when the agent is in Cc or To lists multiple recipients.
        const routingTo = payload.OriginalRecipient?.trim() || toHeader;
        const cc = payload.Cc || '';
        const subject = payload.Subject || '';
        const fullBody = payload.TextBody || payload.HtmlBody || '';
        const truncated = truncateUtf8JsonString(fullBody, INBOUND_BODY_TRUNCATION_BYTES);
        const body = truncated.Value;

        const attachmentCount = Array.isArray(payload.Attachments) ? payload.Attachments.length : 0;
        // Keep RawData minimal so large HTML emails do not exceed WorkQueue's 256 KB envelope limit
        // (Message.Body already carries the email content). Never hoist sender-supplied
        // Authentication-Results headers because Postmark does not guarantee a tamper-proof
        // authserv-id header on inbound webhooks.
        const rawData: Record<string, unknown> = {};
        if (payload.MessageID) rawData['MessageID'] = payload.MessageID;
        if (payload.OriginalRecipient) rawData['OriginalRecipient'] = payload.OriginalRecipient;
        if (payload.MailboxHash) rawData['MailboxHash'] = payload.MailboxHash;
        if (payload.Tag) rawData['Tag'] = payload.Tag;
        if (payload.Date) rawData['Date'] = payload.Date;
        if (attachmentCount > 0) {
            rawData['attachmentCount'] = attachmentCount;
        }
        if (truncated.Truncated) {
            rawData['bodyTruncated'] = true;
            rawData['originalBodyBytes'] = truncated.OriginalBytes;
        }

        const message: GetMessageMessage = {
            From: from,
            To: routingTo,
            ToRecipients: ParseEmailAddressList(toHeader),
            CCRecipients: ParseEmailAddressList(cc),
            Subject: subject,
            Body: body,
            ...(payload.MessageID ? { ExternalSystemRecordID: payload.MessageID } : {}),
        };

        const notification: NormalizedNotification = {
            Kind: 'message',
            ChangeType: 'created',
            MessageIDs: payload.MessageID ? [payload.MessageID] : [],
            Identifier: routingTo || undefined,
            Message: message,
            RawData: rawData,
        };

        return {
            Success: true,
            SignatureValid: auth.Configured ? auth.Valid : undefined,
            Notifications: [notification],
            SuggestedResponseStatus: 200,
        };
    }

    private async lookupExistingDomain(
        domain: string,
        headers: Record<string, string>
    ): Promise<PostmarkDomainResponse | undefined> {
        const target = domain.trim().toLowerCase();
        let match: { ID?: number | string; Name?: string } | undefined;
        for (let page = 0; page < POSTMARK_DOMAINS_MAX_PAGES && !match; page++) {
            const offset = page * POSTMARK_DOMAINS_PAGE_SIZE;
            const listResp = await fetch(
                `${POSTMARK_API_BASE}/domains?count=${POSTMARK_DOMAINS_PAGE_SIZE}&offset=${offset}`,
                { method: 'GET', headers }
            );
            if (!listResp.ok) {
                await DrainResponseBody(listResp);
                return undefined;
            }
            const listData = safeParseJsonObject(await listResp.text()) as
                | { TotalCount?: number; Domains?: Array<{ ID?: number | string; Name?: string }> }
                | undefined;
            const domains = listData?.Domains ?? [];
            match = domains.find((d) => d.Name?.trim().toLowerCase() === target);
            const total = typeof listData?.TotalCount === 'number' ? listData.TotalCount : 0;
            if (domains.length === 0 || offset + domains.length >= total) {
                break;
            }
        }
        if (!match || match.ID === undefined) {
            return undefined;
        }
        const detailResp = await fetch(
            `${POSTMARK_API_BASE}/domains/${encodeURIComponent(String(match.ID))}`,
            { method: 'GET', headers }
        );
        if (!detailResp.ok) {
            await DrainResponseBody(detailResp);
            return undefined;
        }
        return safeParseJsonObject(await detailResp.text()) as PostmarkDomainResponse | undefined;
    }

    /**
     * Connects a domain that already exists in the Postmark account. Marks the returned
     * `ProviderDomainID` as adopted, and adds a Return-Path (`PUT /domains/:id`) only when the
     * existing domain has none, since verification requires one. An existing Return-Path is left
     * untouched because other applications on the account may depend on it.
     */
    private async adoptExistingDomain(
        existing: PostmarkDomainResponse,
        requestedReturnPathDomain: string,
        headers: Record<string, string>,
        existingProviderDomainId?: string
    ): Promise<CreateDomainAuthResult> {
        const domainId = String(existing.ID);
        // A re-run for a domain MJ already tracks keeps its recorded created/adopted status, so a
        // domain MJ created is not relabelled as adopted just because Postmark reports a duplicate.
        const tracked = existingProviderDomainId
            ? parsePostmarkProviderDomainId(existingProviderDomainId)
            : undefined;
        const providerDomainId =
            tracked && tracked.DomainID === domainId && !tracked.Adopted
                ? domainId
                : `${POSTMARK_ADOPTED_DOMAIN_PREFIX}${domainId}`;
        let domain = existing;
        if (!existing.ReturnPathDomain || existing.ReturnPathDomain.trim().length === 0) {
            const putResp = await fetch(`${POSTMARK_API_BASE}/domains/${encodeURIComponent(domainId)}`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({ ReturnPathDomain: requestedReturnPathDomain }),
            });
            const putText = await putResp.text();
            if (!putResp.ok) {
                return {
                    Success: false,
                    ErrorMessage: `Postmark domain '${existing.Name ?? domainId}' already exists but has no Return-Path, and setting one failed: ${putResp.status} ${putText}`,
                    DNSRecords: [],
                };
            }
            const updated = safeParseJsonObject(putText) as PostmarkDomainResponse | undefined;
            domain = { ...existing, ...updated };
            if (!domain.ReturnPathDomain) {
                domain.ReturnPathDomain = requestedReturnPathDomain;
            }
        }
        return {
            Success: true,
            ProviderDomainID: providerDomainId,
            DNSRecords: mapPostmarkDnsRecords(domain),
        };
    }
}

// ============================================================================
// EXPORTED WEBHOOK AUTH & NORMALIZATION HELPERS
// ============================================================================

/**
 * Verifies Postmark webhook authentication using constant-time comparison against either:
 * - HTTP Basic Auth (`webhookBasicAuthUsername` + `webhookBasicAuthPassword`), or
 * - Shared secret (`webhookSecret` / `inboundSharedSecret` / `COMMUNICATION_VENDOR_WEBHOOK_SECRET__POSTMARK`)
 *   presented in `X-MJ-Webhook-Secret`, `X-Postmark-Webhook-Secret`, `Authorization: Bearer`, or `Authorization: Basic`.
 */
export function VerifyPostmarkWebhookAuth(
    headers: Record<string, string | string[] | undefined> | undefined,
    credentials?: PostmarkCredentials
): { Valid: boolean; Configured: boolean; Reason?: string } {
    const disableFallback = credentials?.disableEnvironmentFallback ?? false;
    const expectedSecret = resolveCredentialValue(
        credentials?.webhookSecret ?? credentials?.inboundSharedSecret,
        WEBHOOK_SECRET,
        disableFallback
    );
    const expectedUser = credentials?.webhookBasicAuthUsername?.trim();
    const expectedPass = credentials?.webhookBasicAuthPassword;
    const hasBasicConfig = Boolean(
        expectedUser && typeof expectedPass === 'string' && expectedPass.trim().length > 0
    );
    const hasSecretConfig = Boolean(expectedSecret && expectedSecret.trim().length > 0);

    if (!hasBasicConfig && !hasSecretConfig) {
        return {
            Valid: false,
            Configured: false,
            Reason: 'Missing Postmark webhook authentication configuration (webhookSecret or Basic Auth credentials)',
        };
    }

    if (hasBasicConfig && verifyBasicAuthHeader(headers, expectedUser!, expectedPass!)) {
        return { Valid: true, Configured: true };
    }
    if (hasSecretConfig && verifySharedSecretHeaders(headers, expectedSecret!.trim())) {
        return { Valid: true, Configured: true };
    }
    return {
        Valid: false,
        Configured: true,
        Reason: 'Invalid or missing Postmark webhook authentication credentials',
    };
}

/**
 * Maps an array of raw Postmark Event Webhook objects into {@link NormalizedActivityEvent}[].
 */
export function NormalizePostmarkWebhookEvents(items: unknown[]): NormalizedActivityEvent[] {
    const out: NormalizedActivityEvent[] = [];
    for (const item of items) {
        const mapped = mapPostmarkEventToActivity(item);
        if (mapped) {
            out.push(mapped);
        }
    }
    return out;
}

// ============================================================================
// INTERNAL TYPES & PURE MAPPING HELPERS
// ============================================================================

interface PostmarkSendEmailRequest {
    From: string;
    To: string;
    Cc?: string;
    Bcc?: string;
    Subject?: string;
    TextBody?: string;
    HtmlBody?: string;
    MessageStream: string;
    Headers?: Array<{ Name: string; Value: string }>;
    Metadata?: Record<string, string>;
    TrackOpens?: boolean;
    TrackLinks?: 'None' | 'HtmlAndText' | 'HtmlOnly' | 'TextOnly';
}

interface PostmarkSendEmailResponse {
    To?: string;
    SubmittedAt?: string;
    MessageID?: string;
    ErrorCode?: number;
    Message?: string;
}

interface PostmarkDomainResponse {
    ID?: number | string;
    Name?: string;
    DKIMVerified?: boolean;
    DKIMHost?: string;
    DKIMTextValue?: string;
    DKIMPendingHost?: string;
    DKIMPendingTextValue?: string;
    ReturnPathDomain?: string;
    ReturnPathDomainVerified?: boolean;
    ReturnPathDomainCNAMEValue?: string;
}

interface PostmarkSuppressionDeleteResponse {
    Suppressions?: Array<{
        EmailAddress?: string;
        Status?: string;
        Message?: string;
    }>;
}

interface PostmarkWebhookEventPayload {
    RecordType?: string;
    ID?: number | string;
    MessageID?: string;
    MessageStream?: string;
    Recipient?: string;
    Email?: string;
    DeliveredAt?: string;
    BouncedAt?: string;
    ReceivedAt?: string;
    ChangedAt?: string;
    Type?: string;
    TypeCode?: number;
    Name?: string;
    Description?: string;
    Details?: string;
    OriginalLink?: string;
    UserAgent?: string;
    SuppressSending?: boolean;
    SuppressionReason?: string;
    Origin?: string;
    Metadata?: Record<string, string>;
}

interface PostmarkInboundHeader {
    Name?: string;
    Value?: string;
}

interface PostmarkInboundWebhookPayload {
    From?: string;
    FromName?: string;
    FromFull?: { Email?: string; Name?: string };
    To?: string;
    Cc?: string;
    Bcc?: string;
    OriginalRecipient?: string;
    Subject?: string;
    MessageID?: string;
    MailboxHash?: string;
    Tag?: string;
    Date?: string;
    TextBody?: string;
    HtmlBody?: string;
    StrippedTextReply?: string;
    Headers?: PostmarkInboundHeader[];
    Attachments?: unknown[];
}

function buildPostmarkHeaders(tokenKind: 'server' | 'account', token: string): Record<string, string> {
    const headerName = tokenKind === 'account' ? 'X-Postmark-Account-Token' : 'X-Postmark-Server-Token';
    return {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        [headerName]: token,
    };
}

function formatFromAddress(email: string, fromName?: string): string {
    const trimmedName = fromName?.trim();
    if (!trimmedName) {
        return email;
    }
    const escaped = trimmedName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}" <${email}>`;
}

function buildParseFailure(
    message: string,
    status: number,
    signatureValid?: boolean
): ParseNotificationResult {
    return {
        Success: false,
        ErrorMessage: message,
        ...(signatureValid !== undefined ? { SignatureValid: signatureValid } : {}),
        Notifications: [],
        SuggestedResponseStatus: status,
    };
}

function isPostmarkEventPayload(
    value: unknown
): value is PostmarkWebhookEventPayload | PostmarkWebhookEventPayload[] {
    if (Array.isArray(value)) {
        return value.length > 0 && isSinglePostmarkEvent(value[0]);
    }
    return isSinglePostmarkEvent(value);
}

function isSinglePostmarkEvent(value: unknown): value is PostmarkWebhookEventPayload {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const recordType = (value as PostmarkWebhookEventPayload).RecordType;
    return typeof recordType === 'string' && recordType.trim().length > 0;
}

function isPostmarkInboundPayload(value: unknown): value is PostmarkInboundWebhookPayload {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const obj = value as PostmarkInboundWebhookPayload;
    return Boolean(
        obj.From ||
        obj.FromFull?.Email ||
        obj.To ||
        obj.OriginalRecipient ||
        obj.TextBody ||
        obj.HtmlBody
    );
}

function timingSafeEqualUtf8(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

function verifyBasicAuthHeader(
    headers: Record<string, string | string[] | undefined> | undefined,
    expectedUser: string,
    expectedPass: string
): boolean {
    const authHeader = extractHeaderCaseInsensitive(headers, 'authorization')?.trim();
    if (!authHeader || !/^basic\s+/i.test(authHeader)) {
        return false;
    }
    const encoded = authHeader.replace(/^basic\s+/i, '').trim();
    try {
        const decoded = Buffer.from(encoded, 'base64').toString('utf8');
        const colonIdx = decoded.indexOf(':');
        if (colonIdx < 0) {
            return false;
        }
        const user = decoded.slice(0, colonIdx);
        const pass = decoded.slice(colonIdx + 1);
        return timingSafeEqualUtf8(user, expectedUser) && timingSafeEqualUtf8(pass, expectedPass);
    } catch {
        return false;
    }
}

function verifySharedSecretHeaders(
    headers: Record<string, string | string[] | undefined> | undefined,
    expectedSecret: string
): boolean {
    const candidates: string[] = [];
    for (const headerName of ['x-mj-webhook-secret', 'x-postmark-webhook-secret']) {
        const val = extractHeaderCaseInsensitive(headers, headerName)?.trim();
        if (val) {
            candidates.push(val);
        }
    }
    const authHeader = extractHeaderCaseInsensitive(headers, 'authorization')?.trim();
    if (authHeader) {
        if (/^bearer\s+/i.test(authHeader)) {
            const token = authHeader.replace(/^bearer\s+/i, '').trim();
            if (token) candidates.push(token);
        } else if (/^basic\s+/i.test(authHeader)) {
            const encoded = authHeader.replace(/^basic\s+/i, '').trim();
            try {
                const decoded = Buffer.from(encoded, 'base64').toString('utf8');
                const colonIdx = decoded.indexOf(':');
                if (colonIdx >= 0) {
                    const pass = decoded.slice(colonIdx + 1);
                    if (pass) candidates.push(pass);
                }
                if (decoded) candidates.push(decoded);
            } catch {
                // Ignore malformed Basic header
            }
        }
    }
    return candidates.some((candidate) => timingSafeEqualUtf8(candidate, expectedSecret));
}

function mapPostmarkEventToActivity(raw: unknown): NormalizedActivityEvent | undefined {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    const ev = raw as PostmarkWebhookEventPayload;
    const eventType = mapPostmarkEventType(ev);
    if (!eventType) {
        return undefined;
    }

    const address = (ev.Recipient ?? ev.Email ?? '').trim().toLowerCase();
    const rawTimestamp = ev.DeliveredAt ?? ev.BouncedAt ?? ev.ReceivedAt ?? ev.ChangedAt;
    const occurredAt = rawTimestamp ? new Date(rawTimestamp) : new Date();

    // Strip Postmark's raw bounce Content dump (can exceed 200 KB when IncludeBounceContentInHook is enabled)
    // so the normalized event stays safely under WorkQueue's 256 KB item envelope limit.
    const rawRecord = raw as Record<string, unknown>;
    const sanitizedPayload: Record<string, unknown> =
        typeof rawRecord['Content'] === 'string' && rawRecord['Content'].length > 0
            ? { ...rawRecord, Content: undefined, contentOmitted: true }
            : rawRecord;
    if ('Content' in sanitizedPayload && sanitizedPayload['Content'] === undefined) {
        delete sanitizedPayload['Content'];
    }

    const activity: NormalizedActivityEvent = {
        CommunicationProviderID: '',
        NormalizedAddress: address,
        EventType: eventType,
        OccurredAt: Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt,
        IsMachineEvent: false,
        RawPayload: sanitizedPayload,
    };

    const logId = ev.Metadata?.['mj_log_id'];
    if (typeof logId === 'string' && logId.trim().length > 0) {
        activity.CommunicationLogID = logId.trim();
    }
    if (typeof ev.MessageID === 'string' && ev.MessageID.length > 0) {
        activity.ProviderMessageID = ev.MessageID;
    }
    activity.ProviderEventID = buildPostmarkProviderEventId(ev, address, rawTimestamp);
    if (typeof ev.OriginalLink === 'string' && ev.OriginalLink.length > 0) {
        activity.TargetURL = ev.OriginalLink;
    }
    if (typeof ev.UserAgent === 'string' && ev.UserAgent.length > 0) {
        activity.UserAgent = ev.UserAgent;
    }
    if (ev.TypeCode !== undefined) {
        activity.BounceCode = String(ev.TypeCode);
    }
    if (ev.Description || ev.Details) {
        activity.BounceReason = ev.Description || ev.Details;
    }

    return activity;
}

function buildPostmarkProviderEventId(
    ev: PostmarkWebhookEventPayload,
    normalizedAddress: string,
    rawTimestamp: string | undefined
): string | undefined {
    if (ev.ID !== undefined && ev.ID !== null) {
        return String(ev.ID);
    }
    if (ev.RecordType && ev.MessageID) {
        return `${ev.RecordType}:${ev.MessageID}:${normalizedAddress}:${rawTimestamp ?? ''}`;
    }
    return undefined;
}

const HARD_BOUNCE_TYPES = new Set(['hardbounce', 'bademailaddress']);
const HARD_BOUNCE_TYPE_CODES = new Set([1, 32768, 100000]);

const DROPPED_BOUNCE_TYPES = new Set([
    'smtpapierror',
    'invalidemailrequest',
    'blocked',
    'dmarcpolicy',
    'manuallydeactivated',
    'unconfirmed',
    'inbounderror',
    'templaterenderingfailed',
    'virusnotification',
]);
const DROPPED_BOUNCE_TYPE_CODES = new Set([8192, 100002, 100003, 100004, 100007, 100008, 100009, 100010]);

const SOFT_BOUNCE_TYPES = new Set([
    'softbounce',
    'transient',
    'dnserror',
    'spamnotification',
    'mailboxfull',
]);
const SOFT_BOUNCE_TYPE_CODES = new Set([2, 256, 512, 4096]);

function mapPostmarkEventType(ev: PostmarkWebhookEventPayload): NormalizedActivityEventType | undefined {
    switch (ev.RecordType) {
        case 'Delivery':
            return 'Delivered';
        case 'Bounce':
            return mapPostmarkBounceType(ev);
        case 'SpamComplaint':
            return 'Spam Complaint';
        case 'Open':
            return 'Opened';
        case 'Click':
            return 'Clicked';
        case 'SubscriptionChange':
            return mapPostmarkSubscriptionChange(ev);
        default:
            return undefined;
    }
}

/**
 * Maps Postmark's `SubscriptionChange` webhook.
 * - Ignores `HardBounce` and `SpamComplaint` because Postmark already sends dedicated `Bounce` /
 *   `SpamComplaint` webhooks for those events (emitting both would create duplicate suppressions).
 * - Emits `'Unsubscribed'` ONLY for recipient-initiated `ManualSuppression` (`Origin === 'Recipient'`),
 *   preventing admin/customer UI suppressions from being recorded as consent opt-outs.
 */
function mapPostmarkSubscriptionChange(
    ev: PostmarkWebhookEventPayload
): NormalizedActivityEventType | undefined {
    if (ev.SuppressSending !== true) {
        return undefined;
    }
    const reason = ev.SuppressionReason?.trim().toLowerCase();
    const origin = ev.Origin?.trim().toLowerCase();
    if (reason === 'manualsuppression' && origin === 'recipient') {
        return 'Unsubscribed';
    }
    return undefined;
}

/**
 * Classifies Postmark `Bounce` events strictly against Postmark's official bounce TypeCode table:
 * - Permanent address failures (`HardBounce` / `BadEmailAddress`) -> `'Hard Bounce'`
 * - Recipient complaints (`SpamComplaint` `100001`, NOT `512` `SpamNotification`) -> `'Spam Complaint'`
 * - Policy/API/block rejections (`Blocked`, `DMARCPolicy`, `SMTPApiError`, etc.) -> `'Dropped'`
 * - Explicit temporary/filter bounces (`SoftBounce`, `Transient`, `DnsError`, `SpamNotification`, `MailboxFull`) -> `'Soft Bounce'`
 * - Informational/non-bounce NDRs (`AutoResponder`, `Subscribe`, `AddressChange`, `ChallengeVerification`,
 *   `OpenRelayTest`, `Unknown`, or unlisted) -> `undefined` (ignored so healthy recipients are never auto-suppressed).
 */
function mapPostmarkBounceType(ev: PostmarkWebhookEventPayload): NormalizedActivityEventType | undefined {
    const bounceType = ev.Type?.trim().toLowerCase() ?? '';
    if (bounceType === 'spamcomplaint' || ev.TypeCode === 100001) {
        return 'Spam Complaint';
    }
    if (bounceType === 'unsubscribe' || ev.TypeCode === 16) {
        return 'Unsubscribed';
    }
    if (HARD_BOUNCE_TYPES.has(bounceType) || (ev.TypeCode !== undefined && HARD_BOUNCE_TYPE_CODES.has(ev.TypeCode))) {
        return 'Hard Bounce';
    }
    if (DROPPED_BOUNCE_TYPES.has(bounceType) || (ev.TypeCode !== undefined && DROPPED_BOUNCE_TYPE_CODES.has(ev.TypeCode))) {
        return 'Dropped';
    }
    if (SOFT_BOUNCE_TYPES.has(bounceType) || (ev.TypeCode !== undefined && SOFT_BOUNCE_TYPE_CODES.has(ev.TypeCode))) {
        return 'Soft Bounce';
    }
    return undefined;
}

/**
 * Embeds HTTP Basic Auth userinfo into a Postmark `InboundHookUrl` so Postmark can authenticate
 * inbound POSTs. Preserves existing URL userinfo; otherwise uses credential Basic Auth,
 * `webhookSecret` / `inboundSharedSecret`, or `clientState` (with username `'postmark'`).
 */
function buildAuthenticatedInboundUrl(
    notificationUrl: string,
    clientState: string | undefined,
    credentials?: PostmarkCredentials
): { Url?: string; ErrorMessage?: string } {
    let parsed: URL;
    try {
        parsed = new URL(notificationUrl);
    } catch {
        return { ErrorMessage: 'NotificationUrl is not a valid URL' };
    }
    const basicUser = credentials?.webhookBasicAuthUsername?.trim();
    const basicPass = credentials?.webhookBasicAuthPassword;

    if (parsed.username || parsed.password) {
        // Userinfo already in the URL is only usable if the inbound handler can verify it. Accepting
        // an unverifiable secret would report the subscription as active while every inbound POST
        // is rejected with 401.
        const urlUser = safeDecodeUriComponent(parsed.username);
        const urlPass = safeDecodeUriComponent(parsed.password);
        const sharedSecrets = [credentials?.webhookSecret, credentials?.inboundSharedSecret, clientState]
            .map((v) => v?.trim() ?? '')
            .filter((v) => v.length > 0);
        const matchesBasic =
            Boolean(basicUser) &&
            typeof basicPass === 'string' &&
            basicPass.trim().length > 0 &&
            urlUser === basicUser &&
            urlPass === basicPass;
        const matchesShared = urlPass.length > 0 && sharedSecrets.includes(urlPass);
        if (matchesBasic || matchesShared) {
            return { Url: parsed.toString() };
        }
        return {
            ErrorMessage:
                'NotificationUrl contains Basic Auth userinfo that does not match any webhook secret on the credential (webhookBasicAuthUsername/webhookBasicAuthPassword, webhookSecret) or ClientState, so inbound requests would be rejected. Remove the userinfo from the URL and configure the secret on the credential instead.',
        };
    }

    if (basicUser && typeof basicPass === 'string' && basicPass.trim().length > 0) {
        parsed.username = basicUser;
        parsed.password = basicPass;
        return { Url: parsed.toString() };
    }

    const secret =
        credentials?.webhookSecret?.trim() ||
        credentials?.inboundSharedSecret?.trim() ||
        clientState?.trim() ||
        '';
    if (secret.length > 0) {
        parsed.username = 'postmark';
        parsed.password = secret;
        return { Url: parsed.toString() };
    }

    return {
        ErrorMessage:
            'CreateSubscription requires webhook Basic Auth credentials, webhookSecret, or ClientState so Postmark can authenticate InboundHookUrl',
    };
}

function safeDecodeUriComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

interface PostmarkServerResponse {
    ID?: number | string;
    Name?: string;
    InboundDomain?: string;
    InboundAddress?: string;
    InboundHookUrl?: string;
}

/**
 * Returns an error message if the Postmark server already has an active inbound configuration
 * for a different domain or hook path, preventing a second subscription from silently clobbering it.
 */
function detectServerInboundConflict(
    currentServer: PostmarkServerResponse | undefined,
    targetDomain: string,
    targetNotificationUrl: string
): string | undefined {
    const existingDomain = currentServer?.InboundDomain?.trim() ?? '';
    const existingHookUrl = currentServer?.InboundHookUrl?.trim() ?? '';
    if (!existingDomain && !existingHookUrl) {
        return undefined;
    }
    const domainDiffers =
        existingDomain.length > 0 && existingDomain.toLowerCase() !== targetDomain.trim().toLowerCase();
    if (domainDiffers) {
        return `Postmark server already has an active inbound subscription for '${existingDomain}'. Delete the existing subscription or use a separate Postmark server before registering '${targetDomain}'.`;
    }
    if (existingHookUrl.length > 0) {
        const existingEndpoint = stripUrlUserinfo(existingHookUrl);
        const targetEndpoint = stripUrlUserinfo(targetNotificationUrl);
        if (existingEndpoint && targetEndpoint && existingEndpoint !== targetEndpoint) {
            if (!existingDomain) {
                return `Postmark server already has an active InboundHookUrl ('${existingEndpoint}') with no InboundDomain configured. Clear the Inbound Webhook URL in Postmark before creating this subscription.`;
            }
            return `Postmark server already has an active InboundHookUrl ('${existingEndpoint}'). Delete the existing subscription before registering a different endpoint.`;
        }
    }
    return undefined;
}

/**
 * Splits an MJ `ProviderDomainID` into the Postmark domain ID and whether the domain was adopted
 * (pre-existing in the Postmark account) rather than created by MJ.
 */
function parsePostmarkProviderDomainId(providerDomainId: string): { DomainID: string; Adopted: boolean } {
    const trimmed = providerDomainId.trim();
    if (trimmed.toLowerCase().startsWith(POSTMARK_ADOPTED_DOMAIN_PREFIX)) {
        return { DomainID: trimmed.slice(POSTMARK_ADOPTED_DOMAIN_PREFIX.length).trim(), Adopted: true };
    }
    return { DomainID: trimmed, Adopted: false };
}

function isPostmarkDuplicateDomainError(status: number, responseText: string): boolean {
    if (status !== 422 && status !== 409) {
        return false;
    }
    const parsed = safeParseJsonObject(responseText) as { ErrorCode?: number; Message?: string } | undefined;
    if (parsed?.ErrorCode === 512) {
        return true;
    }
    return typeof parsed?.Message === 'string' && parsed.Message.toLowerCase().includes('already exists');
}

/**
 * Truncates `value` so its UTF-8 JSON-serialized byte length (`Buffer.byteLength(JSON.stringify(...), 'utf8')`)
 * fits within `maxBytes`, avoiding splitting UTF-16 surrogate pairs.
 */
function truncateUtf8JsonString(
    value: string,
    maxBytes: number
): { Value: string; Truncated: boolean; OriginalBytes: number } {
    const originalBytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    if (originalBytes <= maxBytes) {
        return { Value: value, Truncated: false, OriginalBytes: originalBytes };
    }
    let low = 0;
    let high = value.length;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const slice = value.slice(0, mid);
        if (Buffer.byteLength(JSON.stringify(slice), 'utf8') <= maxBytes) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    // Avoid leaving a dangling high surrogate at the truncation boundary.
    if (low > 0) {
        const lastCode = value.charCodeAt(low - 1);
        if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
            low--;
        }
    }
    return { Value: value.slice(0, low), Truncated: true, OriginalBytes: originalBytes };
}

function stripUrlUserinfo(rawUrl: string): string | undefined {
    try {
        const parsed = new URL(rawUrl);
        parsed.username = '';
        parsed.password = '';
        return parsed.toString();
    } catch {
        return undefined;
    }
}

/**
 * Picks only non-secret fields from Postmark's `PUT /server` response so `ApiTokens` and
 * the Basic-Auth-bearing `InboundHookUrl` are never returned to callers or persisted in logs.
 */
function sanitizePostmarkServerResult(
    raw: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
    if (!raw) {
        return undefined;
    }
    const sanitized: Record<string, unknown> = {};
    for (const key of ['ID', 'Name', 'InboundDomain', 'InboundAddress'] as const) {
        if (raw[key] !== undefined) {
            sanitized[key] = raw[key];
        }
    }
    return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function mergePostmarkDomainResponses(
    dkim: PostmarkDomainResponse | undefined,
    returnPath: PostmarkDomainResponse | undefined
): PostmarkDomainResponse | undefined {
    if (!dkim && !returnPath) {
        return undefined;
    }
    return {
        ...dkim,
        ...returnPath,
        DKIMVerified: dkim?.DKIMVerified ?? returnPath?.DKIMVerified,
        DKIMHost: dkim?.DKIMHost || returnPath?.DKIMHost,
        DKIMTextValue: dkim?.DKIMTextValue || returnPath?.DKIMTextValue,
        DKIMPendingHost: dkim?.DKIMPendingHost || returnPath?.DKIMPendingHost,
        DKIMPendingTextValue: dkim?.DKIMPendingTextValue || returnPath?.DKIMPendingTextValue,
        ReturnPathDomainVerified: returnPath?.ReturnPathDomainVerified ?? dkim?.ReturnPathDomainVerified,
    };
}

function mapPostmarkDnsRecords(domain: PostmarkDomainResponse | undefined): DomainDNSRecord[] {
    if (!domain) {
        return [];
    }
    const records: DomainDNSRecord[] = [];
    const dkimHost = domain.DKIMPendingHost || domain.DKIMHost;
    const dkimValue = domain.DKIMPendingTextValue || domain.DKIMTextValue;
    if (dkimHost && dkimValue) {
        records.push({
            Type: 'TXT',
            Purpose: 'DKIM',
            Host: dkimHost,
            Value: dkimValue,
            Validated: Boolean(domain.DKIMVerified),
        });
    }
    if (domain.ReturnPathDomain) {
        records.push({
            Type: 'CNAME',
            Purpose: 'ReturnPath',
            Host: domain.ReturnPathDomain,
            Value: domain.ReturnPathDomainCNAMEValue || DEFAULT_RETURN_PATH_CNAME,
            Validated: Boolean(domain.ReturnPathDomainVerified),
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
            LastError: 'No valid v=DMARC1 TXT record found',
        };
    } catch (ex) {
        return {
            Type: 'TXT',
            Purpose: 'DMARC',
            Host: host,
            Value: '',
            Validated: false,
            LastError: ex instanceof Error ? ex.message : String(ex),
        };
    }
}

function safeParseJsonObject(text: string): Record<string, unknown> | undefined {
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

function extractHeaderCaseInsensitive(
    headers: Record<string, string | string[] | undefined> | undefined,
    target: string
): string | undefined {
    if (!headers) {
        return undefined;
    }
    const lowerTarget = target.toLowerCase();
    for (const [key, val] of Object.entries(headers)) {
        if (key.toLowerCase() === lowerTarget) {
            if (typeof val === 'string') return val;
            if (Array.isArray(val) && val.length > 0) return val[0];
        }
    }
    return undefined;
}
