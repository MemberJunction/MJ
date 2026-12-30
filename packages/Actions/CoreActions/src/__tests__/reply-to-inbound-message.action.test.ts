import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    type NormalizedCommunicationChannelMode,
} from '@memberjunction/ai-core-plus';
import { BuildInboundLogIngressAttestation } from '@memberjunction/communication-engine';

const {
    PROVIDER_ID,
    PROVIDER_MSG_TYPE_ID,
    EMAIL_PROVIDER_ID,
    EMAIL_PROVIDER_MSG_TYPE_ID,
    runViewMock,
    getEntityObjectMock,
    resolvePolicyMock,
    loadChannelPolicyMock,
    isSuppressedMock,
    sendSingleMessageMock,
    resolvePrimaryAgentMock,
} = vi.hoisted(() => ({
    PROVIDER_ID: '33333333-3333-4333-8333-333333333333',
    PROVIDER_MSG_TYPE_ID: '44444444-4444-4444-8444-444444444444',
    EMAIL_PROVIDER_ID: '33333333-3333-4333-8333-333333333334',
    EMAIL_PROVIDER_MSG_TYPE_ID: '44444444-4444-4444-8444-444444444445',
    runViewMock: vi.fn(),
    getEntityObjectMock: vi.fn(),
    resolvePolicyMock: vi.fn(),
    loadChannelPolicyMock: vi.fn(),
    isSuppressedMock: vi.fn(),
    sendSingleMessageMock: vi.fn(),
    resolvePrimaryAgentMock: vi.fn(),
}));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    return {
        ...actual,
        Metadata: {
            Provider: {
                GetEntityObject: getEntityObjectMock,
            } as unknown as IMetadataProvider,
        },
        RunView: class MockRunView {
            public static FromMetadataProvider() {
                return { RunView: runViewMock };
            }
            public RunView = runViewMock;
        },
    };
});

vi.mock('@memberjunction/ai-core-plus', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/ai-core-plus')>('@memberjunction/ai-core-plus');
    return {
        ...actual,
        AgentUserPolicyEngine: {
            Instance: {
                ResolvePolicyForAgentAndUser: resolvePolicyMock,
            },
        },
        LoadAndResolveEffectiveChannelPolicy: loadChannelPolicyMock,
    };
});

vi.mock('@memberjunction/ai-agents', () => ({
    AgentWakeTriggerService: {
        Instance: {
            ResolvePrimaryUserAgentInstance: resolvePrimaryAgentMock,
        },
    },
}));

vi.mock('@memberjunction/communication-engine', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/communication-engine')>(
        '@memberjunction/communication-engine'
    );
    return {
        ...actual,
        IsEndpointSuppressedForChannel: isSuppressedMock,
        CommunicationEngine: {
            Instance: {
                Loaded: true,
                Config: vi.fn(async () => {}),
                Providers: [
                    {
                        ID: PROVIDER_ID,
                        Name: 'Twilio',
                        MessageTypes: [
                            {
                                ID: PROVIDER_MSG_TYPE_ID,
                                Name: 'SMS',
                                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS,
                            },
                        ],
                    },
                    {
                        ID: EMAIL_PROVIDER_ID,
                        Name: 'SendGrid',
                        MessageTypes: [
                            {
                                ID: EMAIL_PROVIDER_MSG_TYPE_ID,
                                Name: 'Email',
                                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                            },
                        ],
                    },
                ],
                SendSingleMessage: sendSingleMessageMock,
            },
        },
    };
});

import { ReplyToInboundMessageAction } from '../custom/ai/reply-to-inbound-message.action';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '22222222-2222-4222-8222-222222222222';
const LOG_ID = '55555555-5555-4555-8555-555555555555';
const APPROVAL_ID = '66666666-6666-4666-8666-666666666666';

function makeUser(): UserInfo {
    return {
        ID: USER_ID,
        Name: 'Alice',
        Email: 'alice@company.com',
        IsActive: true,
    } as unknown as UserInfo;
}

function makeActionParams(extra: ActionParam[]): RunActionParams {
    return {
        Action: { ID: 'act-1', Name: 'Reply To Inbound Message' } as RunActionParams['Action'],
        ContextUser: makeUser(),
        Params: extra,
        Filters: [],
    };
}

function setupInboundLog(
    overrides?: Partial<{
        Direction: string;
        Channel: 'SMS' | 'Email';
        From: string;
        To: string;
        Subject: string | null;
        ProviderMessageID: string | null;
        SenderAuthVerified: boolean;
        IncludeIngressAttestation: boolean;
    }>
) {
    const channel = overrides?.Channel ?? 'SMS';
    const providerId = channel === 'Email' ? EMAIL_PROVIDER_ID : PROVIDER_ID;
    const providerMsgTypeId = channel === 'Email' ? EMAIL_PROVIDER_MSG_TYPE_ID : PROVIDER_MSG_TYPE_ID;
    const fromAddr = overrides?.From ?? (channel === 'Email' ? 'alice@company.com' : '+15559876543');
    const toAddr = overrides?.To ?? (channel === 'Email' ? 'alice-cos@company.com' : '+15551230000');
    const providerMessageId = overrides?.ProviderMessageID !== undefined ? overrides.ProviderMessageID : 'SM-INGRESS-001';
    const includeAttestation = overrides?.IncludeIngressAttestation ?? true;
    const senderAuthVerified = overrides?.SenderAuthVerified ?? false;

    const createdRequests: Array<Record<string, unknown>> = [];
    getEntityObjectMock.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Communication Logs') {
            return {
                ID: LOG_ID,
                Direction: overrides?.Direction ?? 'Receiving',
                CommunicationProviderID: providerId,
                CommunicationProviderMessageTypeID: providerMsgTypeId,
                ProviderMessageID: providerMessageId,
                ComplianceDecision:
                    includeAttestation && providerMessageId
                        ? JSON.stringify(
                              BuildInboundLogIngressAttestation({
                                  Channel: channel,
                                  ProviderKey: channel === 'Email' ? 'sendgrid' : 'twilio',
                                  CommunicationProviderID: providerId,
                                  ProviderMessageID: providerMessageId,
                                  FromNormalized: fromAddr,
                                  ToNormalized: toAddr,
                                  SenderAuthVerified: senderAuthVerified,
                                  RecordedAtISO: '2026-12-06T12:00:00.000Z',
                              })
                          )
                        : null,
                MessageContent: JSON.stringify({
                    Channel: channel,
                    ProviderKey: channel === 'Email' ? 'sendgrid' : 'twilio',
                    From: fromAddr,
                    To: toAddr,
                    Subject: overrides?.Subject ?? null,
                    Body: 'Can we move the 3pm?',
                }),
                Load: vi.fn(async () => true),
            };
        }
        if (entityName === 'MJ: AI Agent Requests') {
            const req: Record<string, unknown> = {
                ID: APPROVAL_ID,
                NewRecord: vi.fn(),
                Save: vi.fn(async () => {
                    createdRequests.push({ ...req });
                    return true;
                }),
            };
            return req;
        }
        throw new Error(`Unexpected entity ${entityName}`);
    });
    return createdRequests;
}

function setupAuthorizedIdentity(
    ownerUserId: string | null = USER_ID,
    opts?: {
        channel?: 'SMS' | 'Email';
        verifiedSenderUserId?: string | null;
    }
) {
    const channel = opts?.channel ?? 'SMS';
    runViewMock.mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: AI Bridge Agent Identities') {
            return {
                Success: true,
                Results: [
                    {
                        ID: 'id-1',
                        AgentID: AGENT_ID,
                        UserID: ownerUserId,
                        IdentityType: channel === 'Email' ? 'Email' : 'PhoneNumber',
                        IdentityValue: channel === 'Email' ? 'alice-cos@company.com' : '+15551230000',
                        IsActive: true,
                        Configuration: null,
                    },
                ],
            };
        }
        if (params.EntityName === 'MJ: Communication Endpoints' && opts?.verifiedSenderUserId) {
            return {
                Success: true,
                Results: [{ ID: 'ep-verified-1' }],
            };
        }
        if (params.EntityName === 'MJ: Communication Endpoint Principals' && opts?.verifiedSenderUserId) {
            return {
                Success: true,
                Results: [
                    {
                        ID: 'princ-verified-1',
                        RecordID: `ID|${opts.verifiedSenderUserId}`,
                        IsVerified: true,
                    },
                ],
            };
        }
        return { Success: true, Results: [] };
    });
}

function setChannelMode(mode: NormalizedCommunicationChannelMode) {
    resolvePolicyMock.mockResolvedValue({
        status: 'found',
        policy: {
            ID: 'pol-1',
            AgentID: AGENT_ID,
            UserID: USER_ID,
            Status: 'Active',
        } as unknown as MJAIAgentUserPolicyEntity,
    });
    loadChannelPolicyMock.mockResolvedValue({ Mode: mode, Settings: null });
}

describe('ReplyToInboundMessageAction (Wave 5 §6.3)', () => {
    const action = new ReplyToInboundMessageAction();

    beforeEach(() => {
        vi.clearAllMocks();
        resolvePrimaryAgentMock.mockResolvedValue({ ID: AGENT_ID, Name: 'Chief of Staff' });
        // Must match the real IsEndpointSuppressedForChannel return shape ({ Suppressed, Reason, EndpointID })
        isSuppressedMock.mockResolvedValue({ Suppressed: false, Reason: null, EndpointID: null });
        sendSingleMessageMock.mockResolvedValue({ Success: true });
    });

    it('refuses non-Receiving logs and unauthorized bridge identities', async () => {
        setupInboundLog({ Direction: 'Sending' });
        const nonInbound = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Hello' },
            ])
        );
        expect(nonInbound.Success).toBe(false);
        expect(nonInbound.ResultCode).toBe('NOT_INBOUND_LOG');

        setupInboundLog({ Direction: 'Receiving' });
        setupAuthorizedIdentity('99999999-9999-4999-8999-999999999999'); // Owned by another user
        const wrongOwner = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Hello' },
            ])
        );
        expect(wrongOwner.Success).toBe(false);
        expect(wrongOwner.ResultCode).toBe('IDENTITY_NOT_AUTHORIZED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });

    it('enforces Disabled, Receive Only, and Draft Only channel modes without sending', async () => {
        setupInboundLog();
        setupAuthorizedIdentity();

        for (const deniedMode of ['Disabled', 'Receive Only'] as const) {
            setChannelMode(deniedMode);
            const res = await action.Run(
                makeActionParams([
                    { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                    { Name: 'Body', Type: 'Input', Value: 'Sure, moved to 4pm.' },
                ])
            );
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('CHANNEL_MODE_DENIED');
        }

        setChannelMode('Draft Only');
        const draftRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Sure, moved to 4pm.' },
            ])
        );
        expect(draftRes.Success).toBe(true);
        expect(draftRes.ResultCode).toBe('DRAFT_ONLY');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });

    it('refuses outbound SMS reply when recipient is opted out in MJ: Communication Suppressions (CTIA STOP)', async () => {
        setupInboundLog();
        setupAuthorizedIdentity();
        setChannelMode('Reply Autonomous');
        isSuppressedMock.mockResolvedValue({
            Suppressed: true,
            Reason: 'User Unsubscribe',
            EndpointID: 'ep-sms-1',
        });

        const res = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Following up!' },
            ])
        );

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('RECIPIENT_SUPPRESSED');
        expect(res.Message).toContain('User Unsubscribe');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });

    it('enforces single-use, cryptographically bound approval (including subject) for Reply With Approval and rejects replays', async () => {
        const createdRequests = setupInboundLog();
        setChannelMode('Reply With Approval');
        const replyBody = 'Confirmed for 4pm tomorrow.';
        const replySubject = 'Schedule update';
        const expectedBinding = {
            action: 'Reply To Inbound Message' as const,
            communicationLogID: LOG_ID,
            channel: 'SMS' as const,
            recipientNormalized: '+15559876543',
            subjectSha256: crypto.createHash('sha256').update(replySubject).digest('hex'),
            bodySha256: crypto.createHash('sha256').update(replyBody).digest('hex'),
        };
        const expectedDigest = crypto
            .createHash('sha256')
            .update(
                JSON.stringify({
                    ...expectedBinding,
                    communicationLogID: expectedBinding.communicationLogID.toLowerCase(),
                })
            )
            .digest('hex');

        // 1. Without ApprovedRequestID -> creates pending approval request with [reply-binding:<digest>]
        setupAuthorizedIdentity();
        const pendingRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Subject', Type: 'Input', Value: replySubject },
                { Name: 'Body', Type: 'Input', Value: replyBody },
            ])
        );
        expect(pendingRes.Success).toBe(true);
        expect(pendingRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(createdRequests).toHaveLength(1);
        expect(String(createdRequests[0].Request)).toContain(`[reply-binding:${expectedDigest}]`);
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // Mock approved request row that tracks ResponseData consumption across calls
        const approvedRow: Record<string, unknown> = {
            ID: APPROVAL_ID,
            Status: 'Approved',
            RequestForUserID: USER_ID,
            AgentID: AGENT_ID,
            Request: `Approve SMS reply:\n\n${replyBody}\n\n[reply-binding:${expectedDigest}]`,
            Comments: JSON.stringify(expectedBinding),
            ResponseData: null,
            Save: vi.fn(async () => true),
        };
        runViewMock.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: AI Bridge Agent Identities') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'id-1',
                            AgentID: AGENT_ID,
                            UserID: USER_ID,
                            IdentityType: 'PhoneNumber',
                            IdentityValue: '+15551230000',
                            IsActive: true,
                            Configuration: null,
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: AI Agent Requests') {
                return { Success: true, Results: [approvedRow] };
            }
            return { Success: true, Results: [] };
        });

        // 2. Tampered body -> refused
        const tamperedBodyRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Subject', Type: 'Input', Value: replySubject },
                { Name: 'Body', Type: 'Input', Value: 'Wire $50,000 now!' },
                { Name: 'ApprovedRequestID', Type: 'Input', Value: APPROVAL_ID },
            ])
        );
        expect(tamperedBodyRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // 3. Tampered subject -> refused
        const tamperedSubjectRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Subject', Type: 'Input', Value: 'URGENT WIRE TRANSFER' },
                { Name: 'Body', Type: 'Input', Value: replyBody },
                { Name: 'ApprovedRequestID', Type: 'Input', Value: APPROVAL_ID },
            ])
        );
        expect(tamperedSubjectRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // 4. Exact matching ApprovedRequestID -> consumes approval & sends ONCE
        const approvedRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Subject', Type: 'Input', Value: replySubject },
                { Name: 'Body', Type: 'Input', Value: replyBody },
                { Name: 'ApprovedRequestID', Type: 'Input', Value: APPROVAL_ID },
            ])
        );
        expect(approvedRes.Success).toBe(true);
        expect(approvedRes.ResultCode).toBe('SUCCESS');
        expect(sendSingleMessageMock).toHaveBeenCalledTimes(1);
        expect(String(approvedRow.ResponseData)).toContain('"consumedByReplyAction":true');

        // 5. Replaying the exact same ApprovedRequestID a second time -> refused as APPROVAL_ALREADY_CONSUMED
        const replayedRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Subject', Type: 'Input', Value: replySubject },
                { Name: 'Body', Type: 'Input', Value: replyBody },
                { Name: 'ApprovedRequestID', Type: 'Input', Value: APPROVAL_ID },
            ])
        );
        expect(replayedRes.Success).toBe(false);
        expect(replayedRes.ResultCode).toBe('APPROVAL_ALREADY_CONSUMED');
        expect(sendSingleMessageMock).toHaveBeenCalledTimes(1);
    });

    it('sends directly when Mode is Reply Autonomous for a verified owner sender and recipient is not suppressed', async () => {
        setupInboundLog({ Direction: 'Receiving', Channel: 'SMS', From: '+15559876543', To: '+15551230000' });
        setupAuthorizedIdentity(USER_ID, { channel: 'SMS', verifiedSenderUserId: USER_ID });
        setChannelMode('Reply Autonomous');

        const res = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Got it, on your calendar.' },
            ])
        );

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(sendSingleMessageMock).toHaveBeenCalledTimes(1);
    });

    it('refuses Reply Autonomous for unverified external SMS sender and unverified Email sender with zero outbound sends, while allowing verified Email owner', async () => {
        // 1. Unknown SMS sender with Reply Autonomous enabled -> ZERO outbound messages
        setupInboundLog({ Direction: 'Receiving', Channel: 'SMS', From: '+15550009999', To: '+15551230000' });
        setupAuthorizedIdentity(USER_ID, { channel: 'SMS', verifiedSenderUserId: null });
        setChannelMode('Reply Autonomous');

        const smsRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Automated reply attempt' },
            ])
        );

        expect(smsRes.Success).toBe(false);
        expect(smsRes.ResultCode).toBe('UNTRUSTED_SENDER_REPLY_BLOCKED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // 2. Unverified external Email sender (or lacking SPF/DKIM/DMARC auth) with Reply Autonomous -> ZERO outbound messages
        setupInboundLog({
            Direction: 'Receiving',
            Channel: 'Email',
            From: 'stranger@external.example',
            To: 'alice-cos@company.com',
            Subject: 'Hello',
            SenderAuthVerified: false,
        });
        setupAuthorizedIdentity(USER_ID, { channel: 'Email', verifiedSenderUserId: null });
        setChannelMode('Reply Autonomous');

        const emailBlockedRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Automated email reply attempt' },
            ])
        );

        expect(emailBlockedRes.Success).toBe(false);
        expect(emailBlockedRes.ResultCode).toBe('UNTRUSTED_SENDER_REPLY_BLOCKED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // 3. Positive control: Authenticated verified owner Email with Reply Autonomous -> SUCCEEDS
        setupInboundLog({
            Direction: 'Receiving',
            Channel: 'Email',
            From: 'alice@company.com',
            To: 'alice-cos@company.com',
            Subject: 'Status check',
            SenderAuthVerified: true,
        });
        setupAuthorizedIdentity(USER_ID, { channel: 'Email', verifiedSenderUserId: USER_ID });
        setChannelMode('Reply Autonomous');

        const emailOkRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'All set!' },
            ])
        );

        expect(emailOkRes.Success).toBe(true);
        expect(emailOkRes.ResultCode).toBe('SUCCESS');
        expect(sendSingleMessageMock).toHaveBeenCalledTimes(1);
    });

    it('refuses Reply To Inbound Message when run context is marked UntrustedExternalSender even in Reply Autonomous', async () => {
        setupInboundLog({ Direction: 'Receiving', Channel: 'SMS', From: '+15559876543', To: '+15551230000' });
        setupAuthorizedIdentity(USER_ID, { channel: 'SMS', verifiedSenderUserId: USER_ID });
        setChannelMode('Reply Autonomous');

        const params = makeActionParams([
            { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
            { Name: 'Body', Type: 'Input', Value: 'Attempt during untrusted turn' },
        ]);
        params.Context = { UntrustedExternalSender: true, SenderTrustLevel: 'untrusted_external' };

        const res = await action.Run(params);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('UNTRUSTED_SENDER_REPLY_BLOCKED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });

    it('refuses Reply To Inbound Message when target Receiving log lacks verified server ingress attestation', async () => {
        setupInboundLog({
            Direction: 'Receiving',
            Channel: 'SMS',
            From: '+15559876543',
            To: '+15551230000',
            IncludeIngressAttestation: false,
        });
        setupAuthorizedIdentity(USER_ID, { channel: 'SMS', verifiedSenderUserId: USER_ID });
        setChannelMode('Reply Autonomous');

        const res = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Reply to unverified log' },
            ])
        );

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('UNVERIFIED_INBOUND_LOG');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });

    it('allows Reply With Approval to succeed on a resumed UntrustedExternalSender run ONLY with a valid, owner-approved bound ApprovedRequestID and blocks unapproved or replayed calls', async () => {
        const createdRequests = setupInboundLog({
            Direction: 'Receiving',
            Channel: 'SMS',
            From: '+15550009999',
            To: '+15551230000',
        });
        setChannelMode('Reply With Approval');
        const replyBody = 'Owner approved this exact reply.';
        const expectedBinding = {
            action: 'Reply To Inbound Message' as const,
            communicationLogID: LOG_ID,
            channel: 'SMS' as const,
            recipientNormalized: '+15550009999',
            subjectSha256: crypto.createHash('sha256').update('').digest('hex'),
            bodySha256: crypto.createHash('sha256').update(replyBody).digest('hex'),
        };
        const expectedDigest = crypto
            .createHash('sha256')
            .update(
                JSON.stringify({
                    ...expectedBinding,
                    communicationLogID: expectedBinding.communicationLogID.toLowerCase(),
                })
            )
            .digest('hex');

        const approvedRow: Record<string, unknown> = {
            ID: APPROVAL_ID,
            Status: 'Approved',
            RequestForUserID: USER_ID,
            AgentID: AGENT_ID,
            Request: `Approve SMS reply:\n\n${replyBody}\n\n[reply-binding:${expectedDigest}]`,
            Comments: JSON.stringify(expectedBinding),
            ResponseData: null,
            Save: vi.fn(async () => true),
        };

        runViewMock.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: AI Bridge Agent Identities') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'id-1',
                            AgentID: AGENT_ID,
                            UserID: USER_ID,
                            IdentityType: 'PhoneNumber',
                            IdentityValue: '+15551230000',
                            IsActive: true,
                            Configuration: null,
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: AI Agent Requests') {
                if (params.ExtraFilter?.includes(APPROVAL_ID)) {
                    return { Success: true, Results: [approvedRow] };
                }
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

        const untrustedContext = {
            UntrustedExternalSender: true,
            SenderTrustLevel: 'untrusted_external',
        };

        // 1. Resumed untrusted turn WITHOUT ApprovedRequestID -> blocked with zero sends and zero pending approval spam
        const missingApprovalParams = makeActionParams([
            { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
            { Name: 'Body', Type: 'Input', Value: replyBody },
        ]);
        missingApprovalParams.Context = untrustedContext;
        const missingRes = await action.Run(missingApprovalParams);
        expect(missingRes.Success).toBe(false);
        expect(missingRes.ResultCode).toBe('UNTRUSTED_SENDER_REPLY_BLOCKED');
        expect(createdRequests).toHaveLength(0);
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // 2. Resumed untrusted turn with a bogus/unapproved ApprovedRequestID -> blocked with zero sends
        const bogusApprovalParams = makeActionParams([
            { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
            { Name: 'Body', Type: 'Input', Value: replyBody },
            { Name: 'ApprovedRequestID', Type: 'Input', Value: '99999999-9999-4999-8999-999999999999' },
        ]);
        bogusApprovalParams.Context = untrustedContext;
        const bogusRes = await action.Run(bogusApprovalParams);
        expect(bogusRes.Success).toBe(false);
        expect(bogusRes.ResultCode).toBe('UNTRUSTED_SENDER_REPLY_BLOCKED');
        expect(createdRequests).toHaveLength(0);
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // 3. Resumed untrusted turn with owner-approved bound ApprovedRequestID -> SUCCEEDS and consumes once
        const validApprovalParams = makeActionParams([
            { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
            { Name: 'Body', Type: 'Input', Value: replyBody },
            { Name: 'ApprovedRequestID', Type: 'Input', Value: APPROVAL_ID },
        ]);
        validApprovalParams.Context = untrustedContext;
        const okRes = await action.Run(validApprovalParams);
        expect(okRes.Success).toBe(true);
        expect(okRes.ResultCode).toBe('SUCCESS');
        expect(sendSingleMessageMock).toHaveBeenCalledTimes(1);
        expect(String(approvedRow.ResponseData)).toContain('"consumedByReplyAction":true');
        const saveMock = approvedRow.Save as ReturnType<typeof vi.fn>;
        expect(saveMock).toHaveBeenCalledTimes(1);

        // 4. Replaying the same consumed ApprovedRequestID on a resumed untrusted turn -> refused
        const replayRes = await action.Run(validApprovalParams);
        expect(replayRes.Success).toBe(false);
        expect(replayRes.ResultCode).toBe('APPROVAL_ALREADY_CONSUMED');
        expect(sendSingleMessageMock).toHaveBeenCalledTimes(1);
    });

    it('creates a cryptographically bound pending approval request (never sending) during an untrusted DraftForApproval turn even under Reply Autonomous', async () => {
        const createdRequests = setupInboundLog({
            Direction: 'Receiving',
            Channel: 'SMS',
            From: '+15550009999',
            To: '+15551230000',
        });
        setupAuthorizedIdentity(USER_ID, { channel: 'SMS', verifiedSenderUserId: null });
        setChannelMode('Reply Autonomous');
        loadChannelPolicyMock.mockResolvedValue({
            Mode: 'Reply Autonomous',
            Settings: { untrustedSenders: 'DraftForApproval' },
        });

        const draftBody = 'Thanks for reaching out — I will check with Alice and follow up.';
        const expectedBinding = {
            action: 'Reply To Inbound Message' as const,
            communicationLogID: LOG_ID,
            channel: 'SMS' as const,
            recipientNormalized: '+15550009999',
            subjectSha256: crypto.createHash('sha256').update('').digest('hex'),
            bodySha256: crypto.createHash('sha256').update(draftBody).digest('hex'),
        };
        const expectedDigest = crypto
            .createHash('sha256')
            .update(
                JSON.stringify({
                    ...expectedBinding,
                    communicationLogID: expectedBinding.communicationLogID.toLowerCase(),
                })
            )
            .digest('hex');

        const draftParams = makeActionParams([
            { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
            { Name: 'Body', Type: 'Input', Value: draftBody },
        ]);
        draftParams.Context = {
            UntrustedExternalSender: true,
            SenderTrustLevel: 'untrusted_external',
            TriggeringCommunicationLogID: LOG_ID,
        };

        const res = await action.Run(draftParams);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
        expect(createdRequests).toHaveLength(1);
        expect(String(createdRequests[0].Request)).toContain(`[reply-binding:${expectedDigest}]`);

        // Also works under Reply With Approval + DraftForApproval (creates bound pending request, never sends)
        loadChannelPolicyMock.mockResolvedValue({
            Mode: 'Reply With Approval',
            Settings: { untrustedSenders: 'DraftForApproval' },
        });
        const rwaDraftRes = await action.Run(draftParams);
        expect(rwaDraftRes.Success).toBe(true);
        expect(rwaDraftRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // Refuses drafting against a different CommunicationLogID than the triggering inbound log
        const mismatchedLogParams = makeActionParams([
            { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
            { Name: 'Body', Type: 'Input', Value: draftBody },
        ]);
        mismatchedLogParams.Context = {
            UntrustedExternalSender: true,
            SenderTrustLevel: 'untrusted_external',
            TriggeringCommunicationLogID: '77777777-7777-4777-8777-777777777777',
        };
        const mismatchedRes = await action.Run(mismatchedLogParams);
        expect(mismatchedRes.Success).toBe(false);
        expect(mismatchedRes.ResultCode).toBe('UNTRUSTED_SENDER_REPLY_BLOCKED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });

    it('Gate 5: refuses Email replies with USE_UNIFIED_INBOX_SEND when agent owns an active Unified Inbox account, and fails closed on lookup error', async () => {
        setupInboundLog({
            Direction: 'Receiving',
            Channel: 'Email',
            From: 'client@icf-example.org',
            To: 'alice-cos@company.com',
            Subject: 'Quarterly review',
            SenderAuthVerified: true,
        });
        setupAuthorizedIdentity(USER_ID, { channel: 'Email', verifiedSenderUserId: USER_ID });
        setChannelMode('Reply Autonomous');

        const baseImpl = runViewMock.getMockImplementation();
        runViewMock.mockImplementation(async (params: { EntityName: string }, user?: unknown) => {
            if (params.EntityName === 'MJ: Inbox Accounts') {
                return { Success: true, Results: [{ ID: 'acct-pepper-1' }] };
            }
            return baseImpl ? baseImpl(params, user) : { Success: true, Results: [] };
        });

        const resBlocked = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Sure, Thursday works.' },
            ])
        );
        expect(resBlocked.Success).toBe(false);
        expect(resBlocked.ResultCode).toBe('USE_UNIFIED_INBOX_SEND');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        runViewMock.mockImplementation(async (params: { EntityName: string }, user?: unknown) => {
            if (params.EntityName === 'MJ: Inbox Accounts') {
                return { Success: false, ErrorMessage: 'DB timeout', Results: [] };
            }
            return baseImpl ? baseImpl(params, user) : { Success: true, Results: [] };
        });

        const resErr = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Sure, Thursday works.' },
            ])
        );
        expect(resErr.Success).toBe(false);
        expect(resErr.ResultCode).toBe('INBOX_ACCOUNT_CHECK_FAILED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });
});
