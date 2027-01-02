/**
 * @fileoverview Channel-neutral inbound communication processor for `comms.inbound` work items.
 *
 * Responsibilities (§6.3):
 * 1. Deduplicates inbound messages by `(CommunicationProviderID, ProviderMessageID)` against
 *    `MJ: Communication Logs` (`Direction = 'Receiving'`).
 * 2. Resolves inline payloads (Twilio SMS/MMS, SendGrid Inbound Parse) or fetches pointer-only
 *    notifications (Microsoft Graph, Gmail) via the provider's `GetMessages` contract.
 * 3. Persists a `MJ: Communication Logs` row (`Direction = 'Receiving'`, `Status = 'Complete'`).
 * 4. Handles CTIA SMS compliance keywords (`STOP`, `HELP`, `START`) BEFORE agent routing,
 *    recording/revoking `MJ: Communication Suppressions` on the sender's SMS endpoint.
 * 5. Hands non-compliance messages to the registered {@link InboundCommsRouterCallback}
 *    (wired by MJServer to `AgentWakeTriggerService.Instance.RouteInboundCommsMessageWake`).
 *
 * @module @memberjunction/communication-engine
 */

import crypto from 'node:crypto';
import {
    IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import {
    MJCommunicationEndpointEntity,
    MJCommunicationLogEntity,
    MJCommunicationProviderMessageTypeEntity,
    MJCommunicationSenderEntity,
    MJCommunicationSuppressionEntity,
} from '@memberjunction/core-entities';
import {
    BaseCommunicationProvider,
    EvaluateInboundLoopSuppression,
    GetMessageMessage,
    ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import { BaseSingleton, EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CommunicationEngine } from './Engine';
import {
    BuildInboundLogIngressAttestation,
    RunWithTrustedInboundCommsIngress,
} from './InboundCommsIngressGuard';
import {
    ClassifySmsComplianceKeyword,
    CommsInboundWorkPayload,
    EvaluateInboundEmailSenderAuth,
    ExtractNormalizedMediaAttachments,
    ExtractTwilioMediaAttachments,
    HashNormalizedAddress,
    InboundCommsAttachment,
    InboundCommsChannel,
    InboundCommsMessage,
    InboundCommsRouteResult,
    InboundCommsRouterCallback,
    IsSmsYesKeyword,
    NormalizeInboundAddress,
    SmsComplianceKeyword,
} from './InboundCommsTypes';

export interface ProcessInboundWorkItemResult {
    readonly Success: boolean;
    readonly Deduplicated: boolean;
    readonly CommunicationLogID: string | null;
    readonly HandledByCompliance: boolean;
    readonly ComplianceAction: SmsComplianceKeyword;
    readonly ComplianceReplyText: string | null;
    readonly Message: InboundCommsMessage | null;
    readonly RouteResult: InboundCommsRouteResult | null;
    readonly ErrorMessage?: string;
}

export interface ProcessInboundWorkItemOptions {
    provider?: IMetadataProvider | null;
    credentials?: ProviderCredentialsBase;
    /** Optional override for fetching a pointer-only message (useful for unit tests). */
    fetchMessageById?: (
        providerId: string,
        messageId: string,
        identifier?: string
    ) => Promise<GetMessageMessage | null>;
    /** Optional router override (defaults to the singleton registered router). */
    router?: InboundCommsRouterCallback;
    /**
     * Optional explicit trusted RFC 8601 `authserv-id` allowlist overriding provider defaults
     * (`P1-9`). Passing an empty array `[]` fails closed on `Authentication-Results` headers.
     */
    trustedAuthservIds?: ReadonlyArray<string>;
}

interface ExistingInboundLogRow {
    ID: string;
}

/**
 * Checks whether an endpoint address is currently blocked by an active `MJ: Communication Suppressions`
 * row for `baseMessageTypeId` (used to enforce SMS STOP opt-out refusal before any outbound SMS send).
 */
export async function IsEndpointSuppressedForChannel(
    metadataProvider: IMetadataProvider,
    baseMessageTypeId: string,
    channel: InboundCommsChannel,
    rawAddress: string,
    contextUser: UserInfo
): Promise<{ Suppressed: boolean; Reason: string | null; EndpointID: string | null }> {
    const normalized = NormalizeInboundAddress(channel, rawAddress);
    if (!normalized) {
        return { Suppressed: false, Reason: null, EndpointID: null };
    }
    const valueHash = HashNormalizedAddress(normalized);
    const rv = RunView.FromMetadataProvider(metadataProvider);

    let epRes: { Success: boolean; Results?: Array<{ ID: string }> };
    try {
        epRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Communication Endpoints',
                ExtraFilter: `BaseMessageTypeID='${EscapeSQLString(baseMessageTypeId)}' AND ValueHash='${EscapeSQLString(valueHash)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
    } catch {
        // Fail closed on endpoint lookup exceptions to avoid delivering to opted-out recipients.
        return {
            Suppressed: true,
            Reason: 'Unable to verify recipient endpoint suppression status (failed closed).',
            EndpointID: null,
        };
    }
    if (!epRes.Success || !Array.isArray(epRes.Results)) {
        // Fail closed on endpoint lookup errors to avoid delivering to opted-out recipients.
        return {
            Suppressed: true,
            Reason: 'Unable to verify recipient endpoint suppression status (failed closed).',
            EndpointID: null,
        };
    }
    if (epRes.Results.length === 0) {
        return { Suppressed: false, Reason: null, EndpointID: null };
    }

    const endpointId = epRes.Results[0].ID;
    let suppRes: { Success: boolean; Results?: Array<{ ID: string; Reason: string; ExpiresAt: Date | string | null }> };
    try {
        suppRes = await rv.RunView<{ ID: string; Reason: string; ExpiresAt: Date | string | null }>(
            {
                EntityName: 'MJ: Communication Suppressions',
                ExtraFilter:
                    `CommunicationEndpointID='${EscapeSQLString(endpointId)}' AND Status='Active'` +
                    ` AND (BaseMessageTypeID IS NULL OR BaseMessageTypeID='${EscapeSQLString(baseMessageTypeId)}')`,
                Fields: ['ID', 'Reason', 'ExpiresAt'],
                ResultType: 'simple',
            },
            contextUser
        );
    } catch {
        // Fail closed on suppression lookup exceptions to avoid texting opted-out recipients.
        return {
            Suppressed: true,
            Reason: 'Unable to verify recipient suppression status (failed closed).',
            EndpointID: endpointId,
        };
    }
    if (!suppRes.Success || !Array.isArray(suppRes.Results)) {
        // Fail closed on suppression lookup errors to avoid texting opted-out recipients.
        return {
            Suppressed: true,
            Reason: 'Unable to verify recipient suppression status (failed closed).',
            EndpointID: endpointId,
        };
    }

    const nowMs = Date.now();
    for (const row of suppRes.Results) {
        if (row.ExpiresAt) {
            const exp = row.ExpiresAt instanceof Date ? row.ExpiresAt.getTime() : Date.parse(String(row.ExpiresAt));
            if (Number.isFinite(exp) && exp <= nowMs) {
                continue;
            }
        }
        return { Suppressed: true, Reason: row.Reason, EndpointID: endpointId };
    }

    return { Suppressed: false, Reason: null, EndpointID: endpointId };
}

/**
 * Singleton processor turning verified `comms.inbound` notifications into normalized
 * {@link InboundCommsMessage} records, `MJ: Communication Logs` (`Direction = 'Receiving'`) rows,
 * SMS compliance suppressions, and routed agent wakes.
 */
export class InboundCommsProcessor extends BaseSingleton<InboundCommsProcessor> {
    private _routerCallback: InboundCommsRouterCallback | null = null;

    public constructor() {
        super();
    }

    public static get Instance(): InboundCommsProcessor {
        return InboundCommsProcessor.getInstance<InboundCommsProcessor>();
    }

    /** Registers the server-side router callback (e.g. `AgentWakeTriggerService.RouteInboundCommsMessageWake`). */
    public RegisterRouter(callback: InboundCommsRouterCallback): void {
        this._routerCallback = callback;
    }

    public async ProcessInboundWorkItem(
        payload: CommsInboundWorkPayload,
        contextUser: UserInfo,
        options?: ProcessInboundWorkItemOptions
    ): Promise<ProcessInboundWorkItemResult> {
        const md: IMetadataProvider = options?.provider ?? Metadata.Provider;
        const notification = payload.Notification;
        if (!notification) {
            return {
                Success: false,
                Deduplicated: false,
                CommunicationLogID: null,
                HandledByCompliance: false,
                ComplianceAction: null,
                ComplianceReplyText: null,
                Message: null,
                RouteResult: null,
                ErrorMessage: 'Missing Notification in comms.inbound payload.',
            };
        }

        // Ignore non-message notifications (e.g. Graph lifecycle events or SendGrid activity batches).
        if (notification.Kind && notification.Kind !== 'message') {
            return {
                Success: true,
                Deduplicated: false,
                CommunicationLogID: null,
                HandledByCompliance: false,
                ComplianceAction: null,
                ComplianceReplyText: null,
                Message: null,
                RouteResult: {
                    Routed: false,
                    ReasonCode: 'NON_MESSAGE_NOTIFICATION',
                    Message: `Skipped non-message notification kind '${notification.Kind}'.`,
                },
            };
        }

        // 1. Resolve one or more messages from inline payload or provider pointer fetch.
        const resolvedItems = await this.resolveMessagesForNotification(payload, contextUser, md, options);
        if (!resolvedItems.Success || resolvedItems.Items.length === 0) {
            return {
                Success: false,
                Deduplicated: false,
                CommunicationLogID: null,
                HandledByCompliance: false,
                ComplianceAction: null,
                ComplianceReplyText: null,
                Message: null,
                RouteResult: null,
                ErrorMessage:
                    resolvedItems.ErrorMessage ?? 'Unable to resolve inbound message content for notification.',
            };
        }

        let lastResult: ProcessInboundWorkItemResult | null = null;
        for (const item of resolvedItems.Items) {
            const deliveryTargets = this.resolveDeliveryRecipients(payload, item.RawMessage);
            const targetsToRoute = deliveryTargets.length > 0 ? deliveryTargets : [''];
            for (const targetRecipient of targetsToRoute) {
                const perTargetMsgId =
                    payload.Channel === 'Email' && targetRecipient
                        ? `${item.ProviderMessageID}::rcpt:${targetRecipient}`
                        : item.ProviderMessageID;
                lastResult = await this.processSingleResolvedMessage(
                    payload,
                    perTargetMsgId,
                    item.RawMessage,
                    targetRecipient,
                    deliveryTargets,
                    contextUser,
                    md,
                    options
                );
                if (!lastResult.Success) {
                    return lastResult;
                }
            }
        }

        return (
            lastResult ?? {
                Success: true,
                Deduplicated: true,
                CommunicationLogID: null,
                HandledByCompliance: false,
                ComplianceAction: null,
                ComplianceReplyText: null,
                Message: null,
                RouteResult: null,
            }
        );
    }

    private async processSingleResolvedMessage(
        payload: CommsInboundWorkPayload,
        providerMessageId: string,
        rawMsg: GetMessageMessage,
        resolvedDeliveryRecipient: string,
        allDeliveryRecipients: readonly string[],
        contextUser: UserInfo,
        md: IMetadataProvider,
        options?: ProcessInboundWorkItemOptions
    ): Promise<ProcessInboundWorkItemResult> {
        const notification = payload.Notification;

        // 1. Check existing inbound log for (CommunicationProviderID, ProviderMessageID, Direction='Receiving').
        //    Only deduplicate when the prior attempt reached Status='Complete'; if an earlier attempt
        //    failed mid-compliance or mid-routing (Status='In-Progress'), reuse that log and resume!
        const existingLog = await this.findExistingInboundLog(
            md,
            payload.CommunicationProviderID,
            providerMessageId,
            contextUser
        );
        if (existingLog && existingLog.Status === 'Complete') {
            return {
                Success: true,
                Deduplicated: true,
                CommunicationLogID: existingLog.ID,
                HandledByCompliance: false,
                ComplianceAction: null,
                ComplianceReplyText: null,
                Message: null,
                RouteResult: null,
            };
        }

        const from = NormalizeInboundAddress(payload.Channel, rawMsg.From);
        const to =
            resolvedDeliveryRecipient ||
            NormalizeInboundAddress(payload.Channel, notification.Identifier || rawMsg.To);
        const subject = rawMsg.Subject?.trim() || null;
        const body = rawMsg.Body ?? '';
        const threadKey = rawMsg.ThreadID?.trim() || null;
        const receivedAtISO = payload.ReceivedAtISO || new Date().toISOString();
        const attachments = this.extractInboundAttachments(payload);
        const rawDataRecord = notification.RawData as Record<string, unknown> | undefined;
        const senderAuth =
            payload.Channel === 'Email'
                ? EvaluateInboundEmailSenderAuth(from, rawDataRecord, rawMsg.Headers, {
                      ProviderKey: payload.ProviderKey,
                      ...(options?.trustedAuthservIds !== undefined
                          ? { TrustedAuthservIds: options.trustedAuthservIds }
                          : {}),
                      RequireTrustedAuthservId: true,
                  })
                : { Verified: false, Detail: null };
        const loopSuppression =
            payload.Channel === 'Email'
                ? EvaluateInboundLoopSuppression({
                      Headers: rawMsg.Headers,
                      FromAddress: from,
                      RecipientAddresses: to ? [to] : [],
                      EnvelopeFrom:
                          typeof rawDataRecord?.['envelopeFrom'] === 'string'
                              ? rawDataRecord['envelopeFrom']
                              : undefined,
                  })
                : { Suppressed: false, Reason: null };

        // 2. Ensure sender endpoint exists for SMS compliance & tracking, then create/reuse 'In-Progress' log.
        const senderEndpoint =
            from && (payload.Channel === 'SMS' || payload.Channel === 'Email')
                ? await this.ensureCommunicationEndpoint(md, payload.BaseMessageTypeID, payload.Channel, from, contextUser)
                : null;

        let logEntity: MJCommunicationLogEntity | null = existingLog;
        if (!logEntity) {
            logEntity = await this.recordInboundCommunicationLog(
                md,
                {
                    CommunicationProviderID: payload.CommunicationProviderID,
                    BaseMessageTypeID: payload.BaseMessageTypeID,
                    ProviderMessageID: providerMessageId,
                    RecipientAddress: to || from,
                    CommunicationEndpointID: senderEndpoint?.ID ?? null,
                    ReceivedAtISO: receivedAtISO,
                    From: from,
                    To: to,
                    Subject: subject,
                    Body: body,
                    ThreadKey: threadKey,
                    Channel: payload.Channel,
                    ProviderKey: payload.ProviderKey,
                    CredentialID: payload.CredentialID,
                    SenderAuthVerified: senderAuth.Verified,
                },
                contextUser
            );
        }
        const logId = logEntity?.ID ?? null;

        const normalizedMessage: InboundCommsMessage = {
            Channel: payload.Channel,
            BaseMessageTypeID: payload.BaseMessageTypeID,
            ProviderKey: payload.ProviderKey,
            CommunicationProviderID: payload.CommunicationProviderID,
            CredentialID: payload.CredentialID,
            From: from,
            To: to,
            Subject: subject,
            Body: body,
            Attachments: attachments,
            ProviderMessageID: providerMessageId,
            ThreadKey: threadKey,
            ReceivedAtISO: receivedAtISO,
            CommunicationLogID: logId,
            SenderAuthVerified: payload.Channel === 'Email' ? senderAuth.Verified : undefined,
            SenderAuthDetail: senderAuth.Detail,
            ...(allDeliveryRecipients.length > 0 ? { DeliveryRecipients: allDeliveryRecipients } : {}),
            ...(rawMsg.ToRecipients ? { ToRecipients: rawMsg.ToRecipients } : {}),
            ...(rawMsg.CCRecipients ? { CCRecipients: rawMsg.CCRecipients } : {}),
            ...(rawMsg.HTMLBody ? { HTMLBody: rawMsg.HTMLBody } : {}),
            ...(rawMsg.InternetMessageID ? { InternetMessageID: rawMsg.InternetMessageID } : {}),
            ...(rawMsg.InReplyTo ? { InReplyTo: rawMsg.InReplyTo } : {}),
            ...(rawMsg.References ? { References: rawMsg.References } : {}),
            ...(rawMsg.Headers ? { Headers: rawMsg.Headers } : {}),
            ...(loopSuppression.Suppressed
                ? { LoopSuppressed: true, LoopSuppressionReason: loopSuppression.Reason }
                : {}),
        };

        // 3. Handle SMS compliance keywords (STOP / HELP / START) BEFORE routing to any agent.
        //    Fail closed: if STOP/START persistence fails, return Success: false (leaving log In-Progress) so WorkQueue retries.
        if (payload.Channel === 'SMS') {
            const keyword = ClassifySmsComplianceKeyword(body);
            if (keyword !== null) {
                const isYesKeyword = keyword === 'START' && IsSmsYesKeyword(body);
                const compliance = await this.handleSmsComplianceKeyword(
                    md,
                    keyword,
                    payload.BaseMessageTypeID,
                    senderEndpoint,
                    logId,
                    contextUser,
                    isYesKeyword,
                    payload.CommunicationProviderID,
                    to
                );
                if (!compliance.Success) {
                    return {
                        Success: false,
                        Deduplicated: false,
                        CommunicationLogID: logId,
                        HandledByCompliance: false,
                        ComplianceAction: keyword,
                        ComplianceReplyText: null,
                        Message: normalizedMessage,
                        RouteResult: null,
                        ErrorMessage: compliance.ErrorMessage ?? `Failed to persist SMS ${keyword} compliance state.`,
                    };
                }
                if (compliance.Handled) {
                    await this.markInboundLogComplete(logEntity);
                    return {
                        Success: true,
                        Deduplicated: false,
                        CommunicationLogID: logId,
                        HandledByCompliance: true,
                        ComplianceAction: keyword,
                        ComplianceReplyText: compliance.ReplyText,
                        Message: normalizedMessage,
                        RouteResult: null,
                    };
                }
            }
        }

        // 3b. Deterministic RFC 3834 bounce/auto-reply/bulk/self-loop suppression: store only, zero wake.
        if (loopSuppression.Suppressed) {
            await this.markInboundLogComplete(logEntity);
            return {
                Success: true,
                Deduplicated: false,
                CommunicationLogID: logId,
                HandledByCompliance: false,
                ComplianceAction: null,
                ComplianceReplyText: null,
                Message: normalizedMessage,
                RouteResult: {
                    Routed: false,
                    ReasonCode: 'LOOP_SUPPRESSED',
                    Message: loopSuppression.Reason ?? 'Automated or loop inbound email suppressed.',
                },
            };
        }

        // 4. Route normalized message through registered router callback (e.g. AgentWakeTriggerService).
        //    If routing throws, log remains 'In-Progress' so retry will NOT be deduplicated away!
        const router = options?.router ?? this._routerCallback;
        const routeResult = router ? await router(normalizedMessage, md) : null;

        await this.markInboundLogComplete(logEntity);

        return {
            Success: true,
            Deduplicated: false,
            CommunicationLogID: logId,
            HandledByCompliance: false,
            ComplianceAction: null,
            ComplianceReplyText: null,
            Message: normalizedMessage,
            RouteResult: routeResult,
        };
    }

    private resolveDeliveryRecipients(
        payload: CommsInboundWorkPayload,
        rawMsg: GetMessageMessage
    ): string[] {
        const notification = payload.Notification;
        if (payload.Channel === 'Email') {
            const recipients: string[] = [];
            const seen = new Set<string>();
            const addAddr = (raw: string | undefined): void => {
                if (!raw) {
                    return;
                }
                const normalized = NormalizeInboundAddress('Email', raw);
                if (normalized && !seen.has(normalized)) {
                    seen.add(normalized);
                    recipients.push(normalized);
                }
            };
            if (Array.isArray(notification.DeliveryRecipients) && notification.DeliveryRecipients.length > 0) {
                for (const rcpt of notification.DeliveryRecipients) {
                    addAddr(rcpt);
                }
            } else if (notification.Identifier) {
                addAddr(notification.Identifier);
            } else if (rawMsg.To) {
                addAddr(rawMsg.To);
            }
            return recipients;
        }
        const single = NormalizeInboundAddress(payload.Channel, rawMsg.To || notification.Identifier);
        return single ? [single] : [];
    }

    private extractInboundAttachments(payload: CommsInboundWorkPayload): InboundCommsAttachment[] {
        const notification = payload.Notification;
        if (Array.isArray(notification.StoredAttachments) && notification.StoredAttachments.length > 0) {
            return notification.StoredAttachments.map((att) => ({
                FileID: att.FileID,
                FileName: att.FileName,
                ContentType: att.ContentType,
                SizeBytes: att.SizeBytes,
                Sha256Hex: att.Sha256Hex,
                ...(att.ContentID ? { ContentID: att.ContentID } : {}),
                ...(att.Blocked ? { Blocked: true } : {}),
                ...(att.BlockedReason ? { BlockedReason: att.BlockedReason } : {}),
            }));
        }
        if (payload.ProviderKey.toLowerCase() === 'twilio') {
            return ExtractTwilioMediaAttachments(notification.RawData as Record<string, unknown> | undefined);
        }
        return ExtractNormalizedMediaAttachments(notification.RawData as Record<string, unknown> | undefined);
    }

        private async markInboundLogComplete(logEntity: MJCommunicationLogEntity | null): Promise<void> {
        if (!logEntity || logEntity.Status === 'Complete') {
            return;
        }
        logEntity.Status = 'Complete';
        if (typeof logEntity.Save === 'function') {
            const saved = await RunWithTrustedInboundCommsIngress(logEntity, () => logEntity.Save());
            if (!saved) {
                LogError(
                    `InboundCommsProcessor: failed to mark CommunicationLog '${logEntity.ID}' complete: ${
                        logEntity.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
        }
    }

    private async resolveMessagesForNotification(
        payload: CommsInboundWorkPayload,
        contextUser: UserInfo,
        md: IMetadataProvider,
        options?: ProcessInboundWorkItemOptions
    ): Promise<{ Success: boolean; Items: Array<{ ProviderMessageID: string; RawMessage: GetMessageMessage }>; ErrorMessage?: string }> {
        const notification = payload.Notification;
        // Inline delivery (Twilio SMS/MMS, SendGrid Inbound Parse)
        if (notification.Message) {
            const msgId =
                notification.Message.InternetMessageID?.trim() ||
                (notification.MessageIDs && notification.MessageIDs[0]?.trim()) ||
                notification.Message.ExternalSystemRecordID?.trim() ||
                (typeof notification.RawData?.['MessageSid'] === 'string'
                    ? notification.RawData['MessageSid'].trim()
                    : '') ||
                this.computeStableSyntheticMessageId(payload);
            return { Success: true, Items: [{ ProviderMessageID: msgId, RawMessage: notification.Message }] };
        }

        // Pointer fetch for explicit MessageIDs (e.g. Microsoft Graph)
        const messageIds = (notification.MessageIDs ?? []).map((id) => id.trim()).filter((id) => id.length > 0);
        if (messageIds.length > 0) {
            const items: Array<{ ProviderMessageID: string; RawMessage: GetMessageMessage }> = [];
            for (const msgId of messageIds) {
                const fetched = options?.fetchMessageById
                    ? await options.fetchMessageById(payload.CommunicationProviderID, msgId, notification.Identifier)
                    : await this.fetchSingleMessageFromProvider(
                          payload.CommunicationProviderID,
                          msgId,
                          notification.Identifier,
                          options?.credentials,
                          contextUser,
                          md
                      );
                if (!fetched) {
                    return {
                        Success: false,
                        Items: [],
                        ErrorMessage: `Unable to fetch inbound message '${msgId}' from provider '${payload.ProviderKey}'.`,
                    };
                }
                items.push({ ProviderMessageID: fetched.ExternalSystemRecordID?.trim() || msgId, RawMessage: fetched });
            }
            return { Success: true, Items: items };
        }

        // Hint-only notification (e.g. Gmail Pub/Sub historyId without explicit MessageIDs)
        const recent = await this.fetchRecentMailboxMessagesFromProvider(
            payload.CommunicationProviderID,
            notification.Identifier,
            options?.credentials,
            contextUser,
            md
        );
        if (recent.length === 0) {
            return {
                Success: false,
                Items: [],
                ErrorMessage: `No fetchable messages returned for hint notification on provider '${payload.ProviderKey}'.`,
            };
        }
        return {
            Success: true,
            Items: recent.map((m) => ({
                ProviderMessageID: m.ExternalSystemRecordID?.trim() || this.computeStableSyntheticMessageId(payload, m),
                RawMessage: m,
            })),
        };
    }

    private computeStableSyntheticMessageId(
        payload: CommsInboundWorkPayload,
        msg?: GetMessageMessage
    ): string {
        // Never include ingress-time ReceivedAtISO so webhook redeliveries produce the exact same dedup key.
        const hash = crypto
            .createHash('sha256')
            .update(
                JSON.stringify({
                    provider: payload.CommunicationProviderID,
                    subscriptionId: payload.Notification.SubscriptionID ?? null,
                    identifier: payload.Notification.Identifier ?? null,
                    from: msg?.From ?? payload.Notification.Message?.From ?? null,
                    to: msg?.To ?? payload.Notification.Message?.To ?? null,
                    subject: msg?.Subject ?? payload.Notification.Message?.Subject ?? null,
                    body: msg?.Body ?? payload.Notification.Message?.Body ?? null,
                    externalId: msg?.ExternalSystemRecordID ?? payload.Notification.Message?.ExternalSystemRecordID ?? null,
                })
            )
            .digest('hex');
        return `synthetic:${hash.slice(0, 32)}`;
    }

    private async findExistingInboundLog(
        md: IMetadataProvider,
        providerId: string,
        providerMessageId: string,
        contextUser: UserInfo
    ): Promise<MJCommunicationLogEntity | null> {
        const rv = RunView.FromMetadataProvider(md);
        const res = await rv.RunView<MJCommunicationLogEntity>(
            {
                EntityName: 'MJ: Communication Logs',
                ExtraFilter:
                    `CommunicationProviderID='${EscapeSQLString(providerId)}'` +
                    ` AND ProviderMessageID='${EscapeSQLString(providerMessageId)}'` +
                    ` AND Direction='Receiving'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (res.Success && Array.isArray(res.Results) && res.Results.length > 0) {
            return res.Results[0];
        }
        return null;
    }

    private async fetchSingleMessageFromProvider(
        providerId: string,
        messageId: string,
        identifier: string | undefined,
        credentials: ProviderCredentialsBase | undefined,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<GetMessageMessage | null> {
        try {
            await CommunicationEngine.Instance.Config(false, contextUser, md);
            const providerMeta = CommunicationEngine.Instance.Providers.find((p) =>
                UUIDsEqual(p.ID, providerId)
            );
            if (!providerMeta) {
                return null;
            }
            const providerInstance: BaseCommunicationProvider = CommunicationEngine.Instance.GetProvider(
                providerMeta.Name
            );
            if (typeof providerInstance.GetSingleMessage === 'function') {
                const singleRes = await providerInstance.GetSingleMessage(
                    {
                        MessageID: messageId,
                        ContextData: identifier ? { Email: identifier } : undefined,
                    },
                    credentials
                );
                if (singleRes.Success && singleRes.Message) {
                    return singleRes.Message;
                }
            }
            return null;
        } catch (err) {
            LogError(
                `InboundCommsProcessor.fetchSingleMessageFromProvider failed for provider='${providerId}', messageId='${messageId}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return null;
        }
    }

    private async fetchRecentMailboxMessagesFromProvider(
        providerId: string,
        identifier: string | undefined,
        credentials: ProviderCredentialsBase | undefined,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<GetMessageMessage[]> {
        try {
            await CommunicationEngine.Instance.Config(false, contextUser, md);
            const providerMeta = CommunicationEngine.Instance.Providers.find((p) =>
                UUIDsEqual(p.ID, providerId)
            );
            if (!providerMeta) {
                return [];
            }
            const providerInstance: BaseCommunicationProvider = CommunicationEngine.Instance.GetProvider(
                providerMeta.Name
            );
            if (typeof providerInstance.GetMessages !== 'function') {
                return [];
            }
            // Fetch recent unread inbox messages for hint-mode providers (e.g. Gmail Pub/Sub).
            const HINT_MODE_FETCH_BATCH_SIZE = 10;
            const res = await providerInstance.GetMessages(
                {
                    NumMessages: HINT_MODE_FETCH_BATCH_SIZE,
                    UnreadOnly: true,
                    Identifier: identifier,
                    ContextData: identifier ? { Email: identifier, query: 'in:inbox' } : { query: 'in:inbox' },
                },
                credentials
            );
            return res.Success && Array.isArray(res.Messages) ? res.Messages : [];
        } catch (err) {
            LogError(
                `InboundCommsProcessor.fetchRecentMailboxMessagesFromProvider failed for provider='${providerId}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return [];
        }
    }

    private async ensureCommunicationEndpoint(
        md: IMetadataProvider,
        baseMessageTypeId: string,
        channel: InboundCommsChannel,
        normalizedValue: string,
        contextUser: UserInfo
    ): Promise<MJCommunicationEndpointEntity | null> {
        const valueHash = HashNormalizedAddress(normalizedValue);
        const rv = RunView.FromMetadataProvider(md);
        const existing = await rv.RunView<MJCommunicationEndpointEntity>(
            {
                EntityName: 'MJ: Communication Endpoints',
                ExtraFilter:
                    `BaseMessageTypeID='${EscapeSQLString(baseMessageTypeId)}'` +
                    ` AND ValueHash='${EscapeSQLString(valueHash)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (existing.Success && Array.isArray(existing.Results) && existing.Results.length > 0) {
            return existing.Results[0];
        }

        const ep = await md.GetEntityObject<MJCommunicationEndpointEntity>(
            'MJ: Communication Endpoints',
            contextUser
        );
        ep.NewRecord();
        ep.BaseMessageTypeID = baseMessageTypeId;
        ep.NormalizedValue = normalizedValue;
        ep.ValueHash = valueHash;
        ep.Domain = channel === 'Email' && normalizedValue.includes('@') ? normalizedValue.split('@')[1] : null;
        ep.Status = 'Active';
        const saved = await ep.Save();
        return saved ? ep : null;
    }

    private async recordInboundCommunicationLog(
        md: IMetadataProvider,
        data: {
            CommunicationProviderID: string;
            BaseMessageTypeID: string;
            ProviderMessageID: string;
            RecipientAddress: string;
            CommunicationEndpointID: string | null;
            ReceivedAtISO: string;
            From: string;
            To: string;
            Subject: string | null;
            Body: string;
            ThreadKey: string | null;
            Channel: InboundCommsChannel;
            ProviderKey: string;
            CredentialID: string | null;
            SenderAuthVerified: boolean;
        },
        contextUser: UserInfo
    ): Promise<MJCommunicationLogEntity | null> {
        const providerMessageTypeId = await this.resolveProviderMessageTypeId(
            md,
            data.CommunicationProviderID,
            data.BaseMessageTypeID,
            contextUser
        );
        if (!providerMessageTypeId) {
            LogError(
                `InboundCommsProcessor: no CommunicationProviderMessageType found for provider='${data.CommunicationProviderID}', baseType='${data.BaseMessageTypeID}'.`
            );
            return null;
        }

        const log = await md.GetEntityObject<MJCommunicationLogEntity>(
            'MJ: Communication Logs',
            contextUser
        );
        log.NewRecord();
        log.CommunicationProviderID = data.CommunicationProviderID;
        log.CommunicationProviderMessageTypeID = providerMessageTypeId;
        log.Direction = 'Receiving';
        log.Status = 'In-Progress';
        log.MessageDate = new Date(data.ReceivedAtISO);
        log.ProviderMessageID = data.ProviderMessageID;
        log.SenderAddress = data.From || null;
        log.RecipientAddress = data.RecipientAddress || null;
        log.CommunicationEndpointID = data.CommunicationEndpointID;
        log.IsDryRun = false;
        log.ComplianceDecision = JSON.stringify(
            BuildInboundLogIngressAttestation({
                Channel: data.Channel,
                ProviderKey: data.ProviderKey,
                CommunicationProviderID: data.CommunicationProviderID,
                ProviderMessageID: data.ProviderMessageID,
                FromNormalized: data.From,
                ToNormalized: data.To,
                SenderAuthVerified: data.SenderAuthVerified,
                RecordedAtISO: data.ReceivedAtISO,
            })
        );
        log.MessageContent = JSON.stringify({
            Channel: data.Channel,
            ProviderKey: data.ProviderKey,
            CredentialID: data.CredentialID,
            From: data.From,
            To: data.To,
            Subject: data.Subject,
            Body: data.Body,
            ThreadKey: data.ThreadKey,
            ReceivedAtISO: data.ReceivedAtISO,
            SenderAuthVerified: data.SenderAuthVerified,
        });
        const saved = await RunWithTrustedInboundCommsIngress(log, () => log.Save());
        if (!saved) {
            LogError(
                `InboundCommsProcessor: failed to persist inbound CommunicationLog: ${
                    log.LatestResult?.CompleteMessage || log.LatestResult?.Message || 'unknown error'
                }`
            );
            return null;
        }
        return log;
    }

    private async resolveProviderMessageTypeId(
        md: IMetadataProvider,
        providerId: string,
        baseMessageTypeId: string,
        contextUser: UserInfo
    ): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(md);
        const res = await rv.RunView<MJCommunicationProviderMessageTypeEntity>(
            {
                EntityName: 'MJ: Communication Provider Message Types',
                ExtraFilter:
                    `CommunicationProviderID='${EscapeSQLString(providerId)}'` +
                    ` AND CommunicationBaseMessageTypeID='${EscapeSQLString(baseMessageTypeId)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (res.Success && Array.isArray(res.Results) && res.Results.length > 0) {
            return res.Results[0].ID;
        }
        return null;
    }

    private async handleSmsComplianceKeyword(
        md: IMetadataProvider,
        keyword: Exclude<SmsComplianceKeyword, null>,
        baseMessageTypeId: string,
        senderEndpoint: MJCommunicationEndpointEntity | null,
        communicationLogId: string | null,
        contextUser: UserInfo,
        isYesKeyword: boolean = false,
        communicationProviderId?: string | null,
        destinationAddress?: string | null
    ): Promise<{ Success: boolean; Handled: boolean; ReplyText: string; ErrorMessage?: string }> {
        if (keyword === 'HELP') {
            return {
                Success: true,
                Handled: true,
                ReplyText:
                    'You are receiving assistant messages from MemberJunction. Reply STOP to opt out or START to resume.',
            };
        }

        if (!senderEndpoint) {
            return {
                Success: false,
                Handled: false,
                ReplyText: '',
                ErrorMessage: `Cannot persist SMS ${keyword} compliance state because sender endpoint could not be resolved or created.`,
            };
        }

        const rv = RunView.FromMetadataProvider(md);
        const existingRes = await rv.RunView<MJCommunicationSuppressionEntity>(
            {
                EntityName: 'MJ: Communication Suppressions',
                ExtraFilter:
                    `CommunicationEndpointID='${EscapeSQLString(senderEndpoint.ID)}'` +
                    ` AND Reason='User Unsubscribe' AND Status='Active'` +
                    ` AND (BaseMessageTypeID IS NULL OR BaseMessageTypeID='${EscapeSQLString(baseMessageTypeId)}')`,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!existingRes.Success) {
            return {
                Success: false,
                Handled: false,
                ReplyText: '',
                ErrorMessage: `Failed to query existing SMS suppressions for endpoint '${senderEndpoint.ID}': ${existingRes.ErrorMessage ?? 'unknown'}`,
            };
        }
        // Match ComplianceGate semantics: ignore expired suppressions and only match global
        // suppressions or suppressions scoped to the Communication Sender owning this destination.
        const nowMs = Date.now();
        const applicableSenderIds = await this.resolveApplicableSmsSenderIds(
            rv,
            communicationProviderId ?? null,
            destinationAddress ?? null,
            contextUser
        );
        const activeSuppressions = (Array.isArray(existingRes.Results) ? existingRes.Results : []).filter((s) => {
            if (s.Status !== 'Active') return false;
            if (s.ExpiresAt && s.ExpiresAt.getTime() <= nowMs) return false;
            if (s.CommunicationSenderID != null && !applicableSenderIds.Has(s.CommunicationSenderID)) {
                return false;
            }
            return true;
        });

        if (keyword === 'STOP') {
            if (activeSuppressions.length === 0) {
                const supp = await md.GetEntityObject<MJCommunicationSuppressionEntity>(
                    'MJ: Communication Suppressions',
                    contextUser
                );
                supp.NewRecord();
                supp.CommunicationEndpointID = senderEndpoint.ID;
                supp.BaseMessageTypeID = baseMessageTypeId;
                supp.Reason = 'User Unsubscribe';
                supp.Source = 'Provider Webhook';
                supp.Status = 'Active';
                supp.EffectiveAt = new Date();
                supp.CommunicationLogID = communicationLogId;
                const saved = await supp.Save();
                if (!saved) {
                    const errMsg =
                        supp.LatestResult?.CompleteMessage || supp.LatestResult?.Message || 'unknown';
                    LogError(
                        `InboundCommsProcessor: failed to persist SMS STOP suppression for endpoint '${senderEndpoint.ID}': ${errMsg}`
                    );
                    return {
                        Success: false,
                        Handled: false,
                        ReplyText: '',
                        ErrorMessage: `Failed to persist SMS STOP suppression: ${errMsg}`,
                    };
                }
            }
            return {
                Success: true,
                Handled: true,
                ReplyText: 'You have been unsubscribed from SMS messages. Reply START to resubscribe.',
            };
        }

        // Bare 'yes' only acts as CTIA START when the sender is actively opted out via User Unsubscribe.
        if (isYesKeyword && activeSuppressions.length === 0) {
            return { Success: true, Handled: false, ReplyText: '' };
        }

        // keyword === 'START' -> revoke active User Unsubscribe suppressions for this SMS endpoint
        const now = new Date();
        for (const supp of activeSuppressions) {
            supp.Status = 'Revoked';
            supp.RevokedAt = now;
            supp.RevokedByUserID = contextUser.ID;
            const saved = await supp.Save();
            if (!saved) {
                const errMsg =
                    supp.LatestResult?.CompleteMessage || supp.LatestResult?.Message || 'unknown';
                return {
                    Success: false,
                    Handled: false,
                    ReplyText: '',
                    ErrorMessage: `Failed to revoke SMS suppression on START: ${errMsg}`,
                };
            }
        }
        return {
            Success: true,
            Handled: true,
            ReplyText: 'You have been resubscribed to SMS messages. Reply STOP to opt out.',
        };
    }

    private async resolveApplicableSmsSenderIds(
        rv: RunView,
        communicationProviderId: string | null,
        destinationAddress: string | null,
        contextUser: UserInfo
    ): Promise<UUIDSet> {
        const senderIds = new UUIDSet();
        const normalizedDest = destinationAddress ? NormalizeInboundAddress('SMS', destinationAddress) : '';
        if (!normalizedDest) {
            return senderIds;
        }
        try {
            const filterParts = [`Status='Active'`];
            if (communicationProviderId) {
                filterParts.push(`CommunicationProviderID='${EscapeSQLString(communicationProviderId)}'`);
            }
            const sendersRes = await rv.RunView<MJCommunicationSenderEntity>(
                {
                    EntityName: 'MJ: Communication Senders',
                    ExtraFilter: filterParts.join(' AND '),
                    ResultType: 'entity_object',
                },
                contextUser
            );
            if (!sendersRes.Success || !Array.isArray(sendersRes.Results)) {
                return senderIds;
            }
            const byId = new Map<string, MJCommunicationSenderEntity>();
            for (const s of sendersRes.Results) {
                byId.set(s.ID.toLowerCase(), s);
            }
            for (const s of sendersRes.Results) {
                const senderPhone = s.FromPhone ? NormalizeInboundAddress('SMS', s.FromPhone) : '';
                if (senderPhone && senderPhone === normalizedDest) {
                    // Include matched sender and its ancestor chain (matching ComplianceGate.evaluateSuppressions).
                    let cursor: MJCommunicationSenderEntity | undefined = s;
                    const visited = new Set<string>();
                    while (cursor && !visited.has(cursor.ID.toLowerCase())) {
                        visited.add(cursor.ID.toLowerCase());
                        senderIds.Add(cursor.ID);
                        cursor = cursor.ParentSenderID ? byId.get(cursor.ParentSenderID.toLowerCase()) : undefined;
                    }
                }
            }
        } catch {
            // Non-fatal: global suppressions (CommunicationSenderID IS NULL) still apply
        }
        return senderIds;
    }
}
