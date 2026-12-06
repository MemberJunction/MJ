import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import type {
    MJAIAgentUserPolicyEntity,
    MJCommunicationProviderEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';

const { mockGetProvider, mockProvidersList, mockRunViewFn, mockGetEntityObjectFn } = vi.hoisted(() => ({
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
            static FromMetadataProvider() {
                return { RunView: mockRunViewFn };
            }
        },
        Metadata: class {
            GetEntityObject = mockGetEntityObjectFn;
        },
        WellKnownUserSource: {
            Instance: {
                GetSystemUser: vi.fn().mockResolvedValue({
                    ID: 'system-user-id',
                    Name: 'System',
                    Email: 'system@mj.local',
                }),
            },
        },
    };
});

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Instance: {
            GetSystemUser: () => ({ ID: 'system-user-id', Name: 'System', Email: 'system@mj.local' }),
        },
    },
}));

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
    DefaultUserDelegatedOAuthTokenResolver,
    type IUserDelegatedOAuthTokenResolver,
} from '../custom/ai/user-delegated-oauth-resolver';

const aliceUser = {
    ID: 'user-alice-1',
    Name: 'Alice Executive',
    Email: 'alice@contoso.com',
    IsActive: true,
} as UserInfo;

function buildUtilityOnlyProviderEntity(name: 'Microsoft Graph' | 'Gmail' = 'Microsoft Graph'): MJCommunicationProviderEntity {
    return {
        ID: `prov-${name}`,
        Name: name,
        Status: 'Active',
        SupportsCalendar: true,
        SupportsFreeBusy: true,
        EnterpriseScopeMode: 'UtilityMailboxesOnly',
        AllowedEmailDomains: 'contoso.com',
    } as unknown as MJCommunicationProviderEntity;
}

function buildPolicy(
    overrides: Partial<{
        EmailChannelMode: MJAIAgentUserPolicyEntity['EmailChannelMode'];
        CalendarChannelMode: MJAIAgentUserPolicyEntity['CalendarChannelMode'];
    }> = {}
): MJAIAgentUserPolicyEntity {
    return {
        ID: 'policy-alice-1',
        AgentID: 'agent-cos-id',
        UserID: 'user-alice-1',
        Status: 'Active',
        EmailChannelMode: 'DraftOnly',
        CalendarChannelMode: 'ProposeWithApproval',
        PhoneChannelMode: 'Disabled',
        MessagingChannelMode: 'Enabled',
        RequireApprovalForExternalComms: true,
        ...overrides,
    } as unknown as MJAIAgentUserPolicyEntity;
}

describe('Chief of Staff User-Token-First Delegated OAuth Execution', () => {
    const mockProviderInstance = {
        supportsOperation: vi.fn(() => true),
        VerifyMailboxAccess: vi.fn(),
        GetMessages: vi.fn(),
        CreateDraft: vi.fn(),
        SendSingleMessage: vi.fn(),
        GetEvents: vi.fn(),
        CreateCalendarEvent: vi.fn(),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        AgentUserPolicyEngine.Instance.ClearCache();
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = null;
        mockProvidersList.length = 0;
        mockProvidersList.push(buildUtilityOnlyProviderEntity('Microsoft Graph'));
        mockGetProvider.mockReturnValue(mockProviderInstance);

        mockProviderInstance.supportsOperation.mockReturnValue(true);
        mockProviderInstance.VerifyMailboxAccess.mockResolvedValue({
            Success: true,
            Identifier: 'alice@contoso.com',
            CanReadMail: true,
            CanReadCalendar: true,
        });
        mockProviderInstance.GetMessages.mockResolvedValue({
            Success: true,
            Messages: [{ Subject: 'Board Deck', From: 'cfo@contoso.com', To: 'alice@contoso.com', Body: 'Preview' }],
        });
        mockProviderInstance.CreateDraft.mockResolvedValue({ Success: true, DraftID: 'draft-delegated-1' });
        mockProviderInstance.GetEvents.mockResolvedValue({
            Success: true,
            Events: [{ ExternalSystemRecordID: 'evt-1', Subject: '1:1', StartTime: new Date(), EndTime: new Date(), Attendees: [], IsCancelled: false }],
        });
        mockProviderInstance.CreateCalendarEvent.mockResolvedValue({
            Success: true,
            DryRun: true,
            Event: { ExternalSystemRecordID: 'DRY_RUN_EVENT_ID', Subject: 'Board Sync' },
        });

        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [buildPolicy()] };
            }
            return { Success: true, Results: [] };
        });

        mockGetEntityObjectFn.mockResolvedValue({
            ID: 'approval-req-1',
            Save: vi.fn().mockResolvedValue(true),
        });
    });

    afterEach(() => {
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = null;
    });

    it('bypasses UtilityMailboxesOnly for the signed-in user when personal delegated OAuth token exists and passes token to provider', async () => {
        const resolver: IUserDelegatedOAuthTokenResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                ConnectedAccountID: 'acct-alice-m365',
                ExternalEmail: 'alice@contoso.com',
                AccessToken: 'alice-secret-delegated-token',
                ExpiresAt: new Date(Date.now() + 3600 * 1000),
            })),
        };
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = resolver;

        // 1. Capabilities check reports ALLOWED_USER_DELEGATED_OAUTH and NEVER leaks token
        const verifyAction = new VerifyMyCommunicationCapabilitiesAction();
        const verifyParams: RunActionParams = {
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Filters: [],
            Params: [],
        };
        const verifyRes = await verifyAction.Run(verifyParams);
        expect(verifyRes.Success).toBe(true);
        const report = verifyParams.Params.find((p) => p.Name === 'CapabilitiesReport')?.Value as {
            EnterpriseProviders: Array<{
                MailGate: { Allowed: boolean; ReasonCode: string; UsingDelegatedOAuth?: boolean };
                CalendarGate: { Allowed: boolean; ReasonCode: string };
            }>;
        };
        expect(report.EnterpriseProviders[0].MailGate.Allowed).toBe(true);
        expect(report.EnterpriseProviders[0].MailGate.ReasonCode).toBe('ALLOWED_USER_DELEGATED_OAUTH');
        expect(report.EnterpriseProviders[0].MailGate.UsingDelegatedOAuth).toBe(true);
        expect(report.EnterpriseProviders[0].CalendarGate.ReasonCode).toBe('ALLOWED_USER_DELEGATED_OAUTH');
        expect(JSON.stringify(report)).not.toContain('alice-secret-delegated-token');

        // 2. Email read & draft creation pass delegatedAccessToken to provider
        const emailAction = new ManageMyEmailInboxAction();
        const draftParams: RunActionParams = {
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'CreateDraft', Type: 'Input' },
                { Name: 'To', Value: 'board@contoso.com', Type: 'Input' },
                { Name: 'Subject', Value: 'Q4 Agenda', Type: 'Input' },
                { Name: 'Body', Value: 'Draft notes', Type: 'Input' },
            ],
        };
        const draftRes = await emailAction.Run(draftParams);
        expect(draftRes.Success).toBe(true);
        expect(mockProviderInstance.CreateDraft).toHaveBeenCalledWith(
            expect.objectContaining({ ContextData: { Email: 'alice@contoso.com' } }),
            expect.objectContaining({
                delegatedAccessToken: 'alice-secret-delegated-token',
                accessToken: 'alice-secret-delegated-token',
                disableEnvironmentFallback: true,
            })
        );

        // 3. Calendar read passes delegatedAccessToken
        const calReadAction = new GetMyCalendarAndAvailabilityAction();
        const calReadRes = await calReadAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'GetEvents', Type: 'Input' }],
        });
        expect(calReadRes.Success).toBe(true);
        expect(mockProviderInstance.GetEvents).toHaveBeenCalledWith(
            expect.objectContaining({ Identifier: 'alice@contoso.com' }),
            expect.objectContaining({ delegatedAccessToken: 'alice-secret-delegated-token' })
        );
    });

    it('still strictly enforces DraftOnly email policy and ProposeWithApproval calendar policy under delegated OAuth', async () => {
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                ConnectedAccountID: 'acct-alice-m365',
                ExternalEmail: 'alice@contoso.com',
                AccessToken: 'alice-secret-delegated-token',
                ExpiresAt: new Date(Date.now() + 3600 * 1000),
            })),
        };

        // EmailChannelMode='DraftOnly' MUST still deny Send
        const emailAction = new ManageMyEmailInboxAction();
        const sendRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'Send', Type: 'Input' },
                { Name: 'To', Value: 'external@partner.com', Type: 'Input' },
                { Name: 'Subject', Value: 'Direct send', Type: 'Input' },
                { Name: 'Body', Value: 'Should be blocked', Type: 'Input' },
            ],
        });
        expect(sendRes.Success).toBe(false);
        expect(sendRes.ResultCode).toBe('POLICY_DENIED');
        expect(mockProviderInstance.SendSingleMessage).not.toHaveBeenCalled();

        // CalendarChannelMode='ProposeWithApproval' MUST still queue approval with DryRun=true
        const calWriteAction = new ManageMyCalendarEventAction();
        const createRes = await calWriteAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'Create', Type: 'Input' },
                { Name: 'Subject', Value: 'Board Sync', Type: 'Input' },
                { Name: 'StartTime', Value: '2026-12-07T15:00:00Z', Type: 'Input' },
                { Name: 'EndTime', Value: '2026-12-07T15:30:00Z', Type: 'Input' },
            ],
        });
        expect(createRes.Success).toBe(true);
        expect(createRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(mockProviderInstance.CreateCalendarEvent).toHaveBeenCalledWith(
            expect.objectContaining({ DryRun: true }),
            expect.objectContaining({ delegatedAccessToken: 'alice-secret-delegated-token' })
        );
    });

    it('falls back cleanly to UTILITY_MAILBOXES_ONLY when user has no connected delegated account', async () => {
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => null),
        };

        const emailAction = new ManageMyEmailInboxAction();
        const res = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('UTILITY_MAILBOXES_ONLY');
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();
    });

    it('DefaultUserDelegatedOAuthTokenResolver transparently refreshes near-expiry tokens and persists them', async () => {
        const origId = process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
        const origSecret = process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];
        process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = 'm365-client';
        process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = 'm365-secret';

        try {
            const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
            const account = {
                ID: 'acct-1',
                UserID: aliceUser.ID,
                Provider: 'Microsoft 365',
                ExternalEmail: 'alice@contoso.com',
                Status: 'Connected',
                ExpiresAt: new Date(nowMs + 30 * 1000), // 30s remaining -> within 2-min refresh buffer
                LastRefreshedAt: null,
                LastError: null,
                GrantedScopes: 'Mail.ReadWrite',
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountEntity;

            const tokenRow = {
                ID: 'tok-1',
                UserConnectedAccountID: 'acct-1',
                EncryptedTokenJSON: JSON.stringify({
                    access_token: 'expiring-token',
                    refresh_token: 'valid-refresh-token',
                    expires_at: new Date(nowMs + 30 * 1000).toISOString(),
                }),
                RefreshCount: 0,
                LastRefreshedAt: null,
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountTokenEntity;

            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return { Success: true, Results: [account] };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return { Success: true, Results: [tokenRow] };
                }
                return { Success: true, Results: [] };
            });

            const mockFetch = vi.fn(async () =>
                new Response(
                    JSON.stringify({
                        access_token: 'refreshed-access-token',
                        refresh_token: 'rotated-refresh-token',
                        expires_in: 3600,
                    }),
                    { status: 200 }
                )
            ) as unknown as typeof fetch;

            const resolver = new DefaultUserDelegatedOAuthTokenResolver({
                FetchFn: mockFetch,
                NowFn: () => nowMs,
            });
            const resolved = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser);
            expect(resolved).not.toBeNull();
            expect(resolved?.AccessToken).toBe('refreshed-access-token');
            expect(tokenRow.Save).toHaveBeenCalledTimes(1);
            expect(account.Save).toHaveBeenCalledTimes(1);
            expect(tokenRow.RefreshCount).toBe(1);
        } finally {
            if (origId === undefined) delete process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
            else process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = origId;
            if (origSecret === undefined) delete process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];
            else process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = origSecret;
        }
    });
});
