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
    MJCommunicationSuppressionEntity,
} from '@memberjunction/core-entities';
import {
    BaseCommunicationProvider,
    GetMessageMessage,
    ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import { BaseSingleton, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { CommunicationEngine } from './Engine';
import {
    ClassifySmsComplianceKeyword,
    CommsInboundWorkPayload,
    ExtractTwilioMediaAttachments,
    HashNormalizedAddress,
    InboundCommsAttachment,
    InboundCommsChannel,
    InboundCommsMessage,
    InboundCommsRouteResult,
    InboundCommsRouterCallback,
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

    const epRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Communication Endpoints',
            ExtraFilter: `BaseMessageTypeID='${EscapeSQLString(baseMessageTypeId)}' AND ValueHash='${EscapeSQLString(valueHash)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        contextUser
    );
    if (!epRes.Success || !Array.isArray(epRes.Results) || epRes.Results.length === 0) {
        return { Suppressed: false, Reason: null, EndpointID: null };
    }

    const endpointId = epRes.Results[0].ID;
    const suppRes = await rv.RunView<{ ID: string; Reason: string; ExpiresAt: Date | string | null }>(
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

        // 1. Resolve provider message ID (stable external key for deduplication).
        const candidateMsgId =
            (notification.MessageIDs && notification.MessageIDs[0]?.trim()) ||
            (typeof notification.RawData?.['MessageSid'] === 'string'
                ? notification.RawData['MessageSid'].trim()
                : '') ||
            this.computeSyntheticMessageId(payload);

        // 2. Deduplicate by (CommunicationProviderID, ProviderMessageID) on Direction = 'Receiving'.
        const existingLogId = await this.findExistingInboundLogId(
            md,
            payload.CommunicationProviderID,
            candidateMsgId,
            contextUser
        );
        if (existingLogId) {
            return {
                Success: true,
                Deduplicated: true,
                CommunicationLogID: existingLogId,
                HandledByCompliance: false,
                ComplianceAction: null,
                ComplianceReplyText: null,
                Message: null,
                RouteResult: null,
            };
        }

        // 3. Resolve message content (inline or pointer fetch).
        let rawMsg: GetMessageMessage | null = notification.Message ?? null;
        if (!rawMsg && candidateMsgId) {
            if (options?.fetchMessageById) {
                rawMsg = await options.fetchMessageById(
                    payload.CommunicationProviderID,
                    candidateMsgId,
                    notification.Identifier
                );
            } else {
                rawMsg = await this.fetchMessageFromProvider(
                    payload.CommunicationProviderID,
                    candidateMsgId,
                    notification.Identifier,
                    options?.credentials,
                    contextUser,
                    md
                );
            }
        }
        if (!rawMsg) {
            return {
                Success: false,
                Deduplicated: false,
                CommunicationLogID: null,
                HandledByCompliance: false,
                ComplianceAction: null,
                ComplianceReplyText: null,
                Message: null,
                RouteResult: null,
                ErrorMessage: `Unable to resolve inbound message body for ProviderMessageID '${candidateMsgId}'.`,
            };
        }

        const from = NormalizeInboundAddress(payload.Channel, rawMsg.From);
        const to = NormalizeInboundAddress(payload.Channel, rawMsg.To || notification.Identifier);
        const subject = rawMsg.Subject?.trim() || null;
        const body = rawMsg.Body ?? '';
        const threadKey = rawMsg.ThreadID?.trim() || null;
        const receivedAtISO = payload.ReceivedAtISO || new Date().toISOString();
        const attachments: InboundCommsAttachment[] =
            payload.ProviderKey.toLowerCase() === 'twilio'
                ? ExtractTwilioMediaAttachments(notification.RawData as Record<string, unknown> | undefined)
                : [];

        // 4. Ensure sender endpoint exists for SMS compliance & tracking, then record Direction='Receiving' log.
        const senderEndpoint =
            from && (payload.Channel === 'SMS' || payload.Channel === 'Email')
                ? await this.ensureCommunicationEndpoint(md, payload.BaseMessageTypeID, payload.Channel, from, contextUser)
                : null;

        const logId = await this.recordInboundCommunicationLog(
            md,
            {
                CommunicationProviderID: payload.CommunicationProviderID,
                BaseMessageTypeID: payload.BaseMessageTypeID,
                ProviderMessageID: candidateMsgId,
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
            },
            contextUser
        );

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
            ProviderMessageID: candidateMsgId,
            ThreadKey: threadKey,
            ReceivedAtISO: receivedAtISO,
            CommunicationLogID: logId,
        };

        // 5. Handle SMS compliance keywords (STOP / HELP / START) BEFORE routing to any agent.
        if (payload.Channel === 'SMS') {
            const keyword = ClassifySmsComplianceKeyword(body);
            if (keyword !== null) {
                const compliance = await this.handleSmsComplianceKeyword(
                    md,
                    keyword,
                    payload.BaseMessageTypeID,
                    senderEndpoint,
                    logId,
                    contextUser
                );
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

        // 6. Route normalized message through registered router callback (e.g. AgentWakeTriggerService).
        const router = options?.router ?? this._routerCallback;
        const routeResult = router ? await router(normalizedMessage) : null;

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

    private computeSyntheticMessageId(payload: CommsInboundWorkPayload): string {
        const hash = crypto
            .createHash('sha256')
            .update(
                JSON.stringify({
                    provider: payload.CommunicationProviderID,
                    receivedAt: payload.ReceivedAtISO,
                    notification: payload.Notification,
                })
            )
            .digest('hex');
        return `synthetic:${hash.slice(0, 32)}`;
    }

    private async findExistingInboundLogId(
        md: IMetadataProvider,
        providerId: string,
        providerMessageId: string,
        contextUser: UserInfo
    ): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(md);
        const res = await rv.RunView<ExistingInboundLogRow>(
            {
                EntityName: 'MJ: Communication Logs',
                ExtraFilter:
                    `CommunicationProviderID='${EscapeSQLString(providerId)}'` +
                    ` AND ProviderMessageID='${EscapeSQLString(providerMessageId)}'` +
                    ` AND Direction='Receiving'`,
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

    private async fetchMessageFromProvider(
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
            if (typeof providerInstance.GetMessages !== 'function') {
                return null;
            }
            const res = await providerInstance.GetMessages(
                {
                    NumMessages: 1,
                    ContextData: {
                        MessageID: messageId,
                        Mailbox: identifier,
                    },
                },
                credentials
            );
            if (!res.Success || !Array.isArray(res.Messages) || res.Messages.length === 0) {
                return null;
            }
            return res.Messages[0];
        } catch (err) {
            LogError(
                `InboundCommsProcessor.fetchMessageFromProvider failed for provider='${providerId}', messageId='${messageId}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return null;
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
        },
        contextUser: UserInfo
    ): Promise<string | null> {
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
        log.Status = 'Complete';
        log.MessageDate = new Date(data.ReceivedAtISO);
        log.ProviderMessageID = data.ProviderMessageID;
        log.RecipientAddress = data.RecipientAddress || null;
        log.CommunicationEndpointID = data.CommunicationEndpointID;
        log.IsDryRun = false;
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
        });
        const saved = await log.Save();
        if (!saved) {
            LogError(
                `InboundCommsProcessor: failed to persist inbound CommunicationLog: ${
                    log.LatestResult?.CompleteMessage || log.LatestResult?.Message || 'unknown error'
                }`
            );
            return null;
        }
        return log.ID;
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
        contextUser: UserInfo
    ): Promise<{ ReplyText: string }> {
        if (keyword === 'HELP') {
            return {
                ReplyText:
                    'You are receiving assistant messages from MemberJunction. Reply STOP to opt out or START to resume.',
            };
        }

        if (!senderEndpoint) {
            return {
                ReplyText:
                    keyword === 'STOP'
                        ? 'You have been unsubscribed from SMS messages. Reply START to resubscribe.'
                        : 'You have been resubscribed to SMS messages. Reply STOP to opt out.',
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
        const activeSuppressions =
            existingRes.Success && Array.isArray(existingRes.Results) ? existingRes.Results : [];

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
                    LogError(
                        `InboundCommsProcessor: failed to persist SMS STOP suppression for endpoint '${senderEndpoint.ID}': ${
                            supp.LatestResult?.CompleteMessage || supp.LatestResult?.Message || 'unknown'
                        }`
                    );
                }
            }
            return {
                ReplyText: 'You have been unsubscribed from SMS messages. Reply START to resubscribe.',
            };
        }

        // keyword === 'START' -> revoke active User Unsubscribe suppressions for this SMS endpoint
        const now = new Date();
        for (const supp of activeSuppressions) {
            supp.Status = 'Revoked';
            supp.RevokedAt = now;
            supp.RevokedByUserID = contextUser.ID;
            await supp.Save();
        }
        return {
            ReplyText: 'You have been resubscribed to SMS messages. Reply STOP to opt out.',
        };
    }
}
