/**
 * @fileoverview Governed action `Reply To Inbound Message` (§6.3).
 *
 * Allows an agent to reply to an inbound `MJ: Communication Logs` (`Direction = 'Receiving'`)
 * message through the same `CommunicationProvider` and authorized `MJ: AI Bridge Agent Identities`
 * address/number, strictly enforcing:
 * 1. Caller authentication (`AuthorizesCaller = true`) and caller read access to the inbound log.
 * 2. Active `MJ: AI Bridge Agent Identities` ownership/authorization (no arbitrary From spoofing).
 * 3. Normalized `MJ: AI Agent User Policy Communication Channels` policy (`Disabled`, `Receive Only`,
 *    `Draft Only`, `Reply With Approval`, `Reply Autonomous`) via `LoadAndResolveEffectiveChannelPolicy`.
 * 4. Cryptographically bound DB approval verification for `Reply With Approval` (`communicationLogID`
 *    + `recipientNormalized` + `bodySha256` on an `Approved` `MJ: AI Agent Requests` row).
 * 5. SMS CTIA `STOP` suppression enforcement (`IsEndpointSuppressedForChannel`) before ANY send.
 *
 * @module @memberjunction/core-actions
 */

import crypto from 'node:crypto';
import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { IMetadataProvider, Metadata, RunView, UserInfo } from '@memberjunction/core';
import {
    MJAIAgentRequestEntity,
    MJAIBridgeAgentIdentityEntity,
    MJCommunicationLogEntity,
} from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    LoadAndResolveEffectiveChannelPolicy,
} from '@memberjunction/ai-core-plus';
import { AgentWakeTriggerService } from '@memberjunction/ai-agents';
import {
    CommunicationEngine,
    InboundCommsChannel,
    IsEndpointSuppressedForChannel,
    NormalizeInboundAddress,
} from '@memberjunction/communication-engine';
import { Message } from '@memberjunction/communication-types';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

interface StoredInboundLogContent {
    Channel?: InboundCommsChannel;
    ProviderKey?: string;
    CredentialID?: string | null;
    From?: string;
    To?: string;
    Subject?: string | null;
    Body?: string;
    ThreadKey?: string | null;
}

interface BridgeIdentityConfig {
    allowedUserID?: string;
}

interface ReplyApprovalBinding {
    action: 'Reply To Inbound Message';
    communicationLogID: string;
    channel: InboundCommsChannel;
    recipientNormalized: string;
    bodySha256: string;
}

function sha256Hex(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function getStringParam(params: RunActionParams, name: string): string | null {
    const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
    if (found?.Value == null) {
        return null;
    }
    const trimmed = String(found.Value).trim();
    return trimmed.length > 0 ? trimmed : null;
}

function upsertOutputParam(params: RunActionParams, name: string, value: string | null): void {
    const existing = params.Params.find(
        (p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase() && (p.Type === 'Output' || p.Type === 'Both')
    );
    if (existing) {
        existing.Value = value;
        return;
    }
    const outputParam: ActionParam = {
        Name: name,
        Type: 'Output',
        Value: value,
    };
    params.Params.push(outputParam);
}

function inferChannelFromBaseType(baseTypeId: string): InboundCommsChannel {
    if (UUIDsEqual(baseTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS)) {
        return 'SMS';
    }
    if (UUIDsEqual(baseTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE)) {
        return 'Phone';
    }
    if (UUIDsEqual(baseTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.MESSAGING)) {
        return 'Messaging';
    }
    if (UUIDsEqual(baseTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.CALENDAR)) {
        return 'Calendar';
    }
    return 'Email';
}

function baseTypeForChannel(channel: InboundCommsChannel): string {
    switch (channel) {
        case 'SMS':
            return COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS;
        case 'Phone':
            return COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE;
        case 'Messaging':
            return COMMUNICATION_BASE_MESSAGE_TYPE_IDS.MESSAGING;
        case 'Calendar':
            return COMMUNICATION_BASE_MESSAGE_TYPE_IDS.CALENDAR;
        case 'Email':
        default:
            return COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL;
    }
}

@RegisterClass(BaseAction, 'Reply To Inbound Message')
export class ReplyToInboundMessageAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const contextUser = params.ContextUser;
        if (!contextUser?.ID) {
            return {
                Success: false,
                ResultCode: 'MISSING_CONTEXT_USER',
                Message: 'Reply To Inbound Message requires an authenticated ContextUser.',
            };
        }

        const communicationLogId = getStringParam(params, 'CommunicationLogID');
        const body = getStringParam(params, 'Body');
        const subjectOverride = getStringParam(params, 'Subject');
        const approvedRequestId = getStringParam(params, 'ApprovedRequestID');

        if (!communicationLogId) {
            return {
                Success: false,
                ResultCode: 'MISSING_REQUIRED_PARAM',
                Message: 'CommunicationLogID is required.',
            };
        }
        if (!body) {
            return {
                Success: false,
                ResultCode: 'MISSING_REQUIRED_PARAM',
                Message: 'Body is required.',
            };
        }

        const md: IMetadataProvider = params.Provider ?? Metadata.Provider;

        // 1. Load inbound CommunicationLog in ContextUser scope
        const inboundLog = await md.GetEntityObject<MJCommunicationLogEntity>(
            'MJ: Communication Logs',
            contextUser
        );
        const loaded = await inboundLog.Load(communicationLogId);
        if (!loaded) {
            return {
                Success: false,
                ResultCode: 'INBOUND_LOG_NOT_FOUND',
                Message: `Communication log '${communicationLogId}' was not found or is not accessible.`,
            };
        }
        if (inboundLog.Direction !== 'Receiving') {
            return {
                Success: false,
                ResultCode: 'NOT_INBOUND_LOG',
                Message: `Communication log '${communicationLogId}' has Direction='${inboundLog.Direction}'; replies are only permitted for 'Receiving' logs.`,
            };
        }

        const content = inboundLog.MessageContent
            ? SafeJSONParse<StoredInboundLogContent>(inboundLog.MessageContent)
            : null;
        const replyToRaw = content?.From?.trim() ?? '';
        const agentAddressRaw = content?.To?.trim() ?? '';
        if (!replyToRaw || !agentAddressRaw) {
            return {
                Success: false,
                ResultCode: 'INVALID_INBOUND_METADATA',
                Message: 'Inbound communication log is missing From/To addressing metadata required to reply.',
            };
        }

        // 2. Ensure CommunicationEngine is loaded and resolve provider + message type
        if (!CommunicationEngine.Instance.Loaded) {
            await CommunicationEngine.Instance.Config(false, contextUser);
        }
        const providerEntity = CommunicationEngine.Instance.Providers.find((p) =>
            UUIDsEqual(p.ID, inboundLog.CommunicationProviderID)
        );
        const providerMessageType = providerEntity?.MessageTypes?.find((mt) =>
            UUIDsEqual(mt.ID, inboundLog.CommunicationProviderMessageTypeID)
        );
        const baseMessageTypeId =
            providerMessageType?.CommunicationBaseMessageTypeID ??
            (content?.Channel ? baseTypeForChannel(content.Channel) : COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL);
        const channel: InboundCommsChannel =
            content?.Channel ?? inferChannelFromBaseType(baseMessageTypeId);

        const normalizedAgentAddress = NormalizeInboundAddress(channel, agentAddressRaw);
        const normalizedRecipient = NormalizeInboundAddress(channel, replyToRaw);
        if (!normalizedAgentAddress || !normalizedRecipient) {
            return {
                Success: false,
                ResultCode: 'INVALID_INBOUND_METADATA',
                Message: 'Could not normalize sender/recipient addresses from inbound communication log.',
            };
        }

        // 3. Verify agent bridge identity ownership / authorization (prevents From spoofing)
        const identity = await this.resolveAuthorizedBridgeIdentity(
            md,
            channel,
            normalizedAgentAddress,
            contextUser
        );
        if (!identity) {
            return {
                Success: false,
                ResultCode: 'IDENTITY_NOT_AUTHORIZED',
                Message: `No active ${channel} bridge identity matching "${agentAddressRaw}" is authorized for user ${contextUser.Email}.`,
            };
        }

        // 4. Resolve user's primary agent instance & active policy
        const resolvedAgent = await this.resolveTargetAgentForUser(identity.AgentID, contextUser, md);
        const policyLookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
            resolvedAgent.ID,
            contextUser.ID,
            contextUser,
            { provider: md }
        );
        if (policyLookup.status !== 'found' || !policyLookup.policy || policyLookup.policy.Status !== 'Active') {
            return {
                Success: false,
                ResultCode: 'POLICY_DENIED',
                Message: `No Active MJ: AI Agent User Policy exists for agent '${resolvedAgent.ID}' and user '${contextUser.Email}'.`,
            };
        }

        // 5. Enforce normalized channel policy
        const channelPolicy = await LoadAndResolveEffectiveChannelPolicy(
            policyLookup.policy,
            baseMessageTypeId,
            inboundLog.CommunicationProviderID,
            contextUser,
            { provider: md }
        );

        if (channelPolicy.Mode === 'Disabled' || channelPolicy.Mode === 'Receive Only') {
            return {
                Success: false,
                ResultCode: 'CHANNEL_MODE_DENIED',
                Message: `${channel} replies are not permitted under channel policy Mode='${channelPolicy.Mode}'.`,
            };
        }

        const effectiveSubject =
            subjectOverride ??
            (channel === 'Email'
                ? content?.Subject
                    ? content.Subject.toLowerCase().startsWith('re:')
                        ? content.Subject
                        : `Re: ${content.Subject}`
                    : 'Re: Your message'
                : undefined);

        if (channelPolicy.Mode === 'Draft Only') {
            const draftPayload = {
                mode: channelPolicy.Mode,
                sent: false,
                communicationLogID: inboundLog.ID,
                channel,
                from: identity.IdentityValue,
                to: replyToRaw,
                subject: effectiveSubject ?? null,
                body,
            };
            upsertOutputParam(params, 'ResultJSON', JSON.stringify(draftPayload));
            return {
                Success: true,
                ResultCode: 'DRAFT_ONLY',
                Message: `Channel policy Mode='Draft Only'; prepared draft reply without sending.`,
            };
        }

        // 6. Enforce SMS STOP suppression BEFORE requesting approval or sending
        if (channel === 'SMS' || channel === 'Phone') {
            const suppressed = await IsEndpointSuppressedForChannel(
                md,
                baseMessageTypeId,
                channel,
                replyToRaw,
                contextUser
            );
            if (suppressed) {
                return {
                    Success: false,
                    ResultCode: 'RECIPIENT_SUPPRESSED',
                    Message: `Recipient '${replyToRaw}' has opted out (active MJ: Communication Suppressions record); outbound ${channel} reply refused.`,
                };
            }
        }

        // 7. Enforce cryptographically bound approval for Reply With Approval
        if (channelPolicy.Mode === 'Reply With Approval') {
            const expectedBinding: ReplyApprovalBinding = {
                action: 'Reply To Inbound Message',
                communicationLogID: inboundLog.ID,
                channel,
                recipientNormalized: normalizedRecipient,
                bodySha256: sha256Hex(body),
            };
            const approved = await this.verifyBoundApprovalRequest(
                approvedRequestId,
                contextUser.ID,
                resolvedAgent.ID,
                expectedBinding,
                contextUser,
                md
            );
            if (!approved) {
                const pendingRequest = await this.createPendingApprovalRequest(
                    md,
                    resolvedAgent.ID,
                    contextUser,
                    expectedBinding,
                    replyToRaw,
                    effectiveSubject ?? null,
                    body
                );
                upsertOutputParam(params, 'ApprovalRequestID', pendingRequest?.ID ?? null);
                upsertOutputParam(
                    params,
                    'ResultJSON',
                    JSON.stringify({
                        mode: channelPolicy.Mode,
                        sent: false,
                        approvalRequired: true,
                        approvalRequestID: pendingRequest?.ID ?? null,
                        communicationLogID: inboundLog.ID,
                        channel,
                        to: replyToRaw,
                    })
                );
                return {
                    Success: true,
                    ResultCode: 'APPROVAL_REQUIRED',
                    Message:
                        'Channel policy Mode="Reply With Approval" requires owner approval before sending. Pending MJ: AI Agent Request created.',
                };
            }
        }

        // 8. Send through CommunicationEngine using the inbound log's provider + message type
        if (!providerEntity) {
            return {
                Success: false,
                ResultCode: 'PROVIDER_NOT_FOUND',
                Message: `Communication provider '${inboundLog.CommunicationProviderID}' is not loaded in CommunicationEngine.`,
            };
        }
        const sendMessageType =
            providerMessageType ??
            providerEntity.MessageTypes?.find((mt) =>
                UUIDsEqual(mt.CommunicationBaseMessageTypeID, baseMessageTypeId)
            );
        if (!sendMessageType) {
            return {
                Success: false,
                ResultCode: 'MESSAGE_TYPE_NOT_FOUND',
                Message: `No message type found on provider '${providerEntity.Name}' matching base message type '${baseMessageTypeId}'.`,
            };
        }

        const outboundMsg = new Message();
        outboundMsg.MessageType = sendMessageType;
        outboundMsg.From = identity.IdentityValue;
        outboundMsg.To = replyToRaw;
        outboundMsg.Subject = effectiveSubject ?? '';
        outboundMsg.Body = body;

        const sendResult = await CommunicationEngine.Instance.SendSingleMessage(
            providerEntity.Name,
            sendMessageType.Name,
            outboundMsg,
            undefined,
            false,
            undefined,
            contextUser
        );

        upsertOutputParam(
            params,
            'ResultJSON',
            JSON.stringify({
                mode: channelPolicy.Mode,
                sent: sendResult.Success,
                communicationLogID: inboundLog.ID,
                channel,
                provider: providerEntity.Name,
                from: identity.IdentityValue,
                to: replyToRaw,
                error: sendResult.Error ?? null,
            })
        );

        return {
            Success: sendResult.Success,
            ResultCode: sendResult.Success ? 'SUCCESS' : 'SEND_FAILED',
            Message: sendResult.Success
                ? `Reply sent via ${providerEntity.Name} (${channel}) to ${replyToRaw}.`
                : sendResult.Error || 'Failed to send reply.',
        };
    }

    private async resolveAuthorizedBridgeIdentity(
        md: IMetadataProvider,
        channel: InboundCommsChannel,
        normalizedAgentAddress: string,
        contextUser: UserInfo
    ): Promise<MJAIBridgeAgentIdentityEntity | null> {
        const identityType = channel === 'SMS' || channel === 'Phone' ? 'PhoneNumber' : 'Email';
        const rv = RunView.FromMetadataProvider(md);
        const res = await rv.RunView<MJAIBridgeAgentIdentityEntity>(
            {
                EntityName: 'MJ: AI Bridge Agent Identities',
                ExtraFilter: `IdentityType='${EscapeSQLString(identityType)}' AND IsActive=1`,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!res.Success || !Array.isArray(res.Results)) {
            return null;
        }
        for (const id of res.Results) {
            if (NormalizeInboundAddress(channel, id.IdentityValue) !== normalizedAgentAddress) {
                continue;
            }
            if (id.UserID && !UUIDsEqual(id.UserID, contextUser.ID)) {
                continue;
            }
            if (id.Configuration) {
                const cfg = SafeJSONParse<BridgeIdentityConfig>(id.Configuration);
                if (cfg?.allowedUserID && !UUIDsEqual(cfg.allowedUserID, contextUser.ID)) {
                    continue;
                }
            }
            return id;
        }
        return null;
    }

    private async resolveTargetAgentForUser(
        baseAgentId: string,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<{ ID: string; Name: string | null }> {
        try {
            if (typeof AgentWakeTriggerService?.Instance?.ResolvePrimaryUserAgentInstance === 'function') {
                const resolved = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                    baseAgentId,
                    contextUser.ID,
                    contextUser,
                    md
                );
                if (resolved?.ID) {
                    return { ID: resolved.ID, Name: resolved.Name ?? null };
                }
            }
        } catch {
            // Fall back to baseAgentId
        }
        return { ID: baseAgentId, Name: null };
    }

    private async verifyBoundApprovalRequest(
        approvedRequestId: string | null,
        ownerUserId: string,
        targetAgentId: string,
        expected: ReplyApprovalBinding,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<boolean> {
        const trimmed = (approvedRequestId ?? '').trim();
        if (!trimmed) {
            return false;
        }
        const rv = RunView.FromMetadataProvider(md);
        const res = await rv.RunView<MJAIAgentRequestEntity>(
            {
                EntityName: 'MJ: AI Agent Requests',
                ExtraFilter: `ID='${EscapeSQLString(trimmed)}' AND RequestForUserID='${EscapeSQLString(
                    ownerUserId
                )}' AND AgentID='${EscapeSQLString(targetAgentId)}' AND Status='Approved'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return false;
        }
        const row = res.Results[0];
        if (
            row.Status !== 'Approved' ||
            !UUIDsEqual(row.RequestForUserID, ownerUserId) ||
            !UUIDsEqual(row.AgentID, targetAgentId)
        ) {
            return false;
        }
        const parsed = row.Comments ? SafeJSONParse<Partial<ReplyApprovalBinding>>(row.Comments) : null;
        if (!parsed) {
            return false;
        }
        return (
            parsed.action === expected.action &&
            typeof parsed.communicationLogID === 'string' &&
            UUIDsEqual(parsed.communicationLogID, expected.communicationLogID) &&
            parsed.channel === expected.channel &&
            parsed.recipientNormalized === expected.recipientNormalized &&
            parsed.bodySha256 === expected.bodySha256
        );
    }

    private async createPendingApprovalRequest(
        md: IMetadataProvider,
        agentId: string,
        contextUser: UserInfo,
        binding: ReplyApprovalBinding,
        recipientRaw: string,
        subject: string | null,
        body: string
    ): Promise<MJAIAgentRequestEntity | null> {
        const req = await md.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', contextUser);
        req.NewRecord();
        req.AgentID = agentId;
        req.RequestForUserID = contextUser.ID;
        req.Status = 'Requested';
        req.Request = `Approve ${binding.channel} reply to ${recipientRaw}${subject ? ` ("${subject}")` : ''}:\n\n${body}`;
        req.Comments = JSON.stringify(binding);
        const saved = await req.Save();
        return saved ? req : null;
    }
}
