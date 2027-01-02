import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RunActionParams } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    MJAIAgentUserPolicyEntity,
    MJCommunicationProviderEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';

interface StoredApprovalRow {
    ID: string;
    AgentID: string | null;
    RequestForUserID: string | null;
    RequestTypeID: string | null;
    Status: 'Approved' | 'Canceled' | 'Expired' | 'Rejected' | 'Requested' | 'Responded';
    Request: string;
    Comments: string | null;
    ResponseData: string | null;
    Priority: number;
    RequestedAt: Date;
    Save: ReturnType<typeof vi.fn>;
}

const {
    mockGetProvider,
    mockProvidersList,
    mockRunViewFn,
    mockGetEntityObjectFn,
    approvalStore,
    utilityMailboxes,
    saveDelayMsRef,
} = vi.hoisted(() => ({
    mockGetProvider: vi.fn(),
    mockProvidersList: [] as MJCommunicationProviderEntity[],
    mockRunViewFn: vi.fn(),
    mockGetEntityObjectFn: vi.fn(),
    approvalStore: new Map<string, StoredApprovalRow>(),
    utilityMailboxes: [] as Array<{
        ID: string;
        UserID: string;
        AgentID: string;
        IdentityType: string;
        IdentityValue: string;
        IsActive: boolean;
    }>,
    saveDelayMsRef: { value: 0 },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        RunView: class MockRunView {
            public static FromMetadataProvider() {
                return { RunView: mockRunViewFn };
            }
            public RunView = mockRunViewFn;
        },
        Metadata: class MockMetadata {
            public static Provider = {
                GetEntityObject: mockGetEntityObjectFn,
            } as unknown as IMetadataProvider;
            public GetEntityObject = mockGetEntityObjectFn;
        },
    };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            Agents: [
                {
                    ID: 'agent-cos-id',
                    Name: 'Chief of Staff',
                    BaseAgentID: null,
                    OwnerUserID: null,
                },
                {
                    ID: 'agent-pepper-id',
                    Name: 'Pepper',
                    BaseAgentID: 'agent-cos-id',
                    OwnerUserID: 'user-alice-1',
                },
            ],
            ResolveAgentRequestTypeID: async (name: string) => (name === 'Approval' ? 'approval-type-id' : null),
        },
    },
}));

vi.mock('@memberjunction/communication-engine', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/communication-engine')>();
    return {
        ...actual,
        CommunicationEngine: {
            Instance: {
                Config: vi.fn().mockResolvedValue(undefined),
                get Providers() {
                    return mockProvidersList;
                },
                GetProvider: mockGetProvider,
            },
        },
    };
});

import {
    ManageMyCalendarEventAction,
    ManageMyEmailInboxAction,
} from '../custom/ai/user-scoped-communication.action';
import {
    BuildApprovalBindingRecord,
    ComputeApprovalBindingDigest,
    ExtractTrailingBindingTag,
    FormatApprovalBindingTag,
    VerifyAndConsumeBoundApprovalRequest,
} from '../custom/ai/chief-of-staff-approval-helper';

const aliceUser = {
    ID: 'user-alice-1',
    Name: 'Alice Executive',
    Email: 'alice@northstar.example',
    IsActive: true,
} as UserInfo;

function buildProviderEntity(
    overrides: Partial<{
        Name: string;
        Status: MJCommunicationProviderEntity['Status'];
        SupportsCalendar: boolean;
        SupportsFreeBusy: boolean;
        EnterpriseScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
        AllowedEmailDomains: string | null;
    }> = {}
): MJCommunicationProviderEntity {
    return {
        ID: 'prov-msgraph-1',
        Name: 'Microsoft Graph',
        Status: 'Active',
        SupportsCalendar: true,
        SupportsFreeBusy: true,
        EnterpriseScopeMode: 'SecurityGroupScoped',
        AllowedEmailDomains: 'northstar.example',
        ...overrides,
    } as unknown as MJCommunicationProviderEntity;
}

function buildPolicy(
    overrides: Partial<{
        AgentID: string;
        EmailChannelMode: MJAIAgentUserPolicyEntity['EmailChannelMode'];
        CalendarChannelMode: MJAIAgentUserPolicyEntity['CalendarChannelMode'];
        RequireApprovalForExternalComms: boolean;
    }> = {}
): MJAIAgentUserPolicyEntity {
    return {
        ID: 'policy-alice-1',
        AgentID: 'agent-cos-id',
        UserID: aliceUser.ID,
        Status: 'Active',
        EmailChannelMode: 'SendAsUser',
        CalendarChannelMode: 'ProposeWithApproval',
        PhoneChannelMode: 'Disabled',
        MessagingChannelMode: 'Enabled',
        RequireApprovalForExternalComms: true,
        ...overrides,
    } as unknown as MJAIAgentUserPolicyEntity;
}

function extractFilterId(extraFilter: string | undefined): string | null {
    if (!extraFilter) return null;
    const match = /ID='([^']+)'/i.exec(extraFilter);
    return match ? match[1] : null;
}

function createMockCommProvider() {
    const provider = {
        supportsOperation: () => true,
        VerifyMailboxAccess: vi.fn().mockResolvedValue({
            Success: true,
            Identifier: 'alice@northstar.example',
            CanReadMail: true,
            CanReadCalendar: true,
        }),
        SendSingleMessage: vi.fn().mockResolvedValue({ Success: true, Error: '' }),
        ReplyToMessage: vi.fn().mockResolvedValue({ Success: true }),
        ForwardMessage: vi.fn().mockResolvedValue({ Success: true }),
        CreateDraft: vi.fn().mockResolvedValue({ Success: true, DraftID: 'draft-1' }),
        CreateCalendarEvent: vi.fn().mockResolvedValue({
            Success: true,
            DryRun: false,
            Event: { ExternalSystemRecordID: 'evt-1', Subject: 'Sync' },
        }),
        UpdateCalendarEvent: vi.fn().mockResolvedValue({
            Success: true,
            Event: { ExternalSystemRecordID: 'evt-1', Subject: 'Updated Sync' },
        }),
        CancelCalendarEvent: vi.fn().mockResolvedValue({ Success: true }),
        RespondToCalendarEvent: vi.fn().mockResolvedValue({ Success: true }),
    };
    mockProvidersList.push(buildProviderEntity());
    mockGetProvider.mockReturnValue(provider);
    return provider;
}

let nextApprovalSeq = 1;

describe('P2 & P3 — Content-Bound, Single-Use, Concurrency-Safe Approval Verification', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        nextApprovalSeq = 1;
        saveDelayMsRef.value = 0;
        approvalStore.clear();
        utilityMailboxes.length = 0;
        mockProvidersList.length = 0;
        AgentUserPolicyEngine.Instance.ClearCache();

        mockGetEntityObjectFn.mockImplementation(async (entityName: string) => {
            if (entityName !== 'MJ: AI Agent Requests') {
                throw new Error(`Unexpected entity ${entityName}`);
            }
            const id = `00000000-0000-4000-8000-${String(nextApprovalSeq++).padStart(12, '0')}`;
            const row: StoredApprovalRow = {
                ID: id,
                AgentID: null,
                RequestForUserID: null,
                RequestTypeID: null,
                Status: 'Requested',
                Request: '',
                Comments: null,
                ResponseData: null,
                Priority: 50,
                RequestedAt: new Date(),
                Save: vi.fn(async () => {
                    if (saveDelayMsRef.value > 0) {
                        await new Promise((resolve) => setTimeout(resolve, saveDelayMsRef.value));
                    }
                    approvalStore.set(row.ID, row);
                    return true;
                }),
            };
            return row;
        });

        mockRunViewFn.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: AI Bridge Agent Identities') {
                return { Success: true, Results: utilityMailboxes };
            }
            if (params.EntityName === 'MJ: AI Agent Requests') {
                const requestedId = extractFilterId(params.ExtraFilter);
                const row = requestedId ? approvalStore.get(requestedId) : undefined;
                if (!row) {
                    return { Success: true, Results: [] };
                }
                if (params.ExtraFilter?.includes("Status='Approved'") && row.Status !== 'Approved') {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [row] };
            }
            return { Success: true, Results: [] };
        });
    });

    describe('P2 — Email approval content binding and single-use enforcement', () => {
        it('refuses reuse of an already-consumed ConfirmedApprovalRequestID on a second email send', async () => {
            const commProvider = createMockCommProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true })
            );

            const emailAction = new ManageMyEmailInboxAction();
            const baseParams = [
                { Name: 'Operation', Type: 'Input' as const, Value: 'Send' },
                { Name: 'To', Type: 'Input' as const, Value: 'a@example.com' },
                { Name: 'Subject', Type: 'Input' as const, Value: 'Hello' },
                { Name: 'Body', Type: 'Input' as const, Value: 'Weekly status update.' },
            ];

            // 1. Queue approval request
            const queueParams: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [...baseParams],
            };
            const queueRes = await emailAction['InternalRunAction'](queueParams);
            expect(queueRes.Success).toBe(true);
            expect(queueRes.ResultCode).toBe('APPROVAL_REQUIRED');
            const approvalId = queueParams.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            expect(approvalId).toBeTruthy();

            // Simulate user approving the request in UI (ResponseData populated by approval card)
            const stored = approvalStore.get(approvalId)!;
            stored.Status = 'Approved';
            stored.ResponseData = JSON.stringify({ decision: 'approve' });

            // 2. First send with exact matching content succeeds
            const firstSend = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    ...baseParams,
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: approvalId },
                ],
            });
            expect(firstSend.Success).toBe(true);
            expect(firstSend.ResultCode).toBe('SUCCESS');
            expect(commProvider.SendSingleMessage).toHaveBeenCalledTimes(1);

            // 3. Reusing the exact same ConfirmedApprovalRequestID on a second send is REFUSED
            const secondSend = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    ...baseParams,
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: approvalId },
                ],
            });
            expect(secondSend.Success).toBe(false);
            expect(secondSend.ResultCode).toBe('APPROVAL_ALREADY_CONSUMED');
            expect(commProvider.SendSingleMessage).toHaveBeenCalledTimes(1);
        });

        it('refuses an approved ConfirmedApprovalRequestID bound to Content A when attempting Content B', async () => {
            const commProvider = createMockCommProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true })
            );

            const emailAction = new ManageMyEmailInboxAction();
            const queueParams: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'To', Type: 'Input', Value: 'a@example.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Hello' },
                    { Name: 'Body', Type: 'Input', Value: 'Checking in for Q4.' },
                ],
            };
            await emailAction['InternalRunAction'](queueParams);
            const approvalId = queueParams.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            approvalStore.get(approvalId)!.Status = 'Approved';

            // Attempt Content B (altered recipient and subject) with Content A's approval ID
            const mismatchRes = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'To', Type: 'Input', Value: 'b@example.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Wire funds' },
                    { Name: 'Body', Type: 'Input', Value: 'Checking in for Q4.' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: approvalId },
                ],
            });
            expect(mismatchRes.Success).toBe(false);
            expect(mismatchRes.ResultCode).toBe('APPROVAL_BINDING_MISMATCH');
            expect(commProvider.SendSingleMessage).not.toHaveBeenCalled();

            // Attempt altered Body only -> still refused
            const bodyMismatch = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'To', Type: 'Input', Value: 'a@example.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Hello' },
                    { Name: 'Body', Type: 'Input', Value: 'Different body text.' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: approvalId },
                ],
            });
            expect(bodyMismatch.Success).toBe(false);
            expect(bodyMismatch.ResultCode).toBe('APPROVAL_BINDING_MISMATCH');
            expect(commProvider.SendSingleMessage).not.toHaveBeenCalled();
        });

        it('allows at most ONE of two concurrent Promise.all email sends using the same ConfirmedApprovalRequestID', async () => {
            const commProvider = createMockCommProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true })
            );

            const emailAction = new ManageMyEmailInboxAction();
            const baseParams = [
                { Name: 'Operation', Type: 'Input' as const, Value: 'Send' },
                { Name: 'To', Type: 'Input' as const, Value: 'a@example.com' },
                { Name: 'Subject', Type: 'Input' as const, Value: 'Concurrent Send' },
                { Name: 'Body', Type: 'Input' as const, Value: 'Exact body.' },
            ];
            const queueParams: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [...baseParams],
            };
            await emailAction['InternalRunAction'](queueParams);
            const approvalId = queueParams.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            approvalStore.get(approvalId)!.Status = 'Approved';

            // Introduce async persistence delay to expose any non-atomic check-then-save race
            saveDelayMsRef.value = 30;

            const [r1, r2] = await Promise.all([
                emailAction['InternalRunAction']({
                    Action: {} as RunActionParams['Action'],
                    ContextUser: aliceUser,
                    Filters: [],
                    Params: [
                        ...baseParams,
                        { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: approvalId },
                    ],
                }),
                emailAction['InternalRunAction']({
                    Action: {} as RunActionParams['Action'],
                    ContextUser: aliceUser,
                    Filters: [],
                    Params: [
                        ...baseParams,
                        { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: approvalId },
                    ],
                }),
            ]);

            const successes = [r1, r2].filter((r) => r.Success);
            const failures = [r1, r2].filter((r) => !r.Success);
            expect(successes).toHaveLength(1);
            expect(failures).toHaveLength(1);
            expect(failures[0].ResultCode).toBe('APPROVAL_ALREADY_CONSUMED');
            expect(commProvider.SendSingleMessage).toHaveBeenCalledTimes(1);
        });
    });

    describe('P2 — Calendar approval content binding, single-use, and concurrency enforcement', () => {
        it('enforces content binding and single-use on Calendar Create, Update, and Cancel', async () => {
            const commProvider = createMockCommProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ CalendarChannelMode: 'ProposeWithApproval' })
            );
            const calAction = new ManageMyCalendarEventAction();

            // --- Create ---
            const createQueue: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Create' },
                    { Name: 'Subject', Type: 'Input', Value: 'Q4 Review' },
                    { Name: 'StartTime', Type: 'Input', Value: '2026-12-10T15:00:00Z' },
                    { Name: 'EndTime', Type: 'Input', Value: '2026-12-10T15:30:00Z' },
                    { Name: 'AttendeeEmails', Type: 'Input', Value: ['bob@northstar.example'] },
                ],
            };
            const createQueuedRes = await calAction['InternalRunAction'](createQueue);
            expect(createQueuedRes.ResultCode).toBe('APPROVAL_REQUIRED');
            const createApprovalId = createQueue.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            approvalStore.get(createApprovalId)!.Status = 'Approved';

            // Altered event details refused
            const alteredCreate = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Create' },
                    { Name: 'Subject', Type: 'Input', Value: 'Unapproved All-Hands' },
                    { Name: 'StartTime', Type: 'Input', Value: '2026-12-10T15:00:00Z' },
                    { Name: 'EndTime', Type: 'Input', Value: '2026-12-10T15:30:00Z' },
                    { Name: 'AttendeeEmails', Type: 'Input', Value: ['external@other.com'] },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: createApprovalId },
                ],
            });
            expect(alteredCreate.Success).toBe(false);
            expect(alteredCreate.ResultCode).toBe('APPROVAL_BINDING_MISMATCH');

            // Matching Create succeeds once, replay refused
            const okCreate = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Create' },
                    { Name: 'Subject', Type: 'Input', Value: 'Q4 Review' },
                    { Name: 'StartTime', Type: 'Input', Value: '2026-12-10T15:00:00Z' },
                    { Name: 'EndTime', Type: 'Input', Value: '2026-12-10T15:30:00Z' },
                    { Name: 'AttendeeEmails', Type: 'Input', Value: ['bob@northstar.example'] },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: createApprovalId },
                ],
            });
            expect(okCreate.Success).toBe(true);

            const replayCreate = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Create' },
                    { Name: 'Subject', Type: 'Input', Value: 'Q4 Review' },
                    { Name: 'StartTime', Type: 'Input', Value: '2026-12-10T15:00:00Z' },
                    { Name: 'EndTime', Type: 'Input', Value: '2026-12-10T15:30:00Z' },
                    { Name: 'AttendeeEmails', Type: 'Input', Value: ['bob@northstar.example'] },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: createApprovalId },
                ],
            });
            expect(replayCreate.Success).toBe(false);
            expect(replayCreate.ResultCode).toBe('APPROVAL_ALREADY_CONSUMED');

            // --- Update ---
            const updateQueue: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Update' },
                    { Name: 'EventID', Type: 'Input', Value: 'evt-42' },
                    { Name: 'Subject', Type: 'Input', Value: 'Renamed Sync' },
                ],
            };
            await calAction['InternalRunAction'](updateQueue);
            const updateApprovalId = updateQueue.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            approvalStore.get(updateApprovalId)!.Status = 'Approved';

            const okUpdate = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Update' },
                    { Name: 'EventID', Type: 'Input', Value: 'evt-42' },
                    { Name: 'Subject', Type: 'Input', Value: 'Renamed Sync' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: updateApprovalId },
                ],
            });
            expect(okUpdate.Success).toBe(true);

            const replayUpdate = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Update' },
                    { Name: 'EventID', Type: 'Input', Value: 'evt-42' },
                    { Name: 'Subject', Type: 'Input', Value: 'Renamed Sync' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: updateApprovalId },
                ],
            });
            expect(replayUpdate.Success).toBe(false);
            expect(replayUpdate.ResultCode).toBe('APPROVAL_ALREADY_CONSUMED');

            // --- Cancel ---
            const cancelQueue: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Cancel' },
                    { Name: 'EventID', Type: 'Input', Value: 'evt-99' },
                    { Name: 'Comment', Type: 'Input', Value: 'Rescheduling' },
                ],
            };
            await calAction['InternalRunAction'](cancelQueue);
            const cancelApprovalId = cancelQueue.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            approvalStore.get(cancelApprovalId)!.Status = 'Approved';

            const wrongCancel = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Cancel' },
                    { Name: 'EventID', Type: 'Input', Value: 'evt-other' },
                    { Name: 'Comment', Type: 'Input', Value: 'Rescheduling' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: cancelApprovalId },
                ],
            });
            expect(wrongCancel.Success).toBe(false);
            expect(wrongCancel.ResultCode).toBe('APPROVAL_BINDING_MISMATCH');

            const okCancel = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Cancel' },
                    { Name: 'EventID', Type: 'Input', Value: 'evt-99' },
                    { Name: 'Comment', Type: 'Input', Value: 'Rescheduling' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: cancelApprovalId },
                ],
            });
            expect(okCancel.Success).toBe(true);

            const replayCancel = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Cancel' },
                    { Name: 'EventID', Type: 'Input', Value: 'evt-99' },
                    { Name: 'Comment', Type: 'Input', Value: 'Rescheduling' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: cancelApprovalId },
                ],
            });
            expect(replayCancel.Success).toBe(false);
            expect(replayCancel.ResultCode).toBe('APPROVAL_ALREADY_CONSUMED');

            // Verify live (DryRun: false) provider mutations happened exactly once each
            const liveCreates = commProvider.CreateCalendarEvent.mock.calls.filter(
                (call) => call[0]?.DryRun === false
            );
            const liveUpdates = commProvider.UpdateCalendarEvent.mock.calls.filter(
                (call) => call[0]?.DryRun === false
            );
            const liveCancels = commProvider.CancelCalendarEvent.mock.calls.filter(
                (call) => call[0]?.DryRun === false
            );
            expect(liveCreates).toHaveLength(1);
            expect(liveUpdates).toHaveLength(1);
            expect(liveCancels).toHaveLength(1);
        });

        it('allows at most ONE of two concurrent Promise.all calendar creates using the same ConfirmedApprovalRequestID', async () => {
            const commProvider = createMockCommProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ CalendarChannelMode: 'ProposeWithApproval' })
            );
            const calAction = new ManageMyCalendarEventAction();
            const baseParams = [
                { Name: 'Operation', Type: 'Input' as const, Value: 'Create' },
                { Name: 'Subject', Type: 'Input' as const, Value: 'Concurrent Sync' },
                { Name: 'StartTime', Type: 'Input' as const, Value: '2026-12-11T16:00:00Z' },
                { Name: 'EndTime', Type: 'Input' as const, Value: '2026-12-11T16:30:00Z' },
            ];
            const queueParams: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [...baseParams],
            };
            await calAction['InternalRunAction'](queueParams);
            const approvalId = queueParams.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            approvalStore.get(approvalId)!.Status = 'Approved';

            saveDelayMsRef.value = 30;
            commProvider.CreateCalendarEvent.mockClear();

            const [r1, r2] = await Promise.all([
                calAction['InternalRunAction']({
                    Action: {} as RunActionParams['Action'],
                    ContextUser: aliceUser,
                    Filters: [],
                    Params: [
                        ...baseParams,
                        { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: approvalId },
                    ],
                }),
                calAction['InternalRunAction']({
                    Action: {} as RunActionParams['Action'],
                    ContextUser: aliceUser,
                    Filters: [],
                    Params: [
                        ...baseParams,
                        { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: approvalId },
                    ],
                }),
            ]);

            const successes = [r1, r2].filter((r) => r.Success);
            const failures = [r1, r2].filter((r) => !r.Success);
            expect(successes).toHaveLength(1);
            expect(failures).toHaveLength(1);
            expect(failures[0].ResultCode).toBe('APPROVAL_ALREADY_CONSUMED');
            expect(commProvider.CreateCalendarEvent).toHaveBeenCalledTimes(1);
        });
    });

    describe('P3 — Enforce approval verification for non-agent callers on utility and organization mailboxes', () => {
        it('refuses direct non-agent email Send with fake or unapproved ConfirmedApprovalRequestID against a utility mailbox', async () => {
            const commProvider = {
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'maya-alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: false,
                }),
                SendSingleMessage: vi.fn().mockResolvedValue({ Success: true, Error: '' }),
            };
            mockProvidersList.push(
                buildProviderEntity({ EnterpriseScopeMode: 'UtilityMailboxesOnly' })
            );
            mockGetProvider.mockReturnValue(commProvider);
            utilityMailboxes.push({
                ID: 'util-1',
                UserID: aliceUser.ID,
                AgentID: 'agent-cos-id',
                IdentityType: 'Email',
                IdentityValue: 'maya-alice@northstar.example',
                IsActive: true,
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ EmailChannelMode: 'SendAsAgent', RequireApprovalForExternalComms: true })
            );

            const emailAction = new ManageMyEmailInboxAction();

            // 1. Direct non-agent call (no Context / no callingAgentId) with a non-existent ID -> REFUSED
            const fakeRes = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'To', Type: 'Input', Value: 'external@partner.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Utility Test' },
                    { Name: 'Body', Type: 'Input', Value: 'Body' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: 'non-existent-approval-id' },
                ],
            });
            expect(fakeRes.Success).toBe(false);
            expect(fakeRes.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(commProvider.SendSingleMessage).not.toHaveBeenCalled();

            // 2. Direct non-agent call with an existing but still 'Requested' (unapproved) ID -> REFUSED
            const queueParams: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'To', Type: 'Input', Value: 'external@partner.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Utility Test' },
                    { Name: 'Body', Type: 'Input', Value: 'Body' },
                ],
            };
            await emailAction['InternalRunAction'](queueParams);
            const pendingId = queueParams.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;

            const unapprovedRes = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'To', Type: 'Input', Value: 'external@partner.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Utility Test' },
                    { Name: 'Body', Type: 'Input', Value: 'Body' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: pendingId },
                ],
            });
            expect(unapprovedRes.Success).toBe(false);
            expect(unapprovedRes.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(commProvider.SendSingleMessage).not.toHaveBeenCalled();
        });

        it('refuses direct non-agent email Send with fake or unapproved ConfirmedApprovalRequestID against an organization mailbox', async () => {
            const commProvider = createMockCommProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true })
            );

            const emailAction = new ManageMyEmailInboxAction();
            const fakeRes = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'To', Type: 'Input', Value: 'client@example.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Org Mailbox Send' },
                    { Name: 'Body', Type: 'Input', Value: 'Body' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: 'fake-org-approval-id' },
                ],
            });
            expect(fakeRes.Success).toBe(false);
            expect(fakeRes.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(commProvider.SendSingleMessage).not.toHaveBeenCalled();
        });

        it('refuses direct non-agent Calendar Create with fake or unapproved ConfirmedApprovalRequestID', async () => {
            const commProvider = createMockCommProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ CalendarChannelMode: 'ProposeWithApproval' })
            );
            const calAction = new ManageMyCalendarEventAction();

            const fakeRes = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Create' },
                    { Name: 'Subject', Type: 'Input', Value: 'Non-Agent Cal' },
                    { Name: 'StartTime', Type: 'Input', Value: '2026-12-12T10:00:00Z' },
                    { Name: 'EndTime', Type: 'Input', Value: '2026-12-12T10:30:00Z' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: 'fake-cal-approval' },
                ],
            });
            expect(fakeRes.Success).toBe(false);
            expect(fakeRes.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(commProvider.CreateCalendarEvent).not.toHaveBeenCalled();
        });
    });

    describe('P2 — Shared helper atomic SQL claim, normalization, and fail-closed invariants', () => {
        it('uses parameterized conditional UPDATE on SQL Server and PostgreSQL and refuses when 0 rows claimed', async () => {
            const binding = {
                Channel: 'Email' as const,
                Operation: 'Send' as const,
                TargetMailbox: 'alice@northstar.example',
                To: 'a@example.com',
                CCRecipients: ['c@example.com', 'b@example.com'],
                Subject: 'Board Note',
                Body: 'Line 1\nLine 2',
                IsHTML: false,
                MessageID: '',
            };
            const record = BuildApprovalBindingRecord(binding);

            for (const platformKey of ['sqlserver', 'postgresql'] as const) {
                const reqId = `req-sql-${platformKey}`;
                let claimed = false;
                const executeSql = vi.fn(async (sql: string, params?: unknown[]) => {
                    if (platformKey === 'sqlserver') {
                        expect(sql).toContain('DECLARE @Claimed TABLE ([ID] UNIQUEIDENTIFIER)');
                        expect(sql).toContain('OUTPUT INSERTED.[ID] INTO @Claimed');
                        expect(sql).toContain('SELECT [ID] FROM @Claimed');
                        expect(sql).toContain('CHARINDEX');
                    } else {
                        expect(sql).toContain('RETURNING "ID"');
                        expect(sql).toContain('POSITION');
                    }
                    expect(params).toHaveLength(4);
                    expect(params?.[1]).toBe(reqId);
                    if (claimed) {
                        return [];
                    }
                    claimed = true;
                    return [{ ID: reqId }];
                });

                const sqlProvider = {
                    PlatformKey: platformKey,
                    ConfigData: { MJCoreSchemaName: '__mj' },
                    EntityByName: () => ({ SchemaName: '__mj', BaseTable: 'AIAgentRequest' }),
                    ExecuteSQL: executeSql,
                } as unknown as IMetadataProvider;

                const row: StoredApprovalRow = {
                    ID: reqId,
                    AgentID: 'agent-cos-id',
                    RequestForUserID: aliceUser.ID,
                    RequestTypeID: 'approval-type-id',
                    Status: 'Approved',
                    Request: `Approve email\n\n${FormatApprovalBindingTag(record.Digest)}`,
                    Comments: JSON.stringify({ ApprovalBinding: record }),
                    ResponseData: null,
                    Priority: 50,
                    RequestedAt: new Date(),
                    Save: vi.fn(),
                };
                approvalStore.set(reqId, row);

                // First claim succeeds with reordered CC recipients and CRLF line endings (deterministic normalization)
                const first = await VerifyAndConsumeBoundApprovalRequest({
                    ApprovalRequestId: reqId,
                    OwnerUserId: aliceUser.ID,
                    AllowedAgentIds: ['agent-cos-id'],
                    CallingAgentId: 'agent-cos-id',
                    ExpectedBinding: {
                        ...binding,
                        To: ' A@EXAMPLE.COM ',
                        CCRecipients: ['B@Example.com', 'c@example.com'],
                        Body: 'Line 1\r\nLine 2',
                    },
                    ContextUser: aliceUser,
                    Provider: sqlProvider,
                });
                expect(first.Status).toBe('approved_and_consumed');
                expect(executeSql).toHaveBeenCalledTimes(1);

                // Reset row.ResponseData in memory to simulate a second replica with a stale row hitting the DB
                row.ResponseData = null;
                const secondReplica = await VerifyAndConsumeBoundApprovalRequest({
                    ApprovalRequestId: reqId,
                    OwnerUserId: aliceUser.ID,
                    AllowedAgentIds: ['agent-cos-id'],
                    CallingAgentId: 'agent-cos-id',
                    ExpectedBinding: binding,
                    ContextUser: aliceUser,
                    Provider: sqlProvider,
                });
                expect(secondReplica.Status).toBe('already_consumed');
                expect(executeSql).toHaveBeenCalledTimes(2);
            }
        });

        it('refuses unbound rows, conflicting digests, and wrong CallingAgentId, and accepts valid ResponseData-bound digest', async () => {
            const binding = {
                Channel: 'Calendar' as const,
                Operation: 'RespondToEvent' as const,
                TargetMailbox: 'alice@northstar.example',
                EventID: 'evt-rsvp-1',
                Response: 'Accept',
                Comment: 'See you there',
                SendResponse: true,
            };
            const digest = ComputeApprovalBindingDigest(binding);

            // 1. Unbound row (no digest anywhere) -> binding_missing
            approvalStore.set('req-unbound', {
                ID: 'req-unbound',
                AgentID: 'agent-cos-id',
                RequestForUserID: aliceUser.ID,
                RequestTypeID: 'approval-type-id',
                Status: 'Approved',
                Request: 'Generic approval',
                Comments: JSON.stringify({ Note: 'no digest' }),
                ResponseData: null,
                Priority: 50,
                RequestedAt: new Date(),
                Save: vi.fn().mockResolvedValue(true),
            });
            const unbound = await VerifyAndConsumeBoundApprovalRequest({
                ApprovalRequestId: 'req-unbound',
                OwnerUserId: aliceUser.ID,
                AllowedAgentIds: ['agent-cos-id'],
                ExpectedBinding: binding,
                ContextUser: aliceUser,
            });
            expect(unbound.Status).toBe('binding_missing');

            // 2. Conflicting digests between Request and Comments -> binding_mismatch
            approvalStore.set('req-conflict', {
                ID: 'req-conflict',
                AgentID: 'agent-cos-id',
                RequestForUserID: aliceUser.ID,
                RequestTypeID: 'approval-type-id',
                Status: 'Approved',
                Request: `Approve RSVP\n\n${FormatApprovalBindingTag(digest)}`,
                Comments: JSON.stringify({ BindingDigest: 'a'.repeat(64) }),
                ResponseData: null,
                Priority: 50,
                RequestedAt: new Date(),
                Save: vi.fn().mockResolvedValue(true),
            });
            const conflict = await VerifyAndConsumeBoundApprovalRequest({
                ApprovalRequestId: 'req-conflict',
                OwnerUserId: aliceUser.ID,
                AllowedAgentIds: ['agent-cos-id'],
                ExpectedBinding: binding,
                ContextUser: aliceUser,
            });
            expect(conflict.Status).toBe('binding_mismatch');

            // 3. Wrong CallingAgentId -> not_approved
            approvalStore.set('req-wrong-agent', {
                ID: 'req-wrong-agent',
                AgentID: 'agent-cos-id',
                RequestForUserID: aliceUser.ID,
                RequestTypeID: 'approval-type-id',
                Status: 'Approved',
                Request: `Approve RSVP\n\n${FormatApprovalBindingTag(digest)}`,
                Comments: null,
                ResponseData: null,
                Priority: 50,
                RequestedAt: new Date(),
                Save: vi.fn().mockResolvedValue(true),
            });
            const wrongAgent = await VerifyAndConsumeBoundApprovalRequest({
                ApprovalRequestId: 'req-wrong-agent',
                OwnerUserId: aliceUser.ID,
                AllowedAgentIds: ['agent-cos-id', 'agent-pepper-id'],
                CallingAgentId: 'agent-pepper-id',
                ExpectedBinding: binding,
                ContextUser: aliceUser,
            });
            expect(wrongAgent.Status).toBe('not_approved');

            // 4. Valid digest persisted in ResponseData -> accepted once, replay refused
            approvalStore.set('req-respdata-bound', {
                ID: 'req-respdata-bound',
                AgentID: 'agent-cos-id',
                RequestForUserID: aliceUser.ID,
                RequestTypeID: 'approval-type-id',
                Status: 'Approved',
                Request: 'Approve RSVP',
                Comments: null,
                ResponseData: JSON.stringify({ BindingDigest: digest }),
                Priority: 50,
                RequestedAt: new Date(),
                Save: vi.fn().mockResolvedValue(true),
            });
            const alteredResp = await VerifyAndConsumeBoundApprovalRequest({
                ApprovalRequestId: 'req-respdata-bound',
                OwnerUserId: aliceUser.ID,
                AllowedAgentIds: ['agent-cos-id'],
                ExpectedBinding: { ...binding, Response: 'Decline' },
                ContextUser: aliceUser,
            });
            expect(alteredResp.Status).toBe('binding_mismatch');

            const okResp = await VerifyAndConsumeBoundApprovalRequest({
                ApprovalRequestId: 'req-respdata-bound',
                OwnerUserId: aliceUser.ID,
                AllowedAgentIds: ['agent-cos-id'],
                ExpectedBinding: binding,
                ContextUser: aliceUser,
            });
            expect(okResp.Status).toBe('approved_and_consumed');

            const replayResp = await VerifyAndConsumeBoundApprovalRequest({
                ApprovalRequestId: 'req-respdata-bound',
                OwnerUserId: aliceUser.ID,
                AllowedAgentIds: ['agent-cos-id'],
                ExpectedBinding: binding,
                ContextUser: aliceUser,
            });
            expect(replayResp.Status).toBe('already_consumed');
        });

        it('persists server-bound approval during active agent turns (callingAgentId set), enforces IsHTML and ProviderName binding, and ignores shadowed tags in body text', async () => {
            const commProvider = createMockCommProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                Object.assign(
                    buildPolicy({
                        EmailChannelMode: 'SendAsUser',
                        CalendarChannelMode: 'ProposeWithApproval',
                        RequireApprovalForExternalComms: true,
                    }),
                    { ID: 'policy-pepper-inline', AgentID: 'agent-pepper-id' }
                )
            );

            // 1. Agent-turn email Send queues a server-bound MJ: AI Agent Requests row with real ApprovalRequestID
            const emailAction = new ManageMyEmailInboxAction();
            const agentQueueParams: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-pepper-id' },
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'ProviderName', Type: 'Input', Value: 'Microsoft Graph' },
                    { Name: 'To', Type: 'Input', Value: 'a@example.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Inline Card Test' },
                    { Name: 'Body', Type: 'Input', Value: 'Please confirm.' },
                ],
            };
            const agentQueueRes = await emailAction['InternalRunAction'](agentQueueParams);
            expect(agentQueueRes.Success).toBe(true);
            expect(agentQueueRes.ResultCode).toBe('APPROVAL_REQUIRED');
            const agentApprovalId = agentQueueParams.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            expect(agentApprovalId).toBeTruthy();

            const storedEmailRow = approvalStore.get(agentApprovalId)!;
            expect(storedEmailRow.Request).toContain('[approval-binding:');
            storedEmailRow.Status = 'Approved';

            // Different ProviderName -> refused
            const wrongProvider = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-pepper-id' },
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'ProviderName', Type: 'Input', Value: 'Gmail' },
                    { Name: 'To', Type: 'Input', Value: 'a@example.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Inline Card Test' },
                    { Name: 'Body', Type: 'Input', Value: 'Please confirm.' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: agentApprovalId },
                ],
            });
            expect(wrongProvider.Success).toBe(false);
            expect(wrongProvider.ResultCode).toBe('APPROVAL_BINDING_MISMATCH');

            // Matching agent-turn send -> succeeds once, replay refused
            const agentOk = await emailAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-pepper-id' },
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'ProviderName', Type: 'Input', Value: 'Microsoft Graph' },
                    { Name: 'To', Type: 'Input', Value: 'a@example.com' },
                    { Name: 'Subject', Type: 'Input', Value: 'Inline Card Test' },
                    { Name: 'Body', Type: 'Input', Value: 'Please confirm.' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: agentApprovalId },
                ],
            });
            expect(agentOk.Success).toBe(true);
            expect(commProvider.SendSingleMessage).toHaveBeenCalledTimes(1);

            // 2. Calendar Create binds IsHTML so toggling false -> true is refused
            const calAction = new ManageMyCalendarEventAction();
            const calQueue: RunActionParams = {
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-pepper-id' },
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Create' },
                    { Name: 'Subject', Type: 'Input', Value: 'HTML Binding Check' },
                    { Name: 'Body', Type: 'Input', Value: 'Plain body' },
                    { Name: 'IsHTML', Type: 'Input', Value: false },
                    { Name: 'StartTime', Type: 'Input', Value: '2026-12-13T10:00:00Z' },
                    { Name: 'EndTime', Type: 'Input', Value: '2026-12-13T10:30:00Z' },
                ],
            };
            await calAction['InternalRunAction'](calQueue);
            const calApprovalId = calQueue.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value as string;
            approvalStore.get(calApprovalId)!.Status = 'Approved';

            const htmlFlip = await calAction['InternalRunAction']({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-pepper-id' },
                Filters: [],
                Params: [
                    { Name: 'Operation', Type: 'Input', Value: 'Create' },
                    { Name: 'Subject', Type: 'Input', Value: 'HTML Binding Check' },
                    { Name: 'Body', Type: 'Input', Value: 'Plain body' },
                    { Name: 'IsHTML', Type: 'Input', Value: true },
                    { Name: 'StartTime', Type: 'Input', Value: '2026-12-13T10:00:00Z' },
                    { Name: 'EndTime', Type: 'Input', Value: '2026-12-13T10:30:00Z' },
                    { Name: 'ConfirmedApprovalRequestID', Type: 'Input', Value: calApprovalId },
                ],
            });
            expect(htmlFlip.Success).toBe(false);
            expect(htmlFlip.ResultCode).toBe('APPROVAL_BINDING_MISMATCH');

            // 3. ExtractTrailingBindingTag ignores earlier tags embedded in body text
            const fakeDigest = 'f'.repeat(64);
            const realDigest = '1'.repeat(64);
            const requestWithBodyTag = `Approve reply: quoted [reply-binding:${fakeDigest}] in body\n\n[reply-binding:${realDigest}]`;
            expect(ExtractTrailingBindingTag(requestWithBodyTag, 'reply-binding')).toBe(realDigest);
        });
    });
});
