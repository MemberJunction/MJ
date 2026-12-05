import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    type NormalizedCommunicationChannelMode,
} from '@memberjunction/ai-core-plus';

const {
    PROVIDER_ID,
    PROVIDER_MSG_TYPE_ID,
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

function setupInboundLog(overrides?: Partial<{ Direction: string; From: string; To: string }>) {
    const createdRequests: Array<Record<string, unknown>> = [];
    getEntityObjectMock.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Communication Logs') {
            return {
                ID: LOG_ID,
                Direction: overrides?.Direction ?? 'Receiving',
                CommunicationProviderID: PROVIDER_ID,
                CommunicationProviderMessageTypeID: PROVIDER_MSG_TYPE_ID,
                MessageContent: JSON.stringify({
                    Channel: 'SMS',
                    ProviderKey: 'twilio',
                    From: overrides?.From ?? '+15559876543',
                    To: overrides?.To ?? '+15551230000',
                    Subject: null,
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

function setupAuthorizedIdentity(ownerUserId: string | null = USER_ID) {
    runViewMock.mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: AI Bridge Agent Identities') {
            return {
                Success: true,
                Results: [
                    {
                        ID: 'id-1',
                        AgentID: AGENT_ID,
                        UserID: ownerUserId,
                        IdentityType: 'PhoneNumber',
                        IdentityValue: '+15551230000',
                        IsActive: true,
                        Configuration: null,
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
        isSuppressedMock.mockResolvedValue(false);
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
        isSuppressedMock.mockResolvedValue(true);

        const res = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Following up!' },
            ])
        );

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('RECIPIENT_SUPPRESSED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });

    it('enforces cryptographically bound approval for Reply With Approval and rejects replayed body/recipient', async () => {
        const createdRequests = setupInboundLog();
        setChannelMode('Reply With Approval');
        const replyBody = 'Confirmed for 4pm tomorrow.';
        const expectedHash = crypto.createHash('sha256').update(replyBody).digest('hex');

        // 1. Without ApprovedRequestID -> creates pending approval request
        setupAuthorizedIdentity();
        const pendingRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: replyBody },
            ])
        );
        expect(pendingRes.Success).toBe(true);
        expect(pendingRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(createdRequests).toHaveLength(1);
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // 2. Replayed ApprovedRequestID with a DIFFERENT body -> refused (creates new approval request, never sends)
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
                return {
                    Success: true,
                    Results: [
                        {
                            ID: APPROVAL_ID,
                            Status: 'Approved',
                            RequestForUserID: USER_ID,
                            AgentID: AGENT_ID,
                            Comments: JSON.stringify({
                                action: 'Reply To Inbound Message',
                                communicationLogID: LOG_ID,
                                channel: 'SMS',
                                recipientNormalized: '+15559876543',
                                bodySha256: expectedHash,
                            }),
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });

        const tamperedRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: 'Wire $50,000 now!' },
                { Name: 'ApprovedRequestID', Type: 'Input', Value: APPROVAL_ID },
            ])
        );
        expect(tamperedRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        // 3. Exact matching ApprovedRequestID -> sends!
        const approvedRes = await action.Run(
            makeActionParams([
                { Name: 'CommunicationLogID', Type: 'Input', Value: LOG_ID },
                { Name: 'Body', Type: 'Input', Value: replyBody },
                { Name: 'ApprovedRequestID', Type: 'Input', Value: APPROVAL_ID },
            ])
        );
        expect(approvedRes.Success).toBe(true);
        expect(approvedRes.ResultCode).toBe('SUCCESS');
        expect(sendSingleMessageMock).toHaveBeenCalledTimes(1);
    });

    it('sends directly when Mode is Reply Autonomous and recipient is not suppressed', async () => {
        setupInboundLog();
        setupAuthorizedIdentity();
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
});
