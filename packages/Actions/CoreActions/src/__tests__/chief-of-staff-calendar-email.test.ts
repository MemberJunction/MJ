import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunActionParams } from '@memberjunction/actions-base';
import { UserInfo } from '@memberjunction/core';
import {
    MJAIAgentUserPolicyEntity,
    MJCommunicationProviderEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { LocalJsonCommunicationProvider, MJ_MOCK_COMM_DIR_ENV } from '@memberjunction/communication-engine';

const {
    mockGetProvider,
    mockProvidersList,
    mockRunViewFn,
    mockGetEntityObjectFn,
} = vi.hoisted(() => ({
    mockGetProvider: vi.fn(),
    mockProvidersList: [] as MJCommunicationProviderEntity[],
    mockRunViewFn: vi.fn(),
    mockGetEntityObjectFn: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        RunView: class {
            RunView = mockRunViewFn;
        },
        Metadata: class {
            GetEntityObject = mockGetEntityObjectFn;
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
    BaseUserScopedCommunicationAction,
    VerifyMyCommunicationCapabilitiesAction,
    GetMyCalendarAndAvailabilityAction,
    ManageMyCalendarEventAction,
    ManageMyEmailInboxAction,
} from '../custom/ai/user-scoped-communication.action';
import {
    BuildApprovalBindingRecord,
    FormatApprovalBindingTag,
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
        AllowedEmailDomains: 'northstar.example, association.org',
        ...overrides,
    } as unknown as MJCommunicationProviderEntity;
}

function buildPolicy(
    overrides: Partial<{
        Status: MJAIAgentUserPolicyEntity['Status'];
        EmailChannelMode: MJAIAgentUserPolicyEntity['EmailChannelMode'];
        CalendarChannelMode: MJAIAgentUserPolicyEntity['CalendarChannelMode'];
        RequireApprovalForExternalComms: boolean;
    }> = {}
): MJAIAgentUserPolicyEntity {
    return {
        ID: 'policy-alice-1',
        AgentID: 'agent-cos-id',
        UserID: 'user-alice-1',
        Status: 'Active',
        EmailChannelMode: 'DraftOnly',
        CalendarChannelMode: 'ProposeWithApproval',
        PhoneChannelMode: 'OutboundWithApproval',
        MessagingChannelMode: 'Enabled',
        RequireApprovalForExternalComms: true,
        ...overrides,
    } as unknown as MJAIAgentUserPolicyEntity;
}

describe('Chief of Staff User-Scoped Calendar, Email, and External Scheduling Actions', () => {
    const originalFetch = globalThis.fetch;

    const savedApprovalRequests: Array<{ ID: string; AgentID: string | null; RequestTypeID: string | null }> = [];
    const originalMockCommDir = process.env[MJ_MOCK_COMM_DIR_ENV];

    beforeEach(() => {
        vi.clearAllMocks();
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        AgentUserPolicyEngine.Instance.ClearCache();
        mockProvidersList.length = 0;
        mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });
        savedApprovalRequests.length = 0;
        mockGetEntityObjectFn.mockImplementation(async () => {
            const stub = {
                ID: 'approval-req-123',
                AgentID: null as string | null,
                RequestTypeID: null as string | null,
                Save: vi.fn(async () => {
                    savedApprovalRequests.push(stub);
                    return true;
                }),
            };
            return stub;
        });
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        if (originalMockCommDir === undefined) {
            delete process.env[MJ_MOCK_COMM_DIR_ENV];
        } else {
            process.env[MJ_MOCK_COMM_DIR_ENV] = originalMockCommDir;
        }
    });

    describe('Domain Verification & EnterpriseMailboxSecurityGate', () => {
        it('validates AllowedEmailDomains case-insensitively and strips leading @', () => {
            expect(
                BaseUserScopedCommunicationAction.IsEmailDomainAllowed(
                    'Alice@Northstar.Example',
                    'northstar.example, @association.org'
                )
            ).toBe(true);
            expect(
                BaseUserScopedCommunicationAction.IsEmailDomainAllowed(
                    'alice@personal-gmail.com',
                    'northstar.example, association.org'
                )
            ).toBe(false);
            expect(BaseUserScopedCommunicationAction.IsEmailDomainAllowed('alice@any.com', null)).toBe(true);
        });

        it('blocks personal calendar access when EnterpriseScopeMode is UtilityMailboxesOnly', async () => {
            mockProvidersList.push(
                buildProviderEntity({
                    EnterpriseScopeMode: 'UtilityMailboxesOnly',
                })
            );
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn(),
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy());

            const action = new GetMyCalendarAndAvailabilityAction();
            const res = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [{ Name: 'Operation', Value: 'GetEvents', Type: 'Input' }],
            } as unknown as RunActionParams);

            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('UTILITY_MAILBOXES_ONLY');
        });

        it('blocks personal mailbox access when user email domain does not match AllowedEmailDomains', async () => {
            mockProvidersList.push(
                buildProviderEntity({
                    EnterpriseScopeMode: 'SecurityGroupScoped',
                    AllowedEmailDomains: 'enterprise-only.com',
                })
            );
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn(),
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy());

            const action = new GetMyCalendarAndAvailabilityAction();
            const res = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [{ Name: 'Operation', Value: 'GetEvents', Type: 'Input' }],
            } as unknown as RunActionParams);

            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('DOMAIN_MISMATCH');
        });

        it('blocks personal calendar access when Exchange Application Access Policy preflight returns CanReadCalendar=false', async () => {
            mockProvidersList.push(buildProviderEntity({ EnterpriseScopeMode: 'SecurityGroupScoped' }));
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: false,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: false,
                    CanReadCalendar: false,
                    ErrorMessage: 'ErrorAccessDenied: Application is not authorized for this mailbox.',
                }),
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy());

            const action = new GetMyCalendarAndAvailabilityAction();
            const res = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [{ Name: 'Operation', Value: 'GetEvents', Type: 'Input' }],
            } as unknown as RunActionParams);

            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY');
        });
    });

    describe('VerifyMyCommunicationCapabilitiesAction', () => {
        it('returns complete capabilities report across providers, user policy, and utility mailboxes', async () => {
            mockProvidersList.push(buildProviderEntity());
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: true,
                }),
            });
            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: 'bridge-1',
                        IdentityValue: 'maya-alice@northstar.example',
                        DisplayName: 'Maya (Chief of Staff for Alice)',
                    },
                ],
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy());

            const action = new VerifyMyCommunicationCapabilitiesAction();
            const params: RunActionParams = {
                ContextUser: aliceUser,
                Params: [{ Name: 'HubSpotAccessToken', Value: 'hs-token', Type: 'Input' }],
            } as unknown as RunActionParams;

            const res = await action['InternalRunAction'](params);
            expect(res.Success).toBe(true);
            const reportParam = params.Params.find((p) => p.Name === 'CapabilitiesReport');
            expect(reportParam?.Value).toMatchObject({
                User: { Email: 'alice@northstar.example' },
                UserPolicy: {
                    EmailChannelMode: 'DraftOnly',
                    CalendarChannelMode: 'ProposeWithApproval',
                },
                AgentUtilityMailbox: {
                    Address: 'maya-alice@northstar.example',
                },
                ExternalSchedulingConnectors: {
                    HubSpotMeetingsAvailable: true,
                    CalendlyAvailable: false,
                },
            });
        });
    });

    describe('GetMyCalendarAndAvailabilityAction — MS Graph, HubSpot Meetings API v3 & Calendly API v2', () => {
        it('queries GetEvents, GetFreeBusy, and FindMeetingTimes pinned strictly to contextUser.Email', async () => {
            mockProvidersList.push(buildProviderEntity());
            const mockGetEvents = vi.fn().mockResolvedValue({
                Success: true,
                Events: [{ ExternalSystemRecordID: 'evt-1', Subject: 'Exec Staff Meeting', Attendees: [] }],
            });
            const mockGetFreeBusy = vi.fn().mockResolvedValue({
                Success: true,
                Schedules: [{ ScheduleID: 'alice@northstar.example', Slots: [] }],
            });
            const mockFindMeetingTimes = vi.fn().mockResolvedValue({
                Success: true,
                Suggestions: [{ StartTime: new Date('2026-10-20T15:00:00Z'), EndTime: new Date('2026-10-20T15:30:00Z'), Confidence: 100, AttendeeAvailability: [] }],
            });

            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: true,
                }),
                GetEvents: mockGetEvents,
                GetFreeBusy: mockGetFreeBusy,
                FindMeetingTimes: mockFindMeetingTimes,
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy());

            const action = new GetMyCalendarAndAvailabilityAction();

            // 1. GetEvents
            const eventsRes = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [{ Name: 'Operation', Value: 'GetEvents', Type: 'Input' }],
            } as unknown as RunActionParams);
            expect(eventsRes.Success).toBe(true);
            expect(mockGetEvents).toHaveBeenCalledWith(
                expect.objectContaining({ Identifier: 'alice@northstar.example' })
            );

            // 2. GetFreeBusy
            const fbRes = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'GetFreeBusy', Type: 'Input' },
                    { Name: 'AttendeeEmails', Value: 'bob@northstar.example', Type: 'Input' },
                ],
            } as unknown as RunActionParams);
            expect(fbRes.Success).toBe(true);
            expect(mockGetFreeBusy).toHaveBeenCalledWith(
                expect.objectContaining({
                    Identifier: 'alice@northstar.example',
                    Schedules: ['alice@northstar.example', 'bob@northstar.example'],
                })
            );

            // 3. FindMeetingTimes
            const findRes = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'FindMeetingTimes', Type: 'Input' },
                    { Name: 'AttendeeEmails', Value: 'bob@northstar.example', Type: 'Input' },
                    { Name: 'DurationMinutes', Value: 45, Type: 'Input' },
                ],
            } as unknown as RunActionParams);
            expect(findRes.Success).toBe(true);
            expect(mockFindMeetingTimes).toHaveBeenCalledWith(
                expect.objectContaining({
                    Identifier: 'alice@northstar.example',
                    DurationMinutes: 45,
                })
            );
        });

        it('queries HubSpot Meetings API v3 and Calendly API v2 for external scheduling availability and enforces Calendly identity lock', async () => {
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy());

            const mockFetch = vi.fn().mockImplementation(async (url: string) => {
                if (url.includes('api.hubapi.com/scheduler/v3/meetings/meeting-links/book/availability-page')) {
                    return {
                        ok: true,
                        json: async () => ({
                            linkAvailability: {
                                linkAvailabilityByDuration: {
                                    '1800000': {
                                        availabilities: [
                                            { startMillisUtc: 1792508400000, endMillisUtc: 1792510200000 },
                                        ],
                                    },
                                },
                            },
                        }),
                    };
                }
                if (url.includes('api.hubapi.com/scheduler/v3/meetings/meeting-links')) {
                    return {
                        ok: true,
                        json: async () => ({
                            results: [
                                {
                                    slug: 'alice-30min',
                                    name: '30 Minute Executive Sync',
                                    link: 'https://meetings.hubspot.com/alice/30min',
                                },
                            ],
                        }),
                    };
                }
                if (url.includes('api.calendly.com/users/me')) {
                    return {
                        ok: true,
                        json: async () => ({
                            resource: {
                                uri: 'https://api.calendly.com/users/U1',
                                email: 'alice@northstar.example',
                                name: 'Alice Executive',
                            },
                        }),
                    };
                }
                if (url.includes('api.calendly.com/event_types')) {
                    return {
                        ok: true,
                        json: async () => ({
                            collection: [
                                {
                                    uri: 'https://api.calendly.com/event_types/ET1',
                                    name: 'Calendly Coffee Chat',
                                    scheduling_url: 'https://calendly.com/alice/coffee',
                                    duration: 30,
                                },
                            ],
                        }),
                    };
                }
                if (url.includes('api.calendly.com/event_type_available_times')) {
                    return {
                        ok: true,
                        json: async () => ({
                            collection: [
                                {
                                    start_time: '2026-10-22T16:00:00Z',
                                    scheduling_url: 'https://calendly.com/alice/coffee/2026-10-22T16:00:00Z',
                                },
                            ],
                        }),
                    };
                }
                return { ok: false, status: 404 };
            });
            globalThis.fetch = mockFetch as unknown as typeof fetch;

            const action = new GetMyCalendarAndAvailabilityAction();
            const params: RunActionParams = {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'CheckExternalSchedulingAvailability', Type: 'Input' },
                    { Name: 'HubSpotAccessToken', Value: 'hs-pat-123', Type: 'Input' },
                    { Name: 'CalendlyAccessToken', Value: 'cal-pat-123', Type: 'Input' },
                ],
            } as unknown as RunActionParams;

            const res = await action['InternalRunAction'](params);
            expect(res.Success).toBe(true);
            const slots = params.Params.find((p) => p.Name === 'ExternalAvailabilitySlots')?.Value as Array<{
                Source: string;
            }>;
            expect(slots).toHaveLength(2);
            expect(slots.map((s) => s.Source)).toEqual(['HubSpot', 'Calendly']);
        });
    });

    describe('ManageMyCalendarEventAction — ProposeWithApproval vs Autonomous', () => {
        it('executes DryRun and creates an AIAgentRequest approval when CalendarChannelMode is ProposeWithApproval', async () => {
            mockProvidersList.push(buildProviderEntity());
            const mockCreateCalendarEvent = vi.fn().mockResolvedValue({
                Success: true,
                DryRun: true,
                Event: {
                    ExternalSystemRecordID: 'DRY_RUN_EVENT_ID',
                    Subject: 'Board Prep Review',
                },
            });
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: true,
                }),
                CreateCalendarEvent: mockCreateCalendarEvent,
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ CalendarChannelMode: 'ProposeWithApproval' })
            );

            const action = new ManageMyCalendarEventAction();
            const params: RunActionParams = {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'Create', Type: 'Input' },
                    { Name: 'Subject', Value: 'Board Prep Review', Type: 'Input' },
                    { Name: 'StartTime', Value: '2026-10-23T14:00:00Z', Type: 'Input' },
                    { Name: 'EndTime', Value: '2026-10-23T14:30:00Z', Type: 'Input' },
                    { Name: 'AttendeeEmails', Value: 'bob@northstar.example', Type: 'Input' },
                ],
            } as unknown as RunActionParams;

            const res = await action['InternalRunAction'](params);
            expect(res.Success).toBe(true);
            expect(res.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(mockCreateCalendarEvent).toHaveBeenCalledWith(
                expect.objectContaining({
                    Identifier: 'alice@northstar.example',
                    DryRun: true,
                })
            );
            const approvalId = params.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value;
            expect(approvalId).toBe('approval-req-123');
            // The Approval request type comes from the AI engine cache by name, never a hardcoded id.
            expect(savedApprovalRequests[0]?.RequestTypeID).toBe('approval-type-id');
        });

        it('executes live CreateCalendarEvent when CalendarChannelMode is Autonomous', async () => {
            mockProvidersList.push(buildProviderEntity());
            const mockCreateCalendarEvent = vi.fn().mockResolvedValue({
                Success: true,
                Event: {
                    ExternalSystemRecordID: 'live-evt-1',
                    Subject: 'Autonomous Sync',
                },
                OnlineMeetingUrl: 'https://teams.microsoft.com/l/meetup-join/999',
            });
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: true,
                }),
                CreateCalendarEvent: mockCreateCalendarEvent,
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ CalendarChannelMode: 'Autonomous' })
            );

            const action = new ManageMyCalendarEventAction();
            const params: RunActionParams = {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'Create', Type: 'Input' },
                    { Name: 'Subject', Value: 'Autonomous Sync', Type: 'Input' },
                    { Name: 'StartTime', Value: '2026-10-23T14:00:00Z', Type: 'Input' },
                    { Name: 'EndTime', Value: '2026-10-23T14:30:00Z', Type: 'Input' },
                ],
            } as unknown as RunActionParams;

            const res = await action['InternalRunAction'](params);
            expect(res.Success).toBe(true);
            expect(res.ResultCode).toBe('SUCCESS');
            expect(mockCreateCalendarEvent).toHaveBeenCalledWith(
                expect.objectContaining({
                    Identifier: 'alice@northstar.example',
                    DryRun: false,
                })
            );
        });
    });

    describe('ManageMyEmailInboxAction — DraftOnly & UtilityMailbox Routing', () => {
        it('allows CreateDraft under DraftOnly and blocks direct Reply sending', async () => {
            mockProvidersList.push(buildProviderEntity());
            const mockCreateDraft = vi.fn().mockResolvedValue({
                Success: true,
                DraftID: 'draft-777',
            });
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: true,
                }),
                CreateDraft: mockCreateDraft,
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ EmailChannelMode: 'DraftOnly' })
            );

            const action = new ManageMyEmailInboxAction();
            const draftRes = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'CreateDraft', Type: 'Input' },
                    { Name: 'To', Value: 'board@northstar.example', Type: 'Input' },
                    { Name: 'Subject', Value: 'Q4 Packet', Type: 'Input' },
                    { Name: 'Body', Value: 'Attached is the Q4 summary.', Type: 'Input' },
                ],
            } as unknown as RunActionParams);
            expect(draftRes.Success).toBe(true);
            expect(mockCreateDraft).toHaveBeenCalled();

            const replyRes = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'Reply', Type: 'Input' },
                    { Name: 'MessageID', Value: 'msg-1', Type: 'Input' },
                    { Name: 'Body', Value: 'Approved.', Type: 'Input' },
                ],
            } as unknown as RunActionParams);
            expect(replyRes.Success).toBe(false);
            expect(replyRes.ResultCode).toBe('POLICY_DENIED');
        });

        it('routes email operations through the dedicated agent utility inbox when EnterpriseScopeMode is UtilityMailboxesOnly', async () => {
            mockProvidersList.push(
                buildProviderEntity({ EnterpriseScopeMode: 'UtilityMailboxesOnly' })
            );
            const mockGetMessages = vi.fn().mockResolvedValue({
                Success: true,
                Messages: [{ ExternalSystemRecordID: 'm-1', Subject: 'Update from Finance' }],
            });
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                GetMessages: mockGetMessages,
            });
            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: 'bridge-1',
                        IdentityValue: 'maya-alice@northstar.example',
                        DisplayName: 'Maya (CoS for Alice)',
                    },
                ],
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                buildPolicy({ EmailChannelMode: 'SendAsAgent' })
            );

            const action = new ManageMyEmailInboxAction();
            const params: RunActionParams = {
                ContextUser: aliceUser,
                Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
            } as unknown as RunActionParams;

            const res = await action['InternalRunAction'](params);
            expect(res.Success).toBe(true);
            expect(mockGetMessages).toHaveBeenCalledWith(
                expect.objectContaining({
                    Identifier: 'maya-alice@northstar.example',
                })
            );
        });
    });

    describe('ManageMyEmailInboxAction — provider choice skips providers this server cannot load', () => {
        it('falls through to the next active provider when the preferred one has no loaded class', async () => {
            // Gmail is Active in metadata and preferred, but its provider package is not loaded here;
            // SendGrid is. The draft must land in SendGrid, not fail with NO_EMAIL_PROVIDER.
            mockProvidersList.push(buildProviderEntity({ Name: 'Gmail' }), buildProviderEntity({ Name: 'SendGrid', SupportsCalendar: false }));
            const mockCreateDraft = vi.fn().mockResolvedValue({ Success: true, DraftID: 'draft-1' });
            mockGetProvider.mockImplementation((name: string) => {
                if (name === 'Gmail') throw new Error('Provider Gmail not found.');
                return {
                    supportsOperation: () => true,
                    VerifyMailboxAccess: vi.fn().mockResolvedValue({ Success: true, Identifier: 'alice@northstar.example', CanReadMail: true, CanReadCalendar: true }),
                    CreateDraft: mockCreateDraft,
                };
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'DraftOnly' }));

            const res = await new ManageMyEmailInboxAction()['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'CreateDraft', Type: 'Input' },
                    { Name: 'To', Value: 'alex.morgan@northstar.example', Type: 'Input' },
                    { Name: 'Subject', Value: 'Q4', Type: 'Input' },
                    { Name: 'Body', Value: 'On track.', Type: 'Input' },
                ],
            } as unknown as RunActionParams);

            expect(res.ResultCode).toBe('SUCCESS');
            expect(mockCreateDraft).toHaveBeenCalledTimes(1);
            expect(mockGetProvider).toHaveBeenCalledWith('Gmail');
            expect(mockGetProvider).toHaveBeenCalledWith('SendGrid');
        });

        it('reports NO_EMAIL_PROVIDER only when no active provider can be loaded at all', async () => {
            mockProvidersList.push(buildProviderEntity({ Name: 'Gmail' }));
            mockGetProvider.mockImplementation(() => { throw new Error('Provider Gmail not found.'); });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'DraftOnly' }));

            const res = await new ManageMyEmailInboxAction()['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [{ Name: 'Operation', Value: 'CreateDraft', Type: 'Input' }, { Name: 'To', Value: 'a@b.io', Type: 'Input' }],
            } as unknown as RunActionParams);

            expect(res.ResultCode).toBe('NO_EMAIL_PROVIDER');
            expect(res.Message).toContain('Gmail');
        });
    });

    describe('ManageMyEmailInboxAction — approval comes before transport', () => {
        function sendParams(extra: Array<{ Name: string; Value: unknown }> = [], operation = 'Send'): RunActionParams {
            return {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: operation, Type: 'Input' },
                    { Name: 'To', Value: 'alex.morgan@northstar.example', Type: 'Input' },
                    { Name: 'Subject', Value: 'Q4 OKR status', Type: 'Input' },
                    { Name: 'Body', Value: 'Launch Revised Platform is on track.', Type: 'Input' },
                    ...extra.map((e) => ({ ...e, Type: 'Input' })),
                ],
            } as unknown as RunActionParams;
        }

        function allowingProvider(send = vi.fn().mockResolvedValue({ Success: true, Error: '' })) {
            mockProvidersList.push(buildProviderEntity());
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({ Success: true, Identifier: 'alice@northstar.example', CanReadMail: true, CanReadCalendar: true }),
                SendSingleMessage: send,
            });
            return send;
        }

        it('queues the approval for a new email even when no mail provider exists, so the user can approve before delivery is possible', async () => {
            // No providers at all: this is a tenant with the mailbox blocked, or nothing configured yet.
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true }));

            const res = await new ManageMyEmailInboxAction()['InternalRunAction'](sendParams());

            expect(res.Success).toBe(true);
            expect(res.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(savedApprovalRequests.length).toBe(1);
            expect(mockGetProvider).not.toHaveBeenCalled();
        });

        it("accepts the prompt's older operation names (SendEmail, ReplyToMessage, ForwardMessage)", async () => {
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true }));

            const res = await new ManageMyEmailInboxAction()['InternalRunAction'](sendParams([], 'SendEmail'));

            expect(res.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(savedApprovalRequests.length).toBe(1);
        });

        it('sends through the provider once the approved request ID comes back, and does not queue a second approval', async () => {
            const send = allowingProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true }));
            const emailBinding = BuildApprovalBindingRecord({
                Channel: 'Email',
                Operation: 'Send',
                TargetMailbox: 'alice@northstar.example',
                To: 'alex.morgan@northstar.example',
                CCRecipients: [],
                Subject: 'Q4 OKR status',
                Body: 'Launch Revised Platform is on track.',
                IsHTML: false,
                MessageID: '',
            });
            const approvedRow = {
                ID: 'approval-req-123',
                AgentID: 'agent-cos-id',
                RequestForUserID: aliceUser.ID,
                Status: 'Approved',
                Request: `Approve outbound email\n\n${FormatApprovalBindingTag(emailBinding.Digest)}`,
                Comments: JSON.stringify({ ApprovalBinding: emailBinding }),
                ResponseData: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [approvedRow] });

            const res = await new ManageMyEmailInboxAction()['InternalRunAction'](
                sendParams([{ Name: 'ConfirmedApprovalRequestID', Value: 'approval-req-123' }])
            );

            expect(res.Success).toBe(true);
            expect(res.ResultCode).toBe('SUCCESS');
            expect(savedApprovalRequests.length).toBe(0);
            expect(send).toHaveBeenCalledTimes(1);
            expect(send.mock.calls[0][0]).toEqual(expect.objectContaining({ To: 'alex.morgan@northstar.example', Subject: 'Q4 OKR status', From: 'alice@northstar.example' }));
        });

        it('after approval, a missing provider fails at delivery time with a plain reason', async () => {
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true }));
            const emailBinding = BuildApprovalBindingRecord({
                Channel: 'Email',
                Operation: 'Send',
                TargetMailbox: 'alice@northstar.example',
                To: 'alex.morgan@northstar.example',
                CCRecipients: [],
                Subject: 'Q4 OKR status',
                Body: 'Launch Revised Platform is on track.',
                IsHTML: false,
                MessageID: '',
            });
            const approvedRow = {
                ID: 'approval-req-123',
                AgentID: 'agent-cos-id',
                RequestForUserID: aliceUser.ID,
                Status: 'Approved',
                Request: `Approve outbound email\n\n${FormatApprovalBindingTag(emailBinding.Digest)}`,
                Comments: JSON.stringify({ ApprovalBinding: emailBinding }),
                ResponseData: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            };
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [approvedRow] });

            const res = await new ManageMyEmailInboxAction()['InternalRunAction'](
                sendParams([{ Name: 'ConfirmedApprovalRequestID', Value: 'approval-req-123' }])
            );

            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('NO_EMAIL_PROVIDER');
            expect(savedApprovalRequests.length).toBe(0);
        });

        it('sends without an approval when the policy allows sending and the approval flag is off', async () => {
            const send = allowingProvider();
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: false }));

            const res = await new ManageMyEmailInboxAction()['InternalRunAction'](sendParams());

            expect(res.ResultCode).toBe('SUCCESS');
            expect(savedApprovalRequests.length).toBe(0);
            expect(send).toHaveBeenCalledTimes(1);
        });

        it('rejects an unrecognised operation instead of silently treating it as a read', async () => {
            // An agent typo like 'SendMail' used to fall through to ListMessages and report success.
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'SendAsUser', RequireApprovalForExternalComms: true }));

            const res = await new ManageMyEmailInboxAction()['InternalRunAction'](sendParams([], 'SendMail'));

            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('INVALID_OPERATION');
            expect(res.Message).toContain('SendMail');
            expect(savedApprovalRequests.length).toBe(0);
            expect(mockGetProvider).not.toHaveBeenCalled();
        });

        it('still refuses to send under DraftOnly, before any approval is considered', async () => {
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'DraftOnly', RequireApprovalForExternalComms: true }));

            const res = await new ManageMyEmailInboxAction()['InternalRunAction'](sendParams());

            expect(res.ResultCode).toBe('POLICY_DENIED');
            expect(savedApprovalRequests.length).toBe(0);
        });
    });

    describe('ManageMyEmailInboxAction — Folder Filtering & ListFolders', () => {
        it('passes IncludeFolders and ExcludeFolders (array, JSON string, and CSV) to provider.GetMessages', async () => {
            mockProvidersList.push(buildProviderEntity());
            const mockGetMessages = vi.fn().mockResolvedValue({
                Success: true,
                Messages: [
                    {
                        ExternalSystemRecordID: 'm-inbox-1',
                        Subject: 'Board Update',
                        FolderID: 'folder-inbox',
                        FolderName: 'Inbox',
                    },
                ],
                AppliedFilters: {
                    ReceivedAfter: false,
                    ReceivedBefore: false,
                    UnreadOnly: false,
                    IncludeFolders: true,
                    ExcludeFolders: true,
                },
            });
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: true,
                }),
                GetMessages: mockGetMessages,
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'ReadOnly' }));

            const action = new ManageMyEmailInboxAction();

            // 1. Array input
            const arrayRes = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'ListMessages', Type: 'Input' },
                    { Name: 'IncludeFolders', Value: ['Inbox'], Type: 'Input' },
                    { Name: 'ExcludeFolders', Value: ['GitHub', 'Deleted Items'], Type: 'Input' },
                ],
            } as unknown as RunActionParams);
            expect(arrayRes.Success).toBe(true);
            expect(mockGetMessages).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    Identifier: 'alice@northstar.example',
                    IncludeFolders: ['Inbox'],
                    ExcludeFolders: ['GitHub', 'Deleted Items'],
                })
            );

            // 2. CSV string input
            const csvRes = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'ListMessages', Type: 'Input' },
                    { Name: 'IncludeFolders', Value: 'Inbox, Important', Type: 'Input' },
                    { Name: 'ExcludeFolders', Value: '["GitHub", "Junk Email"]', Type: 'Input' },
                ],
            } as unknown as RunActionParams);
            expect(csvRes.Success).toBe(true);
            expect(mockGetMessages).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    IncludeFolders: ['Inbox', 'Important'],
                    ExcludeFolders: ['GitHub', 'Junk Email'],
                })
            );
        });

        it('executes ListFolders under ReadOnly policy, forwards ParentFolderID, and outputs Folders', async () => {
            mockProvidersList.push(buildProviderEntity());
            const mockListFolders = vi.fn().mockResolvedValue({
                Success: true,
                Folders: [
                    { ID: 'f-gh', Name: 'GitHub', ParentFolderID: 'f-inbox', IsSystemFolder: false },
                    { ID: 'f-vip', Name: 'VIP', ParentFolderID: 'f-inbox', IsSystemFolder: false },
                ],
            });
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: true,
                }),
                ListFolders: mockListFolders,
            });
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'ReadOnly' }));

            const action = new ManageMyEmailInboxAction();
            const params: RunActionParams = {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'Operation', Value: 'ListFolders', Type: 'Input' },
                    { Name: 'ParentFolderID', Value: 'inbox', Type: 'Input' },
                ],
            } as unknown as RunActionParams;

            const res = await action['InternalRunAction'](params);
            expect(res.Success).toBe(true);
            expect(res.ResultCode).toBe('SUCCESS');
            expect(mockListFolders).toHaveBeenCalledWith({
                ParentFolderID: 'inbox',
                ContextData: { Email: 'alice@northstar.example' },
            });
            expect(params.Params.find((p) => p.Name === 'Folders')?.Value).toHaveLength(2);
            expect(params.Params.find((p) => p.Name === 'TargetMailbox')?.Value).toBe('alice@northstar.example');
        });

        it('blocks ListFolders when EmailChannelMode is Disabled', async () => {
            AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'Disabled' }));

            const action = new ManageMyEmailInboxAction();
            const res = await action['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [{ Name: 'Operation', Value: 'ListFolders', Type: 'Input' }],
            } as unknown as RunActionParams);

            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('POLICY_DENIED');
        });
    });

    describe('Derived Agent Policy Inheritance & Local JSON Mock Provider Integration', () => {
        let tempDir: string;

        beforeEach(() => {
            tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-core-actions-mock-comm-'));
            process.env[MJ_MOCK_COMM_DIR_ENV] = tempDir;
            mockGetProvider.mockImplementation((name: string) => {
                if (name === 'Local JSON Mock') {
                    return new LocalJsonCommunicationProvider();
                }
                throw new Error(`Provider ${name} not found.`);
            });
        });

        afterEach(() => {
            delete process.env[MJ_MOCK_COMM_DIR_ENV];
            fs.rmSync(tempDir, { recursive: true, force: true });
        });

        it('reads auto-seeded calendar events and free/busy slots via Local JSON Mock as derived agent Pepper and attributes approvals to Pepper.ID', async () => {
            const pepperPolicy = Object.assign(
                buildPolicy({
                    EmailChannelMode: 'DraftOnly',
                    CalendarChannelMode: 'ProposeWithApproval',
                }),
                { ID: 'policy-pepper-1', AgentID: 'agent-pepper-id' }
            );
            AgentUserPolicyEngine.Instance.SetCachedPolicy(pepperPolicy);

            // 1. Preflight reports Local JSON Mock as active even when DB provider list is empty
            const verifyParams: RunActionParams = {
                ContextUser: aliceUser,
                Params: [{ Name: 'AgentID', Value: 'agent-pepper-id', Type: 'Input' }],
            } as RunActionParams;
            const verifyRes = await new VerifyMyCommunicationCapabilitiesAction()['InternalRunAction'](verifyParams);
            expect(verifyRes.Success).toBe(true);
            const report = verifyParams.Params.find((p) => p.Name === 'CapabilitiesReport')?.Value as {
                EnterpriseProviders: Array<{ ProviderName: string; CalendarGate: { Allowed: boolean } | null }>;
            };
            expect(report.EnterpriseProviders.some((p) => p.ProviderName === 'Local JSON Mock' && p.CalendarGate?.Allowed)).toBe(true);

            // 2. Read calendar events + free/busy from auto-seeded JSON file
            const windowStart = new Date(Date.now() - 24 * 3_600_000).toISOString();
            const windowEnd = new Date(Date.now() + 72 * 3_600_000).toISOString();
            const getEventsParams: RunActionParams = {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'AgentID', Value: 'agent-pepper-id', Type: 'Input' },
                    { Name: 'Operation', Value: 'GetEvents', Type: 'Input' },
                    { Name: 'StartDateTime', Value: windowStart, Type: 'Input' },
                    { Name: 'EndDateTime', Value: windowEnd, Type: 'Input' },
                ],
            } as RunActionParams;
            const eventsRes = await new GetMyCalendarAndAvailabilityAction()['InternalRunAction'](getEventsParams);
            expect(eventsRes.Success).toBe(true);
            const events = getEventsParams.Params.find((p) => p.Name === 'Events')?.Value as Array<{ Subject: string }>;
            expect(events).toHaveLength(4);

            const fbParams: RunActionParams = {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'AgentID', Value: 'agent-pepper-id', Type: 'Input' },
                    { Name: 'Operation', Value: 'GetFreeBusy', Type: 'Input' },
                    { Name: 'StartDateTime', Value: windowStart, Type: 'Input' },
                    { Name: 'EndDateTime', Value: windowEnd, Type: 'Input' },
                ],
            } as RunActionParams;
            const fbRes = await new GetMyCalendarAndAvailabilityAction()['InternalRunAction'](fbParams);
            expect(fbRes.Success).toBe(true);
            const schedules = fbParams.Params.find((p) => p.Name === 'Schedules')?.Value as Array<{
                ScheduleID: string;
                Slots: Array<{ Subject?: string }>;
            }>;
            expect(schedules[0].ScheduleID).toBe('alice@northstar.example');
            expect(schedules[0].Slots.length).toBeGreaterThanOrEqual(4);

            // 3. Propose calendar invite -> queues approval request attributed specifically to Pepper.ID
            const createParams: RunActionParams = {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'AgentID', Value: 'agent-pepper-id', Type: 'Input' },
                    { Name: 'Operation', Value: 'Create', Type: 'Input' },
                    { Name: 'Subject', Value: 'Rescheduled Renewal Sync', Type: 'Input' },
                    { Name: 'StartTime', Value: '2026-12-02T15:30:00.000Z', Type: 'Input' },
                    { Name: 'EndTime', Value: '2026-12-02T16:00:00.000Z', Type: 'Input' },
                ],
            } as RunActionParams;
            const createRes = await new ManageMyCalendarEventAction()['InternalRunAction'](createParams);
            expect(createRes.Success).toBe(true);
            expect(createRes.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(savedApprovalRequests).toHaveLength(1);
            expect(savedApprovalRequests[0].AgentID).toBe('agent-pepper-id');
        });

        it('enforces ancestor Chief of Staff policy ceiling on derived Pepper and writes DraftOnly drafts to JSON file', async () => {
            // Ancestor CoS caps EmailChannelMode at DraftOnly; derived Pepper attempts SendAsUser
            const cosCeiling = Object.assign(
                buildPolicy({ EmailChannelMode: 'DraftOnly', CalendarChannelMode: 'ProposeWithApproval' }),
                { ID: 'policy-cos-ceiling', AgentID: 'agent-cos-id' }
            );
            const pepperWider = Object.assign(
                buildPolicy({
                    EmailChannelMode: 'SendAsUser',
                    CalendarChannelMode: 'Autonomous',
                    RequireApprovalForExternalComms: false,
                }),
                { ID: 'policy-pepper-wide', AgentID: 'agent-pepper-id' }
            );
            AgentUserPolicyEngine.Instance.SetCachedPolicy(cosCeiling);
            AgentUserPolicyEngine.Instance.SetCachedPolicy(pepperWider);

            // Send is DENIED because ancestor CoS enforces DraftOnly ceiling
            const sendRes = await new ManageMyEmailInboxAction()['InternalRunAction']({
                ContextUser: aliceUser,
                Params: [
                    { Name: 'AgentID', Value: 'agent-pepper-id', Type: 'Input' },
                    { Name: 'Operation', Value: 'Send', Type: 'Input' },
                    { Name: 'To', Value: 'board@northstar.example', Type: 'Input' },
                    { Name: 'Subject', Value: 'Bypass attempt', Type: 'Input' },
                    { Name: 'Body', Value: 'Should be blocked by CoS ceiling', Type: 'Input' },
                ],
            } as RunActionParams);
            expect(sendRes.Success).toBe(false);
            expect(sendRes.ResultCode).toBe('POLICY_DENIED');

            // CreateDraft SUCCEEDS and writes directly into <tempDir>/alice@northstar.example.json
            const draftParams: RunActionParams = {
                ContextUser: aliceUser,
                Params: [
                    { Name: 'AgentID', Value: 'agent-pepper-id', Type: 'Input' },
                    { Name: 'Operation', Value: 'CreateDraft', Type: 'Input' },
                    { Name: 'To', Value: 'sarah.chen@northstar.example', Type: 'Input' },
                    { Name: 'Subject', Value: 'Q4 Board Deck Follow-Up', Type: 'Input' },
                    { Name: 'Body', Value: 'Drafted by Pepper under DraftOnly ceiling.', Type: 'Input' },
                ],
            } as RunActionParams;
            const draftRes = await new ManageMyEmailInboxAction()['InternalRunAction'](draftParams);
            expect(draftRes.Success).toBe(true);
            const draftId = draftParams.Params.find((p) => p.Name === 'DraftID')?.Value as string;
            expect(draftId).toBeTruthy();

            const rawFile = fs.readFileSync(path.join(tempDir, 'alice@northstar.example.json'), 'utf8');
            const parsed = JSON.parse(rawFile) as { Messages: Array<{ ID: string; Folder: string; Subject: string }> };
            expect(parsed.Messages.some((m) => m.ID === draftId && m.Folder === 'Drafts' && m.Subject === 'Q4 Board Deck Follow-Up')).toBe(true);
        });

        it('creates a server-bound MJ: AI Agent Requests row during active agent turns and returns its ApprovalRequestID for inline card attachment', async () => {
            AgentUserPolicyEngine.Instance.SetCachedPolicy(
                Object.assign(
                    buildPolicy({
                        EmailChannelMode: 'SendAsUser',
                        CalendarChannelMode: 'ProposeWithApproval',
                        RequireApprovalForExternalComms: true,
                    }),
                    { ID: 'policy-pepper-comm', AgentID: 'agent-pepper-id' }
                )
            );
            mockProvidersList.push(buildProviderEntity());
            mockGetProvider.mockReturnValue({
                supportsOperation: () => true,
                VerifyMailboxAccess: vi.fn().mockResolvedValue({
                    Success: true,
                    Identifier: 'alice@northstar.example',
                    CanReadMail: true,
                    CanReadCalendar: true,
                }),
                CreateCalendarEvent: vi.fn().mockResolvedValue({
                    Success: true,
                    DryRun: true,
                    Event: { ExternalSystemRecordID: 'DRY_RUN_EVT', Subject: 'Exec Review' },
                }),
            });

            // 1. Agent-context email Send -> persists server-bound pending request and returns its ApprovalRequestID
            const emailParams: RunActionParams = {
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-pepper-id' },
                Params: [
                    { Name: 'Operation', Value: 'Send', Type: 'Input' },
                    { Name: 'To', Value: 'alex.morgan@northstar.example', Type: 'Input' },
                    { Name: 'Subject', Value: 'Inline approval test', Type: 'Input' },
                    { Name: 'Body', Value: 'Body', Type: 'Input' },
                ],
            } as unknown as RunActionParams;
            const emailRes = await new ManageMyEmailInboxAction()['InternalRunAction'](emailParams);
            expect(emailRes.Success).toBe(true);
            expect(emailRes.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(emailRes.Message).toContain('inline approval card');
            expect(emailParams.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value).toBe('approval-req-123');
            expect(savedApprovalRequests).toHaveLength(1);

            // 2. Agent-context Calendar Create -> dry-run preview persists server-bound pending request and returns ApprovalRequestID
            const calParams: RunActionParams = {
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-pepper-id' },
                Params: [
                    { Name: 'Operation', Value: 'Create', Type: 'Input' },
                    { Name: 'Subject', Value: 'Exec Review', Type: 'Input' },
                    { Name: 'StartTime', Value: '2026-12-08T15:00:00Z', Type: 'Input' },
                    { Name: 'EndTime', Value: '2026-12-08T15:30:00Z', Type: 'Input' },
                ],
            } as unknown as RunActionParams;
            const calRes = await new ManageMyCalendarEventAction()['InternalRunAction'](calParams);
            expect(calRes.Success).toBe(true);
            expect(calRes.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(calRes.Message).toContain('inline approval card');
            expect(calParams.Params.find((p) => p.Name === 'EventPreview')?.Value).toBeTruthy();
            expect(calParams.Params.find((p) => p.Name === 'ApprovalRequestID')?.Value).toBe('approval-req-123');
            expect(savedApprovalRequests).toHaveLength(2);
        });
    });
});
