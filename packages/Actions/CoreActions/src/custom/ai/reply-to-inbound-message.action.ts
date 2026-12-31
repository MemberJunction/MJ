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
    ResolveUntrustedSendersPolicy,
} from '@memberjunction/ai-core-plus';
import { AgentWakeTriggerService } from '@memberjunction/ai-agents';
import {
    CommunicationEngine,
    HashNormalizedAddress,
    InboundCommsChannel,
    IsEndpointSuppressedForChannel,
    NormalizeInboundAddress,
    SmsChallengeConfirmService,
    VerifyApprovedSmsChallengeBinding,
    VerifyInboundLogIngressAttestation,
} from '@memberjunction/communication-engine';
import { Message } from '@memberjunction/communication-types';
import { EscapeSQLString, IsValidUUID, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    ClaimApprovalRequestConsumption,
    ExtractTrailingBindingTag,
    RunInBoundApprovalCreateScope,
    TimingSafeHexEquals,
    WithApprovalRequestLock,
} from './chief-of-staff-approval-helper';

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
    subjectSha256: string;
    bodySha256: string;
}

interface ApprovalConsumptionRecord {
    consumedByReplyAction?: boolean;
    consumedAtISO?: string;
    communicationLogID?: string;
}

function computeReplyBindingDigest(binding: ReplyApprovalBinding): string {
    return sha256Hex(
        JSON.stringify({
            action: binding.action,
            communicationLogID: binding.communicationLogID.toLowerCase(),
            channel: binding.channel,
            recipientNormalized: binding.recipientNormalized,
            subjectSha256: binding.subjectSha256,
            bodySha256: binding.bodySha256,
        })
    );
}

function sha256Hex(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function isUntrustedExternalSenderContext(context: unknown): boolean {
    if (!context || typeof context !== 'object') {
        return false;
    }
    const rec = context as Record<string, unknown>;
    return rec['UntrustedExternalSender'] === true || rec['SenderTrustLevel'] === 'untrusted_external';
}

/**
 * Verifies that an untrusted `DraftForApproval` draft request targets one of the server-stamped
 * inbound `CommunicationLogID`(s) that triggered this run (never an arbitrary other log).
 */
function isCommunicationLogPinnedToUntrustedTurn(context: unknown, targetLogId: string): boolean {
    if (!context || typeof context !== 'object') {
        return false;
    }
    const rec = context as Record<string, unknown>;
    const allowed: string[] = [];
    if (typeof rec['TriggeringCommunicationLogID'] === 'string' && rec['TriggeringCommunicationLogID'].trim()) {
        allowed.push(rec['TriggeringCommunicationLogID'].trim());
    }
    if (Array.isArray(rec['AllowedInboundCommunicationLogIDs'])) {
        for (const entry of rec['AllowedInboundCommunicationLogIDs']) {
            if (typeof entry === 'string' && entry.trim()) {
                allowed.push(entry.trim());
            }
        }
    }
    if (allowed.length === 0) {
        return false;
    }
    return allowed.some((id) => UUIDsEqual(id, targetLogId));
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
        const isUntrustedContext = isUntrustedExternalSenderContext(params.Context);

        // Code-enforced gate: if an untrusted turn supplies a malformed ApprovedRequestID, refuse
        // immediately before touching channel state. When ApprovedRequestID is omitted on an
        // untrusted turn, step 7 below permits ONLY creating a bound pending approval request when
        // the channel's authoritative R7 `untrustedSenders` setting is `'DraftForApproval'` (never sending).
        if (isUntrustedContext && approvedRequestId && !IsValidUUID(approvedRequestId)) {
            return {
                Success: false,
                ResultCode: 'UNTRUSTED_SENDER_REPLY_BLOCKED',
                Message:
                    'Reply To Inbound Message refused: invalid ApprovedRequestID supplied during an unverified external sender turn.',
            };
        }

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

        // 2b. Verify the target Receiving log row carries valid server-stamped ingress attestation.
        const ingressVerification = VerifyInboundLogIngressAttestation(
            inboundLog,
            normalizedRecipient,
            normalizedAgentAddress
        );
        if (!ingressVerification.Valid) {
            return {
                Success: false,
                ResultCode: 'UNVERIFIED_INBOUND_LOG',
                Message: `Communication log '${communicationLogId}' failed inbound ingress verification: ${ingressVerification.Reason}`,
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

        // 4b. Single outbound governance path for Agent Email: if this agent owns an active
        //     Unified Inbox account (MJ: Inbox Accounts.AgentID = resolvedAgent.ID), refuse Email
        //     replies via Reply To Inbound Message so all email sends flow exclusively through
        //     Unified Inbox (Send Inbox Message / InboxOutboxDispatcher / Pending Approval).
        if (channel === 'Email') {
            const inboxAcctRv = RunView.FromMetadataProvider(md);
            const inboxAcctRes = await inboxAcctRv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Inbox Accounts',
                    ExtraFilter: `(AgentID='${EscapeSQLString(resolvedAgent.ID)}' OR AgentID='${EscapeSQLString(identity.AgentID)}') AND IsActive=1`,
                    Fields: ['ID'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                contextUser
            );
            if (!inboxAcctRes.Success) {
                return {
                    Success: false,
                    ResultCode: 'INBOX_ACCOUNT_CHECK_FAILED',
                    Message: 'Unable to verify whether this agent uses a Unified Inbox email account; refusing Email reply fail-closed.',
                };
            }
            if (Array.isArray(inboxAcctRes.Results) && inboxAcctRes.Results.length > 0) {
                return {
                    Success: false,
                    ResultCode: 'USE_UNIFIED_INBOX_SEND',
                    Message:
                        'This agent owns a dedicated Unified Inbox email account. Email replies MUST be sent or drafted via Unified Inbox (Send Inbox Message / Draft Inbox Reply) rather than Reply To Inbound Message.',
                };
            }
        }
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
            const suppression = await IsEndpointSuppressedForChannel(
                md,
                baseMessageTypeId,
                channel,
                replyToRaw,
                contextUser
            );
            if (suppression.Suppressed) {
                return {
                    Success: false,
                    ResultCode: 'RECIPIENT_SUPPRESSED',
                    Message: `Recipient '${replyToRaw}' has opted out (${suppression.Reason ?? 'active MJ: Communication Suppressions record'}); outbound ${channel} reply refused.`,
                };
            }
        }

        // 7. Enforce single-use, cryptographically bound approval for Reply With Approval
        //    and code-enforced untrusted-sender gating for Reply Autonomous:
        //    unverified external senders NEVER receive autonomous outbound replies without explicit owner approval.
        const expectedBinding: ReplyApprovalBinding = {
            action: 'Reply To Inbound Message',
            communicationLogID: inboundLog.ID,
            channel,
            recipientNormalized: normalizedRecipient,
            subjectSha256: sha256Hex(effectiveSubject ?? ''),
            bodySha256: sha256Hex(body),
        };

        const untrustedSendersPolicy = ResolveUntrustedSendersPolicy(channelPolicy.Settings);
        let consumedBoundApproval = false;

        if (channelPolicy.Mode === 'Reply Autonomous') {
            const senderVerifiedAsOwner = !isUntrustedContext && (await this.verifyInboundSenderIsTrustedOwner(
                md,
                channel,
                baseMessageTypeId,
                normalizedRecipient,
                ingressVerification.Attestation?.SenderAuthVerified === true,
                contextUser
            ));
            if (!senderVerifiedAsOwner) {
                if (!approvedRequestId) {
                    if (
                        isUntrustedContext &&
                        untrustedSendersPolicy === 'DraftForApproval' &&
                        isCommunicationLogPinnedToUntrustedTurn(params.Context, inboundLog.ID)
                    ) {
                        return this.createUntrustedDraftApprovalResponse(
                            params,
                            md,
                            resolvedAgent.ID,
                            contextUser,
                            expectedBinding,
                            inboundLog.ID,
                            channel,
                            channelPolicy.Mode,
                            replyToRaw,
                            effectiveSubject ?? null,
                            body
                        );
                    }
                    return {
                        Success: false,
                        ResultCode: 'UNTRUSTED_SENDER_REPLY_BLOCKED',
                        Message: `Outbound ${channel} reply to unverified external sender '${replyToRaw}' is refused under Reply Autonomous without explicit owner approval.`,
                    };
                }
                const approvalCheck = await this.verifyAndConsumeBoundApprovalRequest(
                    approvedRequestId,
                    contextUser.ID,
                    resolvedAgent.ID,
                    expectedBinding,
                    contextUser,
                    md
                );
                if (approvalCheck === 'already_consumed') {
                    return {
                        Success: false,
                        ResultCode: 'APPROVAL_ALREADY_CONSUMED',
                        Message: `Approved request '${approvedRequestId}' has already been consumed by a prior reply send.`,
                    };
                }
                if (approvalCheck === 'consume_save_failed') {
                    return {
                        Success: false,
                        ResultCode: 'APPROVAL_CONSUME_FAILED',
                        Message: `Failed to mark approved request '${approvedRequestId}' as consumed; reply was not sent.`,
                    };
                }
                if (approvalCheck !== 'approved_and_consumed') {
                    return {
                        Success: false,
                        ResultCode: 'UNTRUSTED_SENDER_REPLY_BLOCKED',
                        Message: `Outbound ${channel} reply to unverified external sender '${replyToRaw}' requires a valid owner-approved request bound to this exact message.`,
                    };
                }
                consumedBoundApproval = true;
            }
        }

        if (channelPolicy.Mode === 'Reply With Approval') {
            const approvalVerification = await this.verifyAndConsumeBoundApprovalRequest(
                approvedRequestId,
                contextUser.ID,
                resolvedAgent.ID,
                expectedBinding,
                contextUser,
                md
            );
            if (approvalVerification === 'already_consumed') {
                return {
                    Success: false,
                    ResultCode: 'APPROVAL_ALREADY_CONSUMED',
                    Message: `Approved request '${approvedRequestId}' has already been consumed by a prior reply send.`,
                };
            }
            if (approvalVerification === 'consume_save_failed') {
                return {
                    Success: false,
                    ResultCode: 'APPROVAL_CONSUME_FAILED',
                    Message: `Failed to mark approved request '${approvedRequestId}' as consumed; reply was not sent.`,
                };
            }
            if (approvalVerification !== 'approved_and_consumed') {
                if (isUntrustedContext) {
                    if (
                        !approvedRequestId &&
                        untrustedSendersPolicy === 'DraftForApproval' &&
                        isCommunicationLogPinnedToUntrustedTurn(params.Context, inboundLog.ID)
                    ) {
                        return this.createUntrustedDraftApprovalResponse(
                            params,
                            md,
                            resolvedAgent.ID,
                            contextUser,
                            expectedBinding,
                            inboundLog.ID,
                            channel,
                            channelPolicy.Mode,
                            replyToRaw,
                            effectiveSubject ?? null,
                            body
                        );
                    }
                    return {
                        Success: false,
                        ResultCode: 'UNTRUSTED_SENDER_REPLY_BLOCKED',
                        Message: `Outbound ${channel} reply during an unverified external sender turn requires a valid owner-approved request bound to this exact message.`,
                    };
                }
                if (channel === 'SMS') {
                    const challengeRes = await SmsChallengeConfirmService.Instance.CreateChallenge(
                        {
                            AgentID: resolvedAgent.ID,
                            UserID: contextUser.ID,
                            PhoneNumber: replyToRaw,
                            PromptText: `Confirm SMS reply to ${replyToRaw}: "${body.slice(0, 120)}"`,
                            BoundActionName: 'Reply To Inbound Message',
                            BoundActionParams: {
                                communicationLogID: expectedBinding.communicationLogID,
                                recipientNormalized: expectedBinding.recipientNormalized,
                                bodySha256: expectedBinding.bodySha256,
                            },
                            RequestSuffix: `[reply-binding:${computeReplyBindingDigest(expectedBinding)}]`,
                            Comments: JSON.stringify(expectedBinding),
                        },
                        md,
                        contextUser
                    );
                    if (!challengeRes.Success || !challengeRes.RequestID) {
                        return {
                            Success: false,
                            ResultCode: 'APPROVAL_REQUEST_CREATE_FAILED',
                            Message: challengeRes.ErrorMessage ?? 'Failed to create SMS challenge approval request.',
                        };
                    }
                    upsertOutputParam(params, 'ApprovalRequestID', challengeRes.RequestID);
                    upsertOutputParam(
                        params,
                        'ResultJSON',
                        JSON.stringify({
                            mode: channelPolicy.Mode,
                            sent: false,
                            approvalRequired: true,
                            approvalRequestID: challengeRes.RequestID,
                            confirmationPrompt: challengeRes.ConfirmationPrompt,
                            communicationLogID: inboundLog.ID,
                            channel,
                            to: replyToRaw,
                        })
                    );
                    return {
                        Success: true,
                        ResultCode: 'APPROVAL_REQUIRED',
                        Message: `SMS confirmation required before sending. ${challengeRes.ConfirmationPrompt ?? ''}`,
                    };
                }
                const pendingRequest = await this.createPendingApprovalRequest(
                    md,
                    resolvedAgent.ID,
                    contextUser,
                    expectedBinding,
                    replyToRaw,
                    effectiveSubject ?? null,
                    body
                );
                if (!pendingRequest) {
                    return {
                        Success: false,
                        ResultCode: 'APPROVAL_REQUEST_CREATE_FAILED',
                        Message: 'Failed to create pending MJ: AI Agent Request for reply approval.',
                    };
                }
                upsertOutputParam(params, 'ApprovalRequestID', pendingRequest.ID);
                upsertOutputParam(
                    params,
                    'ResultJSON',
                    JSON.stringify({
                        mode: channelPolicy.Mode,
                        sent: false,
                        approvalRequired: true,
                        approvalRequestID: pendingRequest.ID,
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
            consumedBoundApproval = true;
        }

        // 8. Final fail-closed safety net + send through CommunicationEngine
        if (isUntrustedContext && !consumedBoundApproval) {
            return {
                Success: false,
                ResultCode: 'UNTRUSTED_SENDER_REPLY_BLOCKED',
                Message:
                    'Outbound reply refused by final safety net: unverified external sender turns require a verified, single-use consumed owner approval before sending.',
            };
        }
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

    private async verifyInboundSenderIsTrustedOwner(
        md: IMetadataProvider,
        channel: InboundCommsChannel,
        baseMessageTypeId: string,
        normalizedSenderAddress: string,
        senderAuthVerified: boolean,
        contextUser: UserInfo
    ): Promise<boolean> {
        if (channel === 'Email') {
            if (!senderAuthVerified) {
                return false;
            }
            const userEmail = (contextUser.Email ?? '').trim().toLowerCase();
            if (userEmail && userEmail === normalizedSenderAddress.toLowerCase()) {
                return true;
            }
        }

        const valueHash = HashNormalizedAddress(normalizedSenderAddress);
        const rv = RunView.FromMetadataProvider(md);
        const epRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Communication Endpoints',
                ExtraFilter:
                    `BaseMessageTypeID='${EscapeSQLString(baseMessageTypeId)}'` +
                    ` AND ValueHash='${EscapeSQLString(valueHash)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!epRes.Success || !Array.isArray(epRes.Results) || epRes.Results.length === 0) {
            return false;
        }

        const endpointId = epRes.Results[0].ID;
        const usersEntity =
            (typeof md.EntityByName === 'function' ? md.EntityByName('MJ: Users') : undefined) ??
            md.Entities?.find((e) => e.Name.toLowerCase() === 'mj: users') ??
            null;
        const entityFilter = usersEntity?.ID
            ? ` AND EntityID='${EscapeSQLString(usersEntity.ID)}'`
            : '';

        // Fetch up to 2 verified principals so ambiguous multi-user claims fail closed.
        const AMBIGUOUS_PRINCIPAL_LIMIT = 2;
        const princRes = await rv.RunView<{
            ID: string;
            RecordID: string;
            IsVerified: boolean;
        }>(
            {
                EntityName: 'MJ: Communication Endpoint Principals',
                ExtraFilter:
                    `CommunicationEndpointID='${EscapeSQLString(endpointId)}'` +
                    `${entityFilter} AND IsVerified=1`,
                Fields: ['ID', 'RecordID', 'IsVerified'],
                MaxRows: AMBIGUOUS_PRINCIPAL_LIMIT,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!princRes.Success || !Array.isArray(princRes.Results) || princRes.Results.length === 0) {
            return false;
        }

        const distinctUserIds = new Set(
            princRes.Results.filter((r) => r.IsVerified === true).map((r) => {
                const raw = r.RecordID?.trim() ?? '';
                return (raw.startsWith('ID|') ? raw.slice(3) : raw).toLowerCase();
            })
        );
        if (distinctUserIds.size !== 1) {
            return false;
        }
        const onlyUserId = Array.from(distinctUserIds)[0];
        return UUIDsEqual(onlyUserId, contextUser.ID);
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

    private async createUntrustedDraftApprovalResponse(
        params: RunActionParams,
        md: IMetadataProvider,
        agentId: string,
        contextUser: UserInfo,
        binding: ReplyApprovalBinding,
        communicationLogId: string,
        channel: InboundCommsChannel,
        mode: string,
        recipient: string,
        subject: string | null,
        body: string
    ): Promise<ActionResultSimple> {
        const pendingRequest = await this.createPendingApprovalRequest(
            md,
            agentId,
            contextUser,
            binding,
            recipient,
            subject,
            body
        );
        if (!pendingRequest) {
            return {
                Success: false,
                ResultCode: 'APPROVAL_REQUEST_CREATE_FAILED',
                Message: 'Failed to create pending MJ: AI Agent Request for reply approval.',
            };
        }
        upsertOutputParam(params, 'ApprovalRequestID', pendingRequest.ID);
        upsertOutputParam(
            params,
            'ResultJSON',
            JSON.stringify({
                mode,
                untrustedSendersPolicy: 'DraftForApproval',
                sent: false,
                approvalRequired: true,
                approvalRequestID: pendingRequest.ID,
                communicationLogID: communicationLogId,
                channel,
                to: recipient,
            })
        );
        return {
            Success: true,
            ResultCode: 'APPROVAL_REQUIRED',
            Message:
                'Untrusted-sender channel policy "DraftForApproval" requires owner approval before sending. Pending bound MJ: AI Agent Request created.',
        };
    }

    private async verifyAndConsumeBoundApprovalRequest(
        approvedRequestId: string | null,
        ownerUserId: string,
        targetAgentId: string,
        expected: ReplyApprovalBinding,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<'not_approved' | 'already_consumed' | 'consume_save_failed' | 'approved_and_consumed'> {
        const trimmed = (approvedRequestId ?? '').trim();
        if (!trimmed) {
            return 'not_approved';
        }
        return WithApprovalRequestLock(trimmed, async () => {
            const rv = RunView.FromMetadataProvider(md);
            const res = await rv.RunView<MJAIAgentRequestEntity>(
                {
                    EntityName: 'MJ: AI Agent Requests',
                    ExtraFilter: `ID='${EscapeSQLString(trimmed)}' AND RequestForUserID='${EscapeSQLString(
                        ownerUserId
                    )}' AND AgentID='${EscapeSQLString(targetAgentId)}' AND Status='Approved'`,
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    BypassCache: true,
                    ResultType: 'entity_object',
                },
                contextUser
            );
            if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
                return 'not_approved';
            }
            const row = res.Results[0];
            if (
                row.Status !== 'Approved' ||
                !UUIDsEqual(row.RequestForUserID, ownerUserId) ||
                !UUIDsEqual(row.AgentID, targetAgentId)
            ) {
                return 'not_approved';
            }

            // Single-use check: reject if this approval request was already consumed by a prior send.
            const priorResponseData = row.ResponseData
                ? SafeJSONParse<Record<string, unknown> & ApprovalConsumptionRecord>(row.ResponseData)
                : null;
            if (priorResponseData?.consumedByReplyAction === true) {
                return 'already_consumed';
            }
            if (priorResponseData?.['Kind'] === 'sms_challenge_v1') {
                const challengeValid = VerifyApprovedSmsChallengeBinding(
                    row.ResponseData,
                    'Reply To Inbound Message',
                    {
                        communicationLogID: expected.communicationLogID,
                        recipientNormalized: expected.recipientNormalized,
                        bodySha256: expected.bodySha256,
                    }
                );
                if (!challengeValid) {
                    return 'not_approved';
                }
            }

            // Verify BOTH the Request-embedded trailing binding digest (frozen at creation) AND Comments JSON.
            const expectedDigest = computeReplyBindingDigest(expected);
            const trailingTag = ExtractTrailingBindingTag(row.Request, 'reply-binding');
            if (!trailingTag || !TimingSafeHexEquals(expectedDigest, trailingTag)) {
                return 'not_approved';
            }
            const parsed = row.Comments ? SafeJSONParse<Partial<ReplyApprovalBinding>>(row.Comments) : null;
            if (
                !parsed ||
                parsed.action !== expected.action ||
                typeof parsed.communicationLogID !== 'string' ||
                !UUIDsEqual(parsed.communicationLogID, expected.communicationLogID) ||
                parsed.channel !== expected.channel ||
                parsed.recipientNormalized !== expected.recipientNormalized ||
                !TimingSafeHexEquals(expected.subjectSha256, parsed.subjectSha256 ?? '') ||
                !TimingSafeHexEquals(expected.bodySha256, parsed.bodySha256 ?? '')
            ) {
                return 'not_approved';
            }

            // Atomically mark approval consumed BEFORE sending so concurrent/retry calls cannot double-send.
            const updatedResponseData = JSON.stringify({
                ...(priorResponseData ?? {}),
                consumedByReplyAction: true,
                consumedAtISO: new Date().toISOString(),
                communicationLogID: expected.communicationLogID,
            });
            const claimStatus = await ClaimApprovalRequestConsumption({
                Row: row,
                OwnerUserId: ownerUserId,
                UpdatedResponseData: updatedResponseData,
                ContextUser: contextUser,
                Provider: md,
            });
            if (claimStatus === 'already_consumed') {
                return 'already_consumed';
            }
            return claimStatus === 'claimed' ? 'approved_and_consumed' : 'consume_save_failed';
        });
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
        const digest = computeReplyBindingDigest(binding);
        req.Request = `Approve ${binding.channel} reply to ${recipientRaw}${subject ? ` ("${subject}")` : ''}:\n\n${body}\n\n[reply-binding:${digest}]`;
        req.Comments = JSON.stringify(binding);
        const saved = await RunInBoundApprovalCreateScope(contextUser.ID, () => req.Save());
        return saved ? req : null;
    }
}
