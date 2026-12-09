import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RunActionParams } from '@memberjunction/actions-base';
import { LogError, type UserInfo } from '@memberjunction/core';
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

const { mockCredConfig, mockGetCredential } = vi.hoisted(() => ({
    mockCredConfig: vi.fn().mockResolvedValue(undefined),
    mockGetCredential: vi.fn().mockRejectedValue(new Error('no_cred')),
}));

vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: {
        Instance: {
            Config: mockCredConfig,
            getCredential: mockGetCredential,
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
    BuildApprovalBindingRecord,
    FormatApprovalBindingTag,
} from '../custom/ai/chief-of-staff-approval-helper';
import {
    DefaultUserDelegatedOAuthTokenResolver,
    RedactOAuthSecrets,
    SetDelegatedOAuthRefreshLeaseProvider,
    type IUserDelegatedOAuthTokenResolver,
} from '../custom/ai/user-delegated-oauth-resolver';

const aliceUser = {
    ID: 'user-alice-1',
    Name: 'Alice Executive',
    Email: 'alice@contoso.com',
    IsActive: true,
} as UserInfo;

function buildMockAccountTypeEntity(
    provider: 'Microsoft 365' | 'Google',
    overrides: Partial<{
        IsEnabledForOrg: boolean;
        Status: 'Active' | 'Disabled';
        AllowMultiplePerUser: boolean;
    }> = {}
) {
    if (provider === 'Google') {
        return {
            ID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
            Name: 'Google',
            Code: 'google',
            Status: 'Active',
            IsEnabledForOrg: true,
            AllowMultiplePerUser: false,
            OAuthConfigJSON: JSON.stringify({
                tokenUrl: 'https://oauth2.googleapis.com/token',
                envPrefix: 'OAUTH_GOOGLE',
            }),
            ...overrides,
        };
    }
    return {
        ID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
        Name: 'Microsoft 365',
        Code: 'microsoft365',
        Status: 'Active',
        IsEnabledForOrg: true,
        AllowMultiplePerUser: false,
        OAuthConfigJSON: JSON.stringify({
            tokenUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token',
            envPrefix: 'OAUTH_MICROSOFT365',
            defaultTenantId: 'common',
        }),
        ...overrides,
    };
}

function buildMockAgentBinding(accountId: string, agentId: string = 'agent-cos-id') {
    return {
        ID: `bind-${accountId}-${agentId}`,
        UserConnectedAccountID: accountId,
        UserID: aliceUser.ID,
        TargetEntityID: 'entity-ai-agents',
        TargetEntity: 'MJ: AI Agents',
        TargetRecordID: agentId,
        IsEnabled: true,
        AllowedScopesJSON: null,
    };
}

function buildDelegatedProviderEntity(
    name: 'Microsoft Graph' | 'Gmail' = 'Microsoft Graph',
    overrides: Partial<{
        AllowUserDelegatedOAuth: boolean;
        EnterpriseScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
        AllowedEmailDomains: string | null;
        AllowedOAuthTenantIDs: string | null;
    }> = {}
): MJCommunicationProviderEntity {
    return {
        ID: `prov-${name}`,
        Name: name,
        Status: 'Active',
        SupportsCalendar: true,
        SupportsFreeBusy: true,
        EnterpriseScopeMode: 'SecurityGroupScoped',
        AllowUserDelegatedOAuth: true,
        AllowedEmailDomains: 'contoso.com',
        AllowedOAuthTenantIDs: null,
        ...overrides,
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
        mockProvidersList.push(buildDelegatedProviderEntity('Microsoft Graph'));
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

    it('B3: routes through personal delegated OAuth when AllowUserDelegatedOAuth=true and EnterpriseScopeMode & AllowedEmailDomains permit it, never leaking token', async () => {
        const resolver: IUserDelegatedOAuthTokenResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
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
            Context: { AgentID: 'agent-cos-id' },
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
            Context: { AgentID: 'agent-cos-id' },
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
            Context: { AgentID: 'agent-cos-id' },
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
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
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
            Context: { AgentID: 'agent-cos-id' },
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

    it('C3: ignores LLM-supplied AgentID/AgentName params for delegated OAuth and binds strictly to server-stamped params.Context.AgentID', async () => {
        const resolveSpy = vi.fn(async () => null);
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: resolveSpy,
        };
        mockProvidersList.length = 0;
        mockProvidersList.push(
            buildDelegatedProviderEntity('Microsoft Graph', {
                EnterpriseScopeMode: 'UtilityMailboxesOnly',
                AllowUserDelegatedOAuth: true,
            })
        );

        // 1. Missing params.Context.AgentID + LLM attempts to spoof AgentID via Params -> fails closed without calling resolver
        const emailAction = new ManageMyEmailInboxAction();
        const spoofRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'ListMessages', Type: 'Input' },
                { Name: 'AgentID', Value: 'agent-cos-id', Type: 'Input' },
            ],
        });
        expect(spoofRes.Success).toBe(false);
        expect(spoofRes.ResultCode).toBe('UTILITY_MAILBOXES_ONLY');
        expect(resolveSpy).not.toHaveBeenCalled();

        // 1b. Even under SecurityGroupScoped, if the user holds a personal connected account and Context.AgentID is missing, fail closed without calling resolver or enterprise fallback
        mockProvidersList.length = 0;
        mockProvidersList.push(buildDelegatedProviderEntity('Microsoft Graph'));
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [buildPolicy()] };
            }
            if (params.EntityName === 'MJ: User Connected Accounts') {
                return {
                    Success: true,
                    Results: [{ ID: 'acct-alice-c3', UserID: aliceUser.ID, Type: 'Microsoft 365', Status: 'Connected' }],
                };
            }
            return { Success: true, Results: [] };
        });
        const spoofWithAcctRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'ListMessages', Type: 'Input' },
                { Name: 'AgentID', Value: 'agent-cos-id', Type: 'Input' },
            ],
        });
        expect(spoofWithAcctRes.Success).toBe(false);
        expect(spoofWithAcctRes.ResultCode).toBe('MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY');
        expect(resolveSpy).not.toHaveBeenCalled();

        // 2. Server stamps Context.AgentID = 'agent-untrusted', LLM passes Params.AgentID = 'agent-cos-id' -> resolver receives ONLY 'agent-untrusted' + RequiredScopes + RequireExplicitBinding: true
        await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-untrusted' },
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'ListMessages', Type: 'Input' },
                { Name: 'AgentID', Value: 'agent-cos-id', Type: 'Input' },
            ],
        });
        expect(resolveSpy).toHaveBeenCalledWith(
            'Microsoft Graph',
            aliceUser,
            undefined,
            expect.objectContaining({
                AgentId: 'agent-untrusted',
                RequiredScopes: ['Mail.ReadWrite'],
                RequireExplicitBinding: true,
            })
        );
    });

    it('falls back cleanly to UTILITY_MAILBOXES_ONLY when user has no connected delegated account', async () => {
        mockProvidersList.length = 0;
        mockProvidersList.push(
            buildDelegatedProviderEntity('Microsoft Graph', {
                EnterpriseScopeMode: 'UtilityMailboxesOnly',
                AllowUserDelegatedOAuth: true,
            })
        );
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
        const origTenant = process.env['OAUTH_MICROSOFT365_TENANT_ID'];
        process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = 'm365-client';
        process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = 'm365-secret';
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = 'tenant-alice-1';

        try {
            const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
            const account = {
                ID: 'acct-1',
                UserID: aliceUser.ID,
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                Type: 'Microsoft 365',
                ExternalEmail: 'alice@contoso.com',
                TenantID: 'tenant-alice-1',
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

            const activeM365Type = buildMockAccountTypeEntity('Microsoft 365');

            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeM365Type] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return {
                        Success: true,
                        Results: [
                            buildDelegatedProviderEntity('Microsoft Graph', {
                                AllowedOAuthTenantIDs: 'tenant-alice-1',
                            }),
                        ],
                    };
                }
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
            if (origTenant === undefined) delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
            else process.env['OAUTH_MICROSOFT365_TENANT_ID'] = origTenant;
        }
    });

    it('enforces MJ: User Connected Account Bindings fail-closed (bound agent allowed, unbound/disabled/out-of-scope refused)', async () => {
        const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
        const account = {
            ID: 'acct-bound-1',
            UserID: aliceUser.ID,
            TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
            Type: 'Microsoft 365',
            ExternalEmail: 'alice@contoso.com',
            TenantID: 'tenant-alice-1',
            Status: 'Connected',
            ExpiresAt: new Date(nowMs + 3600 * 1000),
        } as unknown as MJUserConnectedAccountEntity;

        const tokenRow = {
            ID: 'tok-bound-1',
            UserConnectedAccountID: 'acct-bound-1',
            EncryptedTokenJSON: JSON.stringify({ access_token: 'bound-token-abc' }),
        } as unknown as MJUserConnectedAccountTokenEntity;

        const bindings = [
            {
                ID: 'bind-1',
                UserConnectedAccountID: 'acct-bound-1',
                UserID: aliceUser.ID,
                TargetEntityID: 'entity-ai-agents',
                TargetEntity: 'MJ: AI Agents',
                TargetRecordID: 'agent-pepper-id',
                IsEnabled: true,
                AllowedScopesJSON: JSON.stringify(['Mail.ReadWrite']),
            },
            {
                ID: 'bind-2',
                UserConnectedAccountID: 'acct-bound-1',
                UserID: aliceUser.ID,
                TargetEntityID: 'entity-ai-agents',
                TargetEntity: 'MJ: AI Agents',
                TargetRecordID: 'agent-disabled-id',
                IsEnabled: false,
                AllowedScopesJSON: null,
            },
        ];

        let activeM365Type = {
            ID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
            Name: 'Microsoft 365',
            Code: 'microsoft365',
            Status: 'Active',
            IsEnabledForOrg: true,
        };
        let activeBindings = bindings;

        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: User Connected Account Types') {
                return { Success: true, Results: [activeM365Type] };
            }
            if (params.EntityName === 'MJ: Communication Providers') {
                return {
                    Success: true,
                    Results: [
                        buildDelegatedProviderEntity('Microsoft Graph', {
                            AllowedOAuthTenantIDs: 'tenant-alice-1',
                        }),
                    ],
                };
            }
            if (params.EntityName === 'MJ: User Connected Accounts') {
                return { Success: true, Results: [account] };
            }
            if (params.EntityName === 'MJ: User Connected Account Bindings') {
                return { Success: true, Results: activeBindings };
            }
            if (params.EntityName === 'MJ: User Connected Account Tokens') {
                return { Success: true, Results: [tokenRow] };
            }
            return { Success: true, Results: [] };
        });

        const resolver = new DefaultUserDelegatedOAuthTokenResolver({ NowFn: () => nowMs });

        // Bound & enabled agent with permitted scope -> ALLOWED
        const allowed = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser, undefined, {
            AgentId: 'agent-pepper-id',
            RequiredScopes: ['Mail.ReadWrite'],
        });
        expect(allowed?.AccessToken).toBe('bound-token-abc');
        expect(allowed?.AllowedScopes).toEqual(['Mail.ReadWrite']);

        // Bound & enabled agent requesting scope outside AllowedScopesJSON -> REFUSED fail-closed
        const outOfScope = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser, undefined, {
            AgentId: 'agent-pepper-id',
            RequiredScopes: ['Calendars.ReadWrite'],
        });
        expect(outOfScope).toBeNull();

        // Bound but IsEnabled = false -> REFUSED fail-closed
        const disabledAgent = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser, undefined, {
            AgentId: 'agent-disabled-id',
        });
        expect(disabledAgent).toBeNull();

        // Unbound agent when explicit bindings exist -> REFUSED fail-closed
        const unboundAgent = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser, undefined, {
            AgentId: 'agent-stranger-id',
        });
        expect(unboundAgent).toBeNull();

        // C1: Zero bindings (all bindings removed) -> STILL REFUSED fail-closed for any agent
        activeBindings = [];
        const zeroBindings = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser, undefined, {
            AgentId: 'agent-pepper-id',
        });
        expect(zeroBindings).toBeNull();

        // H5: Admin disables type for org -> IMMEDIATELY halts token use even for bound agent
        activeBindings = bindings;
        activeM365Type = { ...activeM365Type, IsEnabledForOrg: false };
        const disabledType = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser, undefined, {
            AgentId: 'agent-pepper-id',
        });
        expect(disabledType).toBeNull();
    });

    it('fails closed without silent UtilityMailboxesOnly or EnterprisePolicy escalation when connected account is Expired or binding denied', async () => {
        // Provider permits Org fallback / UtilityMailboxesOnly ONLY when user has zero connected account;
        // an existing Expired/Revoked/unbound/scope-denied account MUST deny outright rather than silently escalating!
        mockProvidersList.length = 0;
        mockProvidersList.push(
            buildDelegatedProviderEntity('Microsoft Graph', {
                EnterpriseScopeMode: 'FullTenantDirectory',
                AllowUserDelegatedOAuth: true,
            })
        );

        const expiredAccount = {
            ID: 'acct-expired-1',
            UserID: aliceUser.ID,
            TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
            Type: 'Microsoft 365',
            ExternalEmail: 'alice@contoso.com',
            Status: 'Expired',
        } as unknown as MJUserConnectedAccountEntity;

        const activeM365Type = buildMockAccountTypeEntity('Microsoft 365');

        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [buildPolicy()] };
            }
            if (params.EntityName === 'MJ: User Connected Account Types') {
                return { Success: true, Results: [activeM365Type] };
            }
            if (params.EntityName === 'MJ: User Connected Accounts') {
                return { Success: true, Results: [expiredAccount] };
            }
            return { Success: true, Results: [] };
        });

        const emailAction = new ManageMyEmailInboxAction();
        const res = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('TOKEN_EXPIRED_REAUTH_REQUIRED');
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();
    });

    it('serializes concurrent near-expiry token refreshes per (userId, provider) to prevent rotating refresh_token races', async () => {
        const origId = process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
        const origSecret = process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];
        const origRaceTenant = process.env['OAUTH_MICROSOFT365_TENANT_ID'];
        process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = 'm365-client';
        process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = 'm365-secret';
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = 'tenant-alice-1';

        try {
            const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
            const account = {
                ID: 'acct-race-1',
                UserID: aliceUser.ID,
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                Type: 'Microsoft 365',
                ExternalEmail: 'alice@contoso.com',
                TenantID: 'tenant-alice-1',
                Status: 'Connected',
                ExpiresAt: new Date(nowMs + 30 * 1000),
                LastRefreshedAt: null,
                LastError: null,
                GrantedScopes: 'Mail.ReadWrite',
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountEntity;

            const tokenRow = {
                ID: 'tok-race-1',
                UserConnectedAccountID: 'acct-race-1',
                EncryptedTokenJSON: JSON.stringify({
                    access_token: 'expiring-token',
                    refresh_token: 'one-time-refresh-token',
                    expires_at: new Date(nowMs + 30 * 1000).toISOString(),
                }),
                RefreshCount: 0,
                LastRefreshedAt: null,
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountTokenEntity;

            const activeM365Type = buildMockAccountTypeEntity('Microsoft 365');
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeM365Type] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return {
                        Success: true,
                        Results: [
                            buildDelegatedProviderEntity('Microsoft Graph', {
                                AllowedOAuthTenantIDs: 'tenant-alice-1',
                            }),
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return { Success: true, Results: [account] };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return { Success: true, Results: [tokenRow] };
                }
                return { Success: true, Results: [] };
            });

            const mockFetch = vi.fn(async () => {
                await new Promise((resolve) => setTimeout(resolve, 20));
                return new Response(
                    JSON.stringify({
                        access_token: 'single-flight-refreshed-token',
                        refresh_token: 'rotated-refresh-2',
                        expires_in: 3600,
                    }),
                    { status: 200 }
                );
            }) as unknown as typeof fetch;

            const resolver = new DefaultUserDelegatedOAuthTokenResolver({
                FetchFn: mockFetch,
                NowFn: () => nowMs,
            });

            const [r1, r2, r3] = await Promise.all([
                resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser),
                resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser),
                resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser),
            ]);

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(r1?.AccessToken).toBe('single-flight-refreshed-token');
            expect(r2?.AccessToken).toBe('single-flight-refreshed-token');
            expect(r3?.AccessToken).toBe('single-flight-refreshed-token');
        } finally {
            if (origId === undefined) delete process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
            else process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = origId;
            if (origSecret === undefined) delete process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];
            else process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = origSecret;
            if (origRaceTenant === undefined) delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
            else process.env['OAUTH_MICROSOFT365_TENANT_ID'] = origRaceTenant;
        }
    });

    it('rejects invalid OAUTH_MICROSOFT365_TENANT_ID and never logs secrets on refresh errors', async () => {
        const origId = process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
        const origSecret = process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];
        const origTenant = process.env['OAUTH_MICROSOFT365_TENANT_ID'];
        process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = 'm365-client';
        process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = 'super-secret-client-pw';
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = '../evil.host/path';

        try {
            const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
            const ssrfAcct = {
                ID: 'acct-ssrf-1',
                UserID: aliceUser.ID,
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                Type: 'Microsoft 365',
                ExternalEmail: 'alice@contoso.com',
                TenantID: 'tenant-alice-1',
                Status: 'Connected',
                ExpiresAt: new Date(nowMs - 60_000),
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountEntity;
            const activeM365Type = buildMockAccountTypeEntity('Microsoft 365');
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeM365Type] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return {
                        Success: true,
                        Results: [
                            buildDelegatedProviderEntity('Microsoft Graph', {
                                AllowedOAuthTenantIDs: 'tenant-alice-1',
                            }),
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return {
                        Success: true,
                        Results: [ssrfAcct],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'tok-ssrf-1',
                                UserConnectedAccountID: 'acct-ssrf-1',
                                EncryptedTokenJSON: JSON.stringify({
                                    access_token: 'expired-tok',
                                    refresh_token: 'super-secret-refresh-tok',
                                    expires_at: new Date(nowMs - 60_000).toISOString(),
                                }),
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            });

            const mockFetch = vi.fn(async () => {
                throw new Error('fetch failed client_secret=super-secret-client-pw refresh_token=super-secret-refresh-tok');
            }) as unknown as typeof fetch;

            const resolver = new DefaultUserDelegatedOAuthTokenResolver({
                FetchFn: mockFetch,
                NowFn: () => nowMs,
            });
            const ssrfRes = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser);
            expect(ssrfRes).toBeNull();
            expect(mockFetch).not.toHaveBeenCalled();

            // Valid tenant with leaky network exception MUST redact secrets before LogError
            process.env['OAUTH_MICROSOFT365_TENANT_ID'] = 'tenant-alice-1';
            (ssrfAcct as unknown as { Status: string }).Status = 'Connected';
            const errRes = await resolver.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser);
            expect(errRes).toBeNull();
            const loggedCalls = vi.mocked(LogError).mock.calls.flat().join(' ');
            expect(loggedCalls).not.toContain('super-secret-client-pw');
            expect(loggedCalls).not.toContain('super-secret-refresh-tok');
        } finally {
            if (origId === undefined) delete process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
            else process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = origId;
            if (origSecret === undefined) delete process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];
            else process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = origSecret;
            if (origTenant === undefined) delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
            else process.env['OAUTH_MICROSOFT365_TENANT_ID'] = origTenant;
        }
    });

    it('refuses prompt-injected DelegatedAccessToken, AccessToken, Credentials, UseDelegatedMeEndpoint, From, or Mailbox parameters', async () => {
        const actions = [
            new VerifyMyCommunicationCapabilitiesAction(),
            new GetMyCalendarAndAvailabilityAction(),
            new ManageMyCalendarEventAction(),
            new ManageMyEmailInboxAction(),
        ];
        const forbiddenNames = [
            'DelegatedAccessToken',
            'AccessToken',
            'DelegatedCredentials',
            'Credentials',
            'UseDelegatedMeEndpoint',
            'From',
            'Mailbox',
        ];

        for (const action of actions) {
            for (const paramName of forbiddenNames) {
                const res = await action.Run({
                    Action: {} as RunActionParams['Action'],
                    ContextUser: aliceUser,
                    Filters: [],
                    Params: [
                        { Name: 'Operation', Value: 'ListMessages', Type: 'Input' },
                        { Name: paramName, Value: 'injected-attacker-value', Type: 'Input' },
                    ],
                });
                expect(res.Success).toBe(false);
                expect(res.ResultCode).toBe('FORBIDDEN_PARAMETER_OVERRIDE');
            }
        }
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();
        expect(mockProviderInstance.GetEvents).not.toHaveBeenCalled();
    });

    it('M-2: enforces AllowUserDelegatedOAuth, AllowedEmailDomains, and AllowedOAuthTenantIDs on delegated OAuth connections', async () => {
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                ConnectedAccountID: 'acct-alice-m365',
                ExternalEmail: 'alice@contoso.com',
                TenantId: 'tenant-allowed-1',
                AccessToken: 'alice-secret-delegated-token',
                ExpiresAt: new Date(Date.now() + 3600 * 1000),
            })),
        };

        // 1. AllowUserDelegatedOAuth = false -> MUST NOT use delegated OAuth; under UtilityMailboxesOnly returns UTILITY_MAILBOXES_ONLY
        mockProvidersList.length = 0;
        mockProvidersList.push(
            buildDelegatedProviderEntity('Microsoft Graph', {
                EnterpriseScopeMode: 'UtilityMailboxesOnly',
                AllowUserDelegatedOAuth: false,
            })
        );
        const emailAction = new ManageMyEmailInboxAction();
        const disabledDelegatedRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(disabledDelegatedRes.Success).toBe(false);
        expect(disabledDelegatedRes.ResultCode).toBe('UTILITY_MAILBOXES_ONLY');
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();

        // 1b. EnterpriseScopeMode = UtilityMailboxesOnly blocks personal delegated OAuth EVEN IF AllowUserDelegatedOAuth=true
        mockProvidersList.length = 0;
        mockProvidersList.push(
            buildDelegatedProviderEntity('Microsoft Graph', {
                EnterpriseScopeMode: 'UtilityMailboxesOnly',
                AllowUserDelegatedOAuth: true,
            })
        );
        const utilityModeBlockedRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(utilityModeBlockedRes.Success).toBe(false);
        expect(utilityModeBlockedRes.ResultCode).toBe('UTILITY_MAILBOXES_ONLY');
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();

        // 2. AllowedEmailDomains mismatch (e.g., personal @gmail.com under corporate domain allowlist) -> DOMAIN_MISMATCH
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                ConnectedAccountID: 'acct-personal',
                ExternalEmail: 'alice.personal@gmail.com',
                TenantId: 'tenant-allowed-1',
                AccessToken: 'personal-tok',
                ExpiresAt: new Date(Date.now() + 3600 * 1000),
            })),
        };
        mockProvidersList.length = 0;
        mockProvidersList.push(buildDelegatedProviderEntity('Microsoft Graph', { AllowUserDelegatedOAuth: true, AllowedEmailDomains: 'contoso.com' }));
        const domainMismatchRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(domainMismatchRes.Success).toBe(false);
        expect(domainMismatchRes.ResultCode).toBe('DOMAIN_MISMATCH');

        // 3. AllowedEmailDomains set & ExternalEmail null -> fail-closed DOMAIN_MISMATCH
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                ConnectedAccountID: 'acct-no-email',
                ExternalEmail: null,
                TenantId: 'tenant-allowed-1',
                AccessToken: 'no-email-tok',
                ExpiresAt: new Date(Date.now() + 3600 * 1000),
            })),
        };
        const nullEmailRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(nullEmailRes.Success).toBe(false);
        expect(nullEmailRes.ResultCode).toBe('DOMAIN_MISMATCH');

        // 4. AllowedOAuthTenantIDs set -> wrong or null TenantId MUST be denied with MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                ConnectedAccountID: 'acct-wrong-tenant',
                ExternalEmail: 'alice@contoso.com',
                TenantId: 'rogue-tenant-999',
                AccessToken: 'wrong-tenant-tok',
                ExpiresAt: new Date(Date.now() + 3600 * 1000),
            })),
        };
        mockProvidersList.length = 0;
        mockProvidersList.push(
            buildDelegatedProviderEntity('Microsoft Graph', {
                AllowUserDelegatedOAuth: true,
                AllowedEmailDomains: 'contoso.com',
                AllowedOAuthTenantIDs: 'tenant-allowed-1, tenant-allowed-2',
            })
        );
        const tenantDeniedRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(tenantDeniedRes.Success).toBe(false);
        expect(tenantDeniedRes.ResultCode).toBe('MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY');
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();

        // Matching TenantId -> allowed!
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                ConnectedAccountID: 'acct-good-tenant',
                ExternalEmail: 'alice@contoso.com',
                TenantId: 'TENANT-ALLOWED-1',
                AccessToken: 'good-tenant-tok',
                ExpiresAt: new Date(Date.now() + 3600 * 1000),
            })),
        };
        const allowedRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(allowedRes.Success).toBe(true);
    });

    it('M-3 & P-1 & SF-2: sets allowDelegatedSend=false on CreateDraft, requires DB-verified ConfirmedApprovalRequestID on Send/Calendar, and passes allowDelegatedSend=true only after approval lookup', async () => {
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => ({
                Provider: 'Microsoft 365',
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                ConnectedAccountID: 'acct-alice-m365',
                ExternalEmail: 'alice@contoso.com',
                AccessToken: 'alice-secret-delegated-token',
                ExpiresAt: new Date(Date.now() + 3600 * 1000),
            })),
        };

        // 1. CreateDraft MUST keep allowDelegatedSend: false
        const emailAction = new ManageMyEmailInboxAction();
        const draftRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'CreateDraft', Type: 'Input' },
                { Name: 'To', Value: 'bob@contoso.com', Type: 'Input' },
                { Name: 'Subject', Value: 'Draft', Type: 'Input' },
                { Name: 'Body', Value: 'Hello', Type: 'Input' },
            ],
        });
        expect(draftRes.Success).toBe(true);
        expect(mockProviderInstance.CreateDraft).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ allowDelegatedSend: false })
        );

        // 2. Policy = SendAsUser + RequireApprovalForExternalComms=true -> forged ConfirmedApprovalRequestID MUST be rejected (P-1)
        const emailApprovalBinding = BuildApprovalBindingRecord({
            Channel: 'Email',
            Operation: 'Send',
            TargetMailbox: 'alice@contoso.com',
            To: 'bob@contoso.com',
            CCRecipients: [],
            Subject: 'Approved',
            Body: 'Verified',
            IsHTML: false,
            MessageID: '',
        });
        const calApprovalBinding = BuildApprovalBindingRecord({
            Channel: 'Calendar',
            Operation: 'CreateEvent',
            TargetMailbox: 'alice@contoso.com',
            ProviderName: 'Microsoft Graph',
            Subject: 'Board Sync',
            Body: '',
            IsHTML: false,
            Location: '',
            StartTime: '2026-12-07T15:00:00Z',
            EndTime: '2026-12-07T15:30:00Z',
            TimeZone: 'UTC',
            Attendees: ['bob@contoso.com'],
            IsOnlineMeeting: true,
        });
        const approvedEmailRow = {
            ID: 'req-verified-approved-1',
            AgentID: 'agent-cos-id',
            RequestForUserID: aliceUser.ID,
            Status: 'Approved',
            Request: `Approve email\n\n${FormatApprovalBindingTag(emailApprovalBinding.Digest)}`,
            Comments: JSON.stringify({ ApprovalBinding: emailApprovalBinding }),
            ResponseData: null as string | null,
            Save: vi.fn().mockResolvedValue(true),
        };
        const approvedCalRow = {
            ID: 'req-verified-approved-cal-1',
            AgentID: 'agent-cos-id',
            RequestForUserID: aliceUser.ID,
            Status: 'Approved',
            Request: `Approve calendar\n\n${FormatApprovalBindingTag(calApprovalBinding.Digest)}`,
            Comments: JSON.stringify({ ApprovalBinding: calApprovalBinding }),
            ResponseData: null as string | null,
            Save: vi.fn().mockResolvedValue(true),
        };
        AgentUserPolicyEngine.Instance.ClearCache();
        mockRunViewFn.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: AI Agent User Policies') {
                return {
                    Success: true,
                    Results: [
                        {
                            ...buildPolicy({ EmailChannelMode: 'SendAsUser', CalendarChannelMode: 'ProposeWithApproval' }),
                            RequireApprovalForExternalComms: true,
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: AI Agent Requests') {
                if (params.ExtraFilter?.includes('req-verified-approved-1')) {
                    return { Success: true, Results: [approvedEmailRow] };
                }
                if (params.ExtraFilter?.includes('req-verified-approved-cal-1')) {
                    return { Success: true, Results: [approvedCalRow] };
                }
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

        const forgedEmailSend = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'Send', Type: 'Input' },
                { Name: 'To', Value: 'bob@contoso.com', Type: 'Input' },
                { Name: 'Subject', Value: 'Spoofed approval', Type: 'Input' },
                { Name: 'Body', Value: 'Malicious', Type: 'Input' },
                { Name: 'ConfirmedApprovalRequestID', Value: 'forged-arbitrary-string' },
            ],
        });
        expect(forgedEmailSend.Success).toBe(false);
        expect(forgedEmailSend.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(mockProviderInstance.SendSingleMessage).not.toHaveBeenCalled();

        // 3. Calendar Create with forged ConfirmedApprovalRequestID MUST also be rejected fail-closed (even without Context.AgentID or delegated OAuth, SF-2!)
        const calWriteAction = new ManageMyCalendarEventAction();
        const forgedCalCreate = await calWriteAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'Create', Type: 'Input' },
                { Name: 'Subject', Value: 'Spoofed invite', Type: 'Input' },
                { Name: 'StartTime', Value: '2026-12-07T15:00:00Z', Type: 'Input' },
                { Name: 'EndTime', Value: '2026-12-07T15:30:00Z', Type: 'Input' },
                { Name: 'ConfirmedApprovalRequestID', Value: 'forged-arbitrary-string' },
            ],
        });
        expect(forgedCalCreate.Success).toBe(false);
        expect(forgedCalCreate.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(mockProviderInstance.CreateCalendarEvent).not.toHaveBeenCalled();

        // SF-2: Non-agent, non-delegated Calendar Create passing non-existent ConfirmedApprovalRequestID MUST look up and reject fail-closed
        const prevResolver = BaseUserScopedCommunicationAction.DelegatedOAuthResolver;
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(async () => null),
        };
        try {
            const forgedNonAgentCal = await calWriteAction.Run({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Filters: [],
                Params: [
                    { Name: 'Operation', Value: 'Create', Type: 'Input' },
                    { Name: 'Subject', Value: 'Non-agent spoofed approval', Type: 'Input' },
                    { Name: 'StartTime', Value: '2026-12-07T15:00:00Z', Type: 'Input' },
                    { Name: 'EndTime', Value: '2026-12-07T15:30:00Z', Type: 'Input' },
                    { Name: 'ConfirmedApprovalRequestID', Value: 'non-existent-cal-req-id' },
                ],
            });
            expect(forgedNonAgentCal.Success).toBe(false);
            expect(forgedNonAgentCal.ResultCode).toBe('APPROVAL_REQUIRED');
            expect(mockProviderInstance.CreateCalendarEvent).not.toHaveBeenCalled();
        } finally {
            BaseUserScopedCommunicationAction.DelegatedOAuthResolver = prevResolver;
        }

        // 4. Verified DB-approved ConfirmedApprovalRequestID succeeds and enables allowDelegatedSend=true
        mockProviderInstance.SendSingleMessage.mockResolvedValue({ Success: true, Error: '' });
        const verifiedEmailSend = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'Send', Type: 'Input' },
                { Name: 'To', Value: 'bob@contoso.com', Type: 'Input' },
                { Name: 'Subject', Value: 'Approved', Type: 'Input' },
                { Name: 'Body', Value: 'Verified', Type: 'Input' },
                { Name: 'ConfirmedApprovalRequestID', Value: 'req-verified-approved-1' },
            ],
        });
        expect(verifiedEmailSend.Success).toBe(true);
        expect(mockProviderInstance.SendSingleMessage).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ delegatedAccessToken: 'alice-secret-delegated-token', allowDelegatedSend: true })
        );

        mockProviderInstance.CreateCalendarEvent.mockResolvedValue({ Success: true, DryRun: false, Event: { id: 'evt-live-1' } });
        const validCal = await calWriteAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [
                { Name: 'Operation', Value: 'Create', Type: 'Input' },
                { Name: 'Subject', Value: 'Board Sync', Type: 'Input' },
                { Name: 'StartTime', Value: '2026-12-07T15:00:00Z', Type: 'Input' },
                { Name: 'EndTime', Value: '2026-12-07T15:30:00Z', Type: 'Input' },
                { Name: 'AttendeeEmails', Value: ['bob@contoso.com'], Type: 'Input' },
                { Name: 'ConfirmedApprovalRequestID', Value: 'req-verified-approved-cal-1' },
            ],
        });
        expect(validCal.Success).toBe(true);
    });

    it('L-1 & L-2: resolver enforces org kill switch (MJ: User Connected Account Types) and aborts in-flight refresh if account becomes Disconnected', async () => {
        const origId = process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
        const origSecret = process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];
        const origM365Tenant = process.env['OAUTH_MICROSOFT365_TENANT_ID'];
        process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = 'm365-client';
        process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = 'm365-secret';
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = 'tenant-alice-1';

        try {
            const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
            const initialAccount = {
                ID: 'acct-kill-1',
                UserID: aliceUser.ID,
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                Type: 'Microsoft 365',
                ExternalEmail: 'alice@contoso.com',
                TenantID: 'tenant-alice-1',
                Status: 'Connected',
                ExpiresAt: new Date(nowMs - 60_000),
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountEntity;

            const disconnectedFreshAccount = {
                ID: 'acct-kill-1',
                UserID: aliceUser.ID,
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                Type: 'Microsoft 365',
                Status: 'Disconnected',
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountEntity;

            const tokenRow = {
                ID: 'tok-kill-1',
                UserConnectedAccountID: 'acct-kill-1',
                EncryptedTokenJSON: JSON.stringify({
                    access_token: 'expired-tok',
                    refresh_token: 'valid-refresh',
                    expires_at: new Date(nowMs - 60_000).toISOString(),
                }),
                RefreshCount: 0,
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountTokenEntity;

            const disabledM365Type = buildMockAccountTypeEntity('Microsoft 365', { IsEnabledForOrg: false });
            const activeM365Type = buildMockAccountTypeEntity('Microsoft 365');

            // 1. L-1: When org disabled (IsEnabledForOrg = false), resolver returns null and NEVER refreshes
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [disabledM365Type] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return {
                        Success: true,
                        Results: [
                            buildDelegatedProviderEntity('Microsoft Graph', {
                                AllowedOAuthTenantIDs: 'tenant-alice-1',
                            }),
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return { Success: true, Results: [initialAccount] };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return { Success: true, Results: [tokenRow] };
                }
                return { Success: true, Results: [] };
            });
            const fetchMock1 = vi.fn();
            const resolver1 = new DefaultUserDelegatedOAuthTokenResolver({ FetchFn: fetchMock1 as unknown as typeof fetch, NowFn: () => nowMs });
            expect(await resolver1.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser)).toBeNull();
            expect(fetchMock1).not.toHaveBeenCalled();

            // 2. L-2: Org enabled initially, but account disconnects while token endpoint fetch is in flight -> refresh MUST abort without calling Save
            let acctQueryCount = 0;
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeM365Type] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return {
                        Success: true,
                        Results: [
                            buildDelegatedProviderEntity('Microsoft Graph', {
                                AllowedOAuthTenantIDs: 'tenant-alice-1',
                            }),
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    acctQueryCount++;
                    return {
                        Success: true,
                        Results: [acctQueryCount === 1 ? initialAccount : disconnectedFreshAccount],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return { Success: true, Results: [tokenRow] };
                }
                return { Success: true, Results: [] };
            });

            const fetchMock2 = vi.fn(async () =>
                new Response(JSON.stringify({ access_token: 'new-tok', refresh_token: 'rot-tok', expires_in: 3600 }), { status: 200 })
            ) as unknown as typeof fetch;

            const resolver2 = new DefaultUserDelegatedOAuthTokenResolver({ FetchFn: fetchMock2, NowFn: () => nowMs });
            const raceRes = await resolver2.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser);
            expect(raceRes).toBeNull();
            expect(initialAccount.Save).not.toHaveBeenCalled();
            expect(disconnectedFreshAccount.Save).not.toHaveBeenCalled();
            expect(tokenRow.Save).not.toHaveBeenCalled();
        } finally {
            if (origId === undefined) delete process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
            else process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = origId;
            if (origSecret === undefined) delete process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];
            else process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = origSecret;
            if (origM365Tenant === undefined) delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
            else process.env['OAUTH_MICROSOFT365_TENANT_ID'] = origM365Tenant;
        }
    });

    it('L-3: resolves OAuth app client credentials via CredentialEngine before env vars and honors CAS RefreshCount', async () => {
        const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
        mockGetCredential.mockImplementation(async (name: string) => {
            if (name === 'OAuth - Google') {
                return { values: { clientId: 'cred-engine-google-id', clientSecret: 'cred-engine-google-secret' } };
            }
            throw new Error('not_found');
        });

        const account = {
            ID: 'acct-cred-1',
            UserID: aliceUser.ID,
            TypeID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
            Type: 'Google',
            ExternalEmail: 'alice@contoso.com',
            TenantID: 'contoso.com',
            Status: 'Connected',
            ExpiresAt: new Date(nowMs - 60_000),
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJUserConnectedAccountEntity;

        const tokenRow = {
            ID: 'tok-cred-1',
            UserConnectedAccountID: 'acct-cred-1',
            EncryptedTokenJSON: JSON.stringify({
                access_token: 'old-tok',
                refresh_token: 'google-refresh-tok',
                expires_at: new Date(nowMs - 60_000).toISOString(),
            }),
            RefreshCount: 1,
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJUserConnectedAccountTokenEntity;

        const peerUpdatedTokenRow = {
            ID: 'tok-cred-1',
            UserConnectedAccountID: 'acct-cred-1',
            EncryptedTokenJSON: JSON.stringify({
                access_token: 'peer-instance-already-refreshed-tok',
                refresh_token: 'peer-rotated-tok',
                expires_at: new Date(nowMs + 3600 * 1000).toISOString(),
            }),
            RefreshCount: 2,
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJUserConnectedAccountTokenEntity;

        const activeGoogleType = buildMockAccountTypeEntity('Google');
        let tokReads = 0;
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: User Connected Account Types') {
                return { Success: true, Results: [activeGoogleType] };
            }
            if (params.EntityName === 'MJ: Communication Providers') {
                return {
                    Success: true,
                    Results: [buildDelegatedProviderEntity('Gmail')],
                };
            }
            if (params.EntityName === 'MJ: User Connected Accounts') {
                return { Success: true, Results: [account] };
            }
            if (params.EntityName === 'MJ: User Connected Account Tokens') {
                tokReads++;
                return { Success: true, Results: [tokReads === 1 ? tokenRow : peerUpdatedTokenRow] };
            }
            return { Success: true, Results: [] };
        });

        const fetchMock = vi.fn(async () =>
            new Response(
                JSON.stringify({ access_token: 'stale-race-tok', refresh_token: 'stale-rot', expires_in: 3600 }),
                { status: 200 }
            )
        ) as unknown as typeof fetch;

        const resolver = new DefaultUserDelegatedOAuthTokenResolver({ FetchFn: fetchMock, NowFn: () => nowMs });
        const result = await resolver.ResolveTokenForCommunicationProvider('Gmail', aliceUser);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const body = new URLSearchParams(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
        expect(body.get('client_id')).toBe('cred-engine-google-id');
        expect(body.get('client_secret')).toBe('cred-engine-google-secret');
        // Peer instance already bumped RefreshCount -> returns peer's fresh token without overwriting it!
        expect(result?.AccessToken).toBe('peer-instance-already-refreshed-tok');
        expect(peerUpdatedTokenRow.Save).not.toHaveBeenCalled();
    });

    it('B3 (resolver-level) & SF2: resolver enforces CommunicationProvider AllowedEmailDomains, persists Status=Revoked + LastError on failed refresh, and blocks silent fallback', async () => {
        const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
        mockGetCredential.mockRejectedValue(new Error('not_found'));
        process.env['OAUTH_GOOGLE_CLIENT_ID'] = 'g-cid';
        process.env['OAUTH_GOOGLE_CLIENT_SECRET'] = 'g-secret-do-not-leak';

        try {
            const outsiderAccount = {
                ID: 'acct-outsider-1',
                UserID: aliceUser.ID,
                TypeID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
                Type: 'Google',
                ExternalEmail: 'outsider@evil-personal.com',
                Status: 'Connected',
                ExpiresAt: new Date(nowMs + 3600 * 1000),
                LastError: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountEntity;

            const outsiderTokenRow = {
                ID: 'tok-outsider-1',
                UserConnectedAccountID: 'acct-outsider-1',
                EncryptedTokenJSON: JSON.stringify({
                    access_token: 'valid-at',
                    refresh_token: 'secret-refresh-token-value',
                }),
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountTokenEntity;

            const activeGoogleType = buildMockAccountTypeEntity('Google');

            // 1. Resolver checks MJ: Communication Providers AllowedEmailDomains fail-closed when row is present
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeGoogleType] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return {
                        Success: true,
                        Results: [
                            buildDelegatedProviderEntity('Gmail', {
                                AllowUserDelegatedOAuth: true,
                                AllowedEmailDomains: 'contoso.com',
                            }),
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return { Success: true, Results: [outsiderAccount] };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return { Success: true, Results: [outsiderTokenRow] };
                }
                return { Success: true, Results: [] };
            });

            const resolver = new DefaultUserDelegatedOAuthTokenResolver({
                FetchFn: vi.fn() as unknown as typeof fetch,
                NowFn: () => nowMs,
            });
            expect(await resolver.ResolveTokenForCommunicationProvider('Gmail', aliceUser)).toBeNull();

            // 2. SF2: Expired token + failed refresh (invalid_grant) -> persists Status='Revoked' + sanitized LastError
            const brokenAccount = {
                ID: 'acct-broken-1',
                UserID: aliceUser.ID,
                TypeID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
                Type: 'Google',
                ExternalEmail: 'alice@contoso.com',
                Status: 'Connected',
                ExpiresAt: new Date(nowMs - 60_000),
                LastError: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountEntity;

            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeGoogleType] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return {
                        Success: true,
                        Results: [
                            buildDelegatedProviderEntity('Gmail', {
                                AllowUserDelegatedOAuth: true,
                                AllowedEmailDomains: 'contoso.com',
                            }),
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return { Success: true, Results: [brokenAccount] };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return { Success: true, Results: [outsiderTokenRow] };
                }
                return { Success: true, Results: [] };
            });

            const failingFetch = vi.fn(async () =>
                new Response(
                    JSON.stringify({
                        error: 'invalid_grant',
                        error_description: 'Token has been expired or revoked refresh_token=secret-refresh-token-value',
                    }),
                    { status: 400 }
                )
            ) as unknown as typeof fetch;

            const resolver2 = new DefaultUserDelegatedOAuthTokenResolver({
                FetchFn: failingFetch,
                NowFn: () => nowMs,
            });
            const refreshRes = await resolver2.ResolveTokenForCommunicationProvider('Gmail', aliceUser);
            expect(refreshRes).toBeNull();
            expect(brokenAccount.Save).toHaveBeenCalled();
            expect(brokenAccount.Status).toBe('Revoked');
            expect(brokenAccount.LastError).toBeTruthy();
            expect(brokenAccount.LastError).not.toContain('secret-refresh-token-value');
            expect(brokenAccount.LastError).not.toContain('g-secret-do-not-leak');

            // 3. SF2: Broken account MUST refuse silent enterprise fallback in ManageMyEmailInboxAction
            mockProvidersList.length = 0;
            mockProvidersList.push(buildDelegatedProviderEntity('Gmail'));
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeGoogleType] };
                }
                if (params.EntityName === 'MJ: AI Agent User Policies') {
                    return { Success: true, Results: [buildPolicy()] };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return { Success: true, Results: [brokenAccount] };
                }
                if (params.EntityName === 'MJ: User Connected Account Bindings') {
                    return { Success: true, Results: [buildMockAgentBinding(brokenAccount.ID)] };
                }
                return { Success: true, Results: [] };
            });

            const emailAction = new ManageMyEmailInboxAction();
            const res = await emailAction.Run({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-cos-id' },
                Filters: [],
                Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
            });
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('TOKEN_EXPIRED_REAUTH_REQUIRED');
            expect(res.Message).toMatch(/reconnect/i);
            expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();

            // 4. M-3: Resolver MUST fail CLOSED when MJ: Communication Providers row is missing OR Status='Disabled'
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeGoogleType] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'acct-active-1',
                                UserID: aliceUser.ID,
                                TypeID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
                                Type: 'Google',
                                ExternalEmail: 'alice@contoso.com',
                                Status: 'Connected',
                                ExpiresAt: new Date(nowMs + 3600 * 1000),
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            });
            expect(await resolver2.ResolveTokenForCommunicationProvider('Gmail', aliceUser)).toBeNull();

            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeGoogleType] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return {
                        Success: true,
                        Results: [{ ...buildDelegatedProviderEntity('Gmail'), Status: 'Disabled' }],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'acct-active-1',
                                UserID: aliceUser.ID,
                                TypeID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
                                Type: 'Google',
                                ExternalEmail: 'alice@contoso.com',
                                Status: 'Connected',
                                ExpiresAt: new Date(nowMs + 3600 * 1000),
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            });
            expect(await resolver2.ResolveTokenForCommunicationProvider('Gmail', aliceUser)).toBeNull();

            // 5. L-3: Transient 503 during near-expiry refresh MUST NOT permanently set Status='Error' while existing accessToken is still valid
            const transientAcct = {
                ID: 'acct-transient-1',
                UserID: aliceUser.ID,
                TypeID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
                Type: 'Google',
                ExternalEmail: 'alice@contoso.com',
                Status: 'Connected',
                ExpiresAt: new Date(nowMs + 60_000),
                LastError: null as string | null,
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountEntity;
            const transientTokenRow = {
                ID: 'tok-transient-1',
                UserConnectedAccountID: 'acct-transient-1',
                EncryptedTokenJSON: JSON.stringify({
                    access_token: 'still-valid-access-token',
                    refresh_token: 'valid-refresh',
                }),
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as MJUserConnectedAccountTokenEntity;
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeGoogleType] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return { Success: true, Results: [buildDelegatedProviderEntity('Gmail')] };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return { Success: true, Results: [transientAcct] };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return { Success: true, Results: [transientTokenRow] };
                }
                return { Success: true, Results: [] };
            });
            const resolverTransient = new DefaultUserDelegatedOAuthTokenResolver({
                FetchFn: vi.fn(async () => new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 503 })) as unknown as typeof fetch,
                NowFn: () => nowMs,
            });
            const transientToken = await resolverTransient.ResolveTokenForCommunicationProvider('Gmail', aliceUser);
            expect(transientToken?.AccessToken).toBe('still-valid-access-token');
            expect(transientAcct.Status).toBe('Connected');
            expect(transientAcct.Save).not.toHaveBeenCalled();

            // 6. M-2 (resolver-level): Microsoft 365 with multi-tenant 'common' authority and no AllowedOAuthTenantIDs fails closed
            const origM365Tenant = process.env['OAUTH_MICROSOFT365_TENANT_ID'];
            delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
            const activeM365Type = buildMockAccountTypeEntity('Microsoft 365');
            try {
                mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: User Connected Account Types') {
                        return { Success: true, Results: [activeM365Type] };
                    }
                    if (params.EntityName === 'MJ: Communication Providers') {
                        return {
                            Success: true,
                            Results: [buildDelegatedProviderEntity('Microsoft Graph', { AllowedOAuthTenantIDs: null })],
                        };
                    }
                    if (params.EntityName === 'MJ: User Connected Accounts') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'acct-ms-1',
                                    UserID: aliceUser.ID,
                                    TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                                    Type: 'Microsoft 365',
                                    ExternalEmail: 'alice@contoso.com',
                                    TenantID: 'tid-1',
                                    Status: 'Connected',
                                    ExpiresAt: new Date(nowMs + 3600 * 1000),
                                },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                });
                expect(await resolverTransient.ResolveTokenForCommunicationProvider('Microsoft Graph', aliceUser)).toBeNull();
            } finally {
                if (origM365Tenant === undefined) delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
                else process.env['OAUTH_MICROSOFT365_TENANT_ID'] = origM365Tenant;
            }

            // 7. L-4: Distributed Redis lease hook acquires & releases per-account lease on refresh
            const leaseCalls: Array<{ action: string; key: string }> = [];
            SetDelegatedOAuthRefreshLeaseProvider({
                TryAcquireLease: async (key: string) => {
                    leaseCalls.push({ action: 'acquire', key });
                    return true;
                },
                ReleaseLease: async (key: string) => {
                    leaseCalls.push({ action: 'release', key });
                },
            });
            try {
                const leasedAcct = {
                    ID: 'acct-lease-1',
                    UserID: aliceUser.ID,
                    TypeID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
                    Type: 'Google',
                    ExternalEmail: 'alice@contoso.com',
                    Status: 'Connected',
                    ExpiresAt: new Date(nowMs - 60_000),
                    Save: vi.fn().mockResolvedValue(true),
                } as unknown as MJUserConnectedAccountEntity;
                const leasedTok = {
                    ID: 'tok-lease-1',
                    UserConnectedAccountID: 'acct-lease-1',
                    RefreshCount: 2,
                    EncryptedTokenJSON: JSON.stringify({ access_token: 'old', refresh_token: 'rt-1' }),
                    Save: vi.fn().mockResolvedValue(true),
                } as unknown as MJUserConnectedAccountTokenEntity;
                mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: User Connected Account Types') {
                        return { Success: true, Results: [activeGoogleType] };
                    }
                    if (params.EntityName === 'MJ: Communication Providers') {
                        return { Success: true, Results: [buildDelegatedProviderEntity('Gmail')] };
                    }
                    if (params.EntityName === 'MJ: User Connected Accounts') {
                        return { Success: true, Results: [leasedAcct] };
                    }
                    if (params.EntityName === 'MJ: User Connected Account Tokens') {
                        return { Success: true, Results: [leasedTok] };
                    }
                    return { Success: true, Results: [] };
                });
                const leaseResolver = new DefaultUserDelegatedOAuthTokenResolver({
                    FetchFn: vi.fn(async () =>
                        new Response(JSON.stringify({ access_token: 'leased-new-tok', expires_in: 3600 }), { status: 200 })
                    ) as unknown as typeof fetch,
                    NowFn: () => nowMs,
                });
                const leasedRes = await leaseResolver.ResolveTokenForCommunicationProvider('Gmail', aliceUser);
                expect(leasedRes?.AccessToken).toBe('leased-new-tok');
                expect(leaseCalls).toEqual([
                    { action: 'acquire', key: 'oauth:refresh:user-alice-1:Google' },
                    { action: 'release', key: 'oauth:refresh:user-alice-1:Google' },
                ]);
            } finally {
                SetDelegatedOAuthRefreshLeaseProvider(null);
            }
        } finally {
            delete process.env['OAUTH_GOOGLE_CLIENT_ID'];
            delete process.env['OAUTH_GOOGLE_CLIENT_SECRET'];
        }
    });

    it('SF-1 & RedactOAuthSecrets: connected account returning null token (lease timeout, missing token row, or policy denial) refuses silent enterprise fallback, and RedactOAuthSecrets strips query params/passwords/JWTs', async () => {
        const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
        const activeConnectedRow = {
            ID: 'acct-connected-sf1',
            UserID: aliceUser.ID,
            TypeID: '1B9E7E5F-D31D-4E53-9F42-5C2A3B8E1A11',
            Type: 'Google',
            ExternalEmail: 'alice@contoso.com',
            TenantID: 'contoso.com',
            Status: 'Connected',
            ExpiresAt: new Date(nowMs - 60_000),
            LastError: null as string | null,
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJUserConnectedAccountEntity;
        const activeGoogleType = buildMockAccountTypeEntity('Google');
        const disabledGoogleType = buildMockAccountTypeEntity('Google', { IsEnabledForOrg: false });
        const googleBinding = buildMockAgentBinding('acct-connected-sf1');

        mockProvidersList.length = 0;
        mockProvidersList.push(buildDelegatedProviderEntity('Gmail'));
        AgentUserPolicyEngine.Instance.ClearCache();

        const emailAction = new ManageMyEmailInboxAction();

        // 1. Missing token vault row while Status === 'Connected' MUST refuse fallback
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: User Connected Account Types') {
                return { Success: true, Results: [activeGoogleType] };
            }
            if (params.EntityName === 'MJ: Communication Providers') {
                return { Success: true, Results: [buildDelegatedProviderEntity('Gmail')] };
            }
            if (params.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [buildPolicy()] };
            }
            if (params.EntityName === 'MJ: User Connected Accounts') {
                return { Success: true, Results: [activeConnectedRow] };
            }
            if (params.EntityName === 'MJ: User Connected Account Bindings') {
                return { Success: true, Results: [googleBinding] };
            }
            return { Success: true, Results: [] };
        });

        const missingTokRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(missingTokRes.Success).toBe(false);
        expect(missingTokRes.ResultCode).toBe('TOKEN_EXPIRED_REAUTH_REQUIRED');
        expect(missingTokRes.Message).toMatch(/token is missing/i);
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();

        // 2. Use-time policy denial (IsEnabledForOrg = 0 while user still has Status='Connected') MUST refuse fallback
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: User Connected Account Types') {
                return { Success: true, Results: [disabledGoogleType] };
            }
            if (params.EntityName === 'MJ: Communication Providers') {
                return { Success: true, Results: [buildDelegatedProviderEntity('Gmail')] };
            }
            if (params.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [buildPolicy()] };
            }
            if (params.EntityName === 'MJ: User Connected Accounts') {
                return { Success: true, Results: [activeConnectedRow] };
            }
            if (params.EntityName === 'MJ: User Connected Account Bindings') {
                return { Success: true, Results: [googleBinding] };
            }
            return { Success: true, Results: [] };
        });

        const policyDeniedRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(policyDeniedRes.Success).toBe(false);
        expect(policyDeniedRes.ResultCode).toBe('MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY');
        expect(policyDeniedRes.Message).toMatch(/disabled for this organization/i);
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();

        // 3. Refresh lease timeout while Status === 'Connected' MUST refuse fallback
        SetDelegatedOAuthRefreshLeaseProvider({
            TryAcquireLease: async () => false,
            ReleaseLease: async () => undefined,
        });
        try {
            const expiringTokRow = {
                ID: 'tok-lease-sf1',
                UserConnectedAccountID: 'acct-connected-sf1',
                RefreshCount: 1,
                EncryptedTokenJSON: JSON.stringify({
                    access_token: 'expired-tok',
                    refresh_token: 'still-valid-refresh',
                    expires_at: new Date(nowMs - 60_000).toISOString(),
                }),
            };
            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return { Success: true, Results: [activeGoogleType] };
                }
                if (params.EntityName === 'MJ: Communication Providers') {
                    return { Success: true, Results: [buildDelegatedProviderEntity('Gmail')] };
                }
                if (params.EntityName === 'MJ: AI Agent User Policies') {
                    return { Success: true, Results: [buildPolicy()] };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return { Success: true, Results: [activeConnectedRow] };
                }
                if (params.EntityName === 'MJ: User Connected Account Bindings') {
                    return { Success: true, Results: [googleBinding] };
                }
                if (params.EntityName === 'MJ: User Connected Account Tokens') {
                    return { Success: true, Results: [expiringTokRow] };
                }
                return { Success: true, Results: [] };
            });

            const leaseContendedRes = await emailAction.Run({
                Action: {} as RunActionParams['Action'],
                ContextUser: aliceUser,
                Context: { AgentID: 'agent-cos-id' },
                Filters: [],
                Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
            });
            expect(leaseContendedRes.Success).toBe(false);
            expect(leaseContendedRes.ResultCode).toBe('MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY');
            expect(leaseContendedRes.Message).toMatch(/refreshing|unavailable/i);
            expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();
        } finally {
            SetDelegatedOAuthRefreshLeaseProvider(null);
        }

        // 4. Connected-account RunView failure (LOW-1) MUST fail closed instead of falling back to enterprise
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: User Connected Account Types') {
                return { Success: true, Results: [activeGoogleType] };
            }
            if (params.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [buildPolicy()] };
            }
            if (params.EntityName === 'MJ: User Connected Accounts') {
                return { Success: false, ErrorMessage: 'db unavailable for access_token=tok_leak_9', Results: [] };
            }
            return { Success: true, Results: [] };
        });
        const infraErrorRes = await emailAction.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: aliceUser,
            Context: { AgentID: 'agent-cos-id' },
            Filters: [],
            Params: [{ Name: 'Operation', Value: 'ListMessages', Type: 'Input' }],
        });
        expect(infraErrorRes.Success).toBe(false);
        expect(infraErrorRes.ResultCode).toBe('MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY');
        expect(infraErrorRes.Message).not.toContain('tok_leak_9');
        expect(mockProviderInstance.GetMessages).not.toHaveBeenCalled();

        // 5. Expanded RedactOAuthSecrets strips passwords, client_ids, URL query & encoded params, JSON fields, and JWTs
        const rawLeak =
            'https://idp.test/cb?code=authcode999&token=secretTok&client_id=cid123&password=pw! encoded refresh_token%3Dencrt777 JSON {"client_secret":"sec123","refresh_token":"rt999","apikey":"ak888"} JWT eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sigpart123';
        const redacted = RedactOAuthSecrets(rawLeak);
        expect(redacted).not.toContain('authcode999');
        expect(redacted).not.toContain('secretTok');
        expect(redacted).not.toContain('cid123');
        expect(redacted).not.toContain('pw!');
        expect(redacted).not.toContain('encrt777');
        expect(redacted).not.toContain('sec123');
        expect(redacted).not.toContain('rt999');
        expect(redacted).not.toContain('ak888');
        expect(redacted).not.toContain('sigpart123');
    });

    it('allows SkipMailboxScopeCheck (Teams chat) to resolve delegated microsoft365 token even under UtilityMailboxesOnly while keeping mailbox resolution denied', async () => {
        const resolver = new DefaultUserDelegatedOAuthTokenResolver();
        const commProviderUtilityOnly = buildDelegatedProviderEntity('Microsoft Graph', {
            EnterpriseScopeMode: 'UtilityMailboxesOnly',
            AllowUserDelegatedOAuth: true,
            AllowedEmailDomains: 'contoso.com',
            AllowedOAuthTenantIDs: 'tenant-teams-1',
        });
        const msType = {
            ID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
            Name: 'Microsoft 365',
            Code: 'microsoft365',
            Status: 'Active',
            IsEnabledForOrg: true,
            OrgAppCredentialID: null,
        };
        const account = {
            ID: 'acct-alice-teams',
            UserID: aliceUser.ID,
            TypeID: msType.ID,
            Status: 'Connected',
            ExternalEmail: 'alice@contoso.com',
            TenantID: 'tenant-teams-1',
            GrantedScopes: 'ChannelMessage.Read.All Chat.Read Team.ReadBasic.All',
            ExpiresAt: new Date(Date.now() + 3600_000),
        };
        const binding = {
            ID: 'bind-alice-teams',
            UserConnectedAccountID: account.ID,
            UserID: aliceUser.ID,
            TargetEntityID: 'entity-ai-agents',
            TargetEntity: 'MJ: AI Agents',
            TargetRecordID: 'agent-cos-id',
            IsEnabled: true,
            AllowedScopesJSON: null,
        };
        const tokenRow = {
            ID: 'tok-alice-teams',
            UserConnectedAccountID: account.ID,
            EncryptedTokenJSON: JSON.stringify({
                access_token: 'teams-delegated-secret-token',
                scope: 'ChannelMessage.Read.All Chat.Read Team.ReadBasic.All',
            }),
        };

        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            switch (params.EntityName) {
                case 'MJ: User Connected Account Types':
                    return { Success: true, Results: [msType] };
                case 'MJ: User Connected Accounts':
                    return { Success: true, Results: [account] };
                case 'MJ: User Connected Account Bindings':
                    return { Success: true, Results: [binding] };
                case 'MJ: Communication Providers':
                    return { Success: true, Results: [commProviderUtilityOnly] };
                case 'MJ: User Connected Account Tokens':
                    return { Success: true, Results: [tokenRow] };
                default:
                    return { Success: true, Results: [] };
            }
        });

        const origTenant = process.env['OAUTH_MICROSOFT365_TENANT_ID'];
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = 'tenant-teams-1';
        try {
            // Default (mail/mailbox): UtilityMailboxesOnly MUST still deny delegated OAuth
            const mailDecision = await resolver.ResolveTokenDecisionForAccountType('microsoft365', aliceUser, undefined, {
                AgentId: 'agent-cos-id',
                RequiredScopes: ['ChannelMessage.Read.All'],
                RequireExplicitBinding: true,
            });
            expect(mailDecision.Status).toBe('denied');

            // Teams chat (SkipMailboxScopeCheck: true): MUST resolve user's delegated microsoft365 token
            const teamsDecision = await resolver.ResolveTokenDecisionForAccountType('microsoft365', aliceUser, undefined, {
                AgentId: 'agent-cos-id',
                RequiredScopes: ['ChannelMessage.Read.All'],
                RequireExplicitBinding: true,
                SkipMailboxScopeCheck: true,
            });
            expect(teamsDecision.Status).toBe('resolved');
            if (teamsDecision.Status === 'resolved') {
                expect(teamsDecision.Token.AccessToken).toBe('teams-delegated-secret-token');
                expect(teamsDecision.Token.AccountTypeCode).toBe('microsoft365');
            }
        } finally {
            if (origTenant === undefined) delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
            else process.env['OAUTH_MICROSOFT365_TENANT_ID'] = origTenant;
        }
    });
});
