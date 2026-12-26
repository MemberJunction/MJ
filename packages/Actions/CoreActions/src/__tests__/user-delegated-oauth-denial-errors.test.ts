import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    MJAIAgentUserPolicyEntity,
    MJCommunicationProviderEntity,
} from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    type InvokeUICommand,
    type OpenResourceCommand,
} from '@memberjunction/ai-core-plus';
import type { BaseCommunicationProvider, CommunicationStructuredError } from '@memberjunction/communication-types';

const {
    mockGetProvider,
    mockProvidersList,
    mockRunViewFn,
    COS_AGENT_ID,
    PEPPER_AGENT_ID,
    ALICE_USER_ID,
    M365_TYPE_ID,
    M365_ACCT_ID,
} = vi.hoisted(() => ({
    mockGetProvider: vi.fn(),
    mockProvidersList: [] as MJCommunicationProviderEntity[],
    mockRunViewFn: vi.fn(),
    COS_AGENT_ID: '11111111-1111-4111-8111-111111111111',
    PEPPER_AGENT_ID: '22222222-2222-4222-8222-222222222222',
    ALICE_USER_ID: '33333333-3333-4333-8333-333333333333',
    M365_TYPE_ID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
    M365_ACCT_ID: '44444444-4444-4444-8444-444444444444',
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        RunView = mockRunViewFn;
        static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
    }
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        RunView: MockRunView,
        Metadata: class {
            static Provider = {
                EntityByName: (name: string) =>
                    name === 'MJ: AI Agents' ? { ID: 'entity-ai-agents', Name: 'MJ: AI Agents' } : undefined,
            } as unknown as IMetadataProvider;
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

vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            getCredential: vi.fn().mockRejectedValue(new Error('no_cred')),
        },
    },
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            Agents: [
                {
                    ID: COS_AGENT_ID,
                    Name: 'Chief of Staff',
                    BaseAgentID: null,
                    OwnerUserID: null,
                },
                {
                    ID: PEPPER_AGENT_ID,
                    Name: 'Pepper',
                    BaseAgentID: COS_AGENT_ID,
                    OwnerUserID: ALICE_USER_ID,
                },
            ],
            GetAgentInheritanceChain: (id: string) =>
                id === PEPPER_AGENT_ID
                    ? [
                          { ID: COS_AGENT_ID, Name: 'Chief of Staff', BaseAgentID: null },
                          { ID: PEPPER_AGENT_ID, Name: 'Pepper', BaseAgentID: COS_AGENT_ID },
                      ]
                    : [{ ID: COS_AGENT_ID, Name: 'Chief of Staff', BaseAgentID: null }],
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
    GetMyCalendarAndAvailabilityAction,
    ManageMyEmailInboxAction,
    VerifyMyCommunicationCapabilitiesAction,
} from '../custom/ai/user-scoped-communication.action';
import { DefaultUserDelegatedOAuthTokenResolver } from '../custom/ai/user-delegated-oauth-resolver';
import {
    BuildActionableCommandForStructuredError,
    BuildOpenAgentGovernanceCommand,
    BuildOpenConnectedAccountsCommand,
} from '../custom/ai/communication-structured-error.helper';
import {
    ListConnectedChatChannelsAction,
    ReadConnectedChatMessagesAction,
} from '../custom/communication/connected-chat-read.action';

const ALICE: UserInfo = {
    ID: ALICE_USER_ID,
    Name: 'Alice Executive',
    Email: 'alice@contoso.com',
    IsActive: true,
} as UserInfo;

function buildM365AccountType(overrides: Partial<{ IsEnabledForOrg: boolean; Status: 'Active' | 'Disabled' }> = {}) {
    return {
        ID: M365_TYPE_ID,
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

function buildConnectedM365Account(grantedScopes = 'openid profile Mail.Read Calendars.Read ChannelMessage.Read.All') {
    return {
        ID: M365_ACCT_ID,
        UserID: ALICE_USER_ID,
        TypeID: M365_TYPE_ID,
        Type: 'Microsoft 365',
        Status: 'Connected',
        ExternalEmail: 'alice@contoso.com',
        TenantID: 'tenant-contoso-1',
        GrantedScopes: grantedScopes,
        ExpiresAt: new Date(Date.now() + 3600_000),
        LastError: null,
    };
}

function buildValidTokenRow() {
    return {
        ID: 'tok-m365-valid-1',
        UserConnectedAccountID: M365_ACCT_ID,
        RefreshCount: 0,
        EncryptedTokenJSON: JSON.stringify({
            access_token: 'valid-m365-access-token',
            refresh_token: 'valid-m365-refresh-token',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            scope: 'openid profile Mail.Read Calendars.Read ChannelMessage.Read.All',
        }),
    };
}

function buildAgentBinding(agentId: string, options: { IsEnabled?: boolean; AllowedScopesJSON?: string | null } = {}) {
    return {
        ID: `bind-${agentId}`,
        UserConnectedAccountID: M365_ACCT_ID,
        UserID: ALICE_USER_ID,
        TargetEntityID: 'entity-ai-agents',
        TargetEntity: 'MJ: AI Agents',
        TargetRecordID: agentId,
        IsEnabled: options.IsEnabled ?? true,
        AllowedScopesJSON: options.AllowedScopesJSON ?? null,
    };
}

function buildCommProvider(
    overrides: Partial<{
        AllowUserDelegatedOAuth: boolean;
        AllowedEmailDomains: string | null;
        AllowedOAuthTenantIDs: string | null;
        EnterpriseScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
    }> = {}
): MJCommunicationProviderEntity {
    return {
        ID: 'prov-msgraph',
        Name: 'Microsoft Graph',
        Status: 'Active',
        SupportsCalendar: true,
        SupportsFreeBusy: true,
        EnterpriseScopeMode: 'SecurityGroupScoped',
        AllowUserDelegatedOAuth: true,
        AllowedEmailDomains: 'contoso.com',
        AllowedOAuthTenantIDs: 'tenant-contoso-1',
        ...overrides,
    } as unknown as MJCommunicationProviderEntity;
}

function buildPolicy(agentId: string): MJAIAgentUserPolicyEntity {
    return {
        ID: `policy-${agentId}`,
        AgentID: agentId,
        UserID: ALICE_USER_ID,
        Status: 'Active',
        EmailChannelMode: 'DraftOnly',
        CalendarChannelMode: 'ReadOnly',
        PhoneChannelMode: 'Disabled',
        MessagingChannelMode: 'Enabled',
        RequireApprovalForExternalComms: true,
    } as unknown as MJAIAgentUserPolicyEntity;
}

function makeActionParams(entries: Record<string, unknown>, agentId: string = PEPPER_AGENT_ID): RunActionParams {
    const params: ActionParam[] = Object.entries(entries).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input',
    }));
    return {
        Action: { Name: 'TestAction' } as RunActionParams['Action'],
        ContextUser: ALICE,
        Context: { AgentID: agentId },
        Filters: [],
        Params: params,
    };
}

function getOutput(params: RunActionParams | { Params?: ActionParam[] }, name: string): unknown {
    return params.Params?.find((p) => p.Name.toLowerCase() === name.toLowerCase())?.Value;
}

describe('Truthful OAuth binding, scope, and policy denial diagnostics + 1-click CTAs', () => {
    const providerStub = {
        supportsOperation: vi.fn(() => true),
        VerifyMailboxAccess: vi.fn().mockResolvedValue({ CanReadMail: true, CanReadCalendar: true }),
        GetMessages: vi.fn().mockResolvedValue({ Success: true, Messages: [] }),
        GetEvents: vi.fn().mockResolvedValue({ Success: true, Events: [] }),
    } as unknown as BaseCommunicationProvider;

    beforeEach(() => {
        vi.clearAllMocks();
        AgentUserPolicyEngine.Instance.ClearCache();
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = null;
        mockProvidersList.length = 0;
        mockProvidersList.push(buildCommProvider());
        mockGetProvider.mockReturnValue(providerStub);
    });

    afterEach(() => {
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = null;
    });

    function setupLivePepperUnboundScenario(bindings: unknown[], overrides?: {
        accountType?: ReturnType<typeof buildM365AccountType>;
        commProvider?: MJCommunicationProviderEntity;
    }): void {
        const accountType = overrides?.accountType ?? buildM365AccountType();
        const commProvider = overrides?.commProvider ?? buildCommProvider();
        mockProvidersList.length = 0;
        mockProvidersList.push(commProvider);

        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            switch (params.EntityName) {
                case 'MJ: AI Agent User Policies':
                    return { Success: true, Results: [buildPolicy(COS_AGENT_ID)] };
                case 'MJ: User Connected Account Types':
                    return { Success: true, Results: [accountType] };
                case 'MJ: User Connected Accounts':
                    return { Success: true, Results: [buildConnectedM365Account()] };
                case 'MJ: User Connected Account Bindings':
                    return { Success: true, Results: bindings };
                case 'MJ: Communication Providers':
                    return { Success: true, Results: [commProvider] };
                case 'MJ: User Connected Account Tokens':
                    return { Success: true, Results: [buildValidTokenRow()] };
                default:
                    return { Success: true, Results: [] };
            }
        });
    }

    it('returns truthful AGENT_NOT_BOUND + 1-click ActionableCommandJSON (NEVER "refreshing") when Chief of Staff is bound but derived instance Pepper is not', async () => {
        // Exact live bug scenario: M365 is connected with a valid token, Chief of Staff is bound, Pepper is NOT bound.
        setupLivePepperUnboundScenario([buildAgentBinding(COS_AGENT_ID, { IsEnabled: true })]);

        // 1. Direct resolver decision preserves exact denial reason and metadata
        const resolver = new DefaultUserDelegatedOAuthTokenResolver();
        const decision = await resolver.ResolveTokenDecisionForAccountType('microsoft365', ALICE, undefined, {
            AgentId: PEPPER_AGENT_ID,
            RequiredScopes: ['Mail.Read'],
            RequireExplicitBinding: true,
        });
        expect(decision.Status).toBe('denied');
        if (decision.Status === 'denied') {
            expect(decision.Reason).toBe('not_bound_or_disabled');
            expect(decision.Provider).toBe('Microsoft 365');
            expect(decision.AccountTypeCode).toBe('microsoft365');
        }

        // 2. InspectBrokenDelegatedConnection with AgentId (even without precomputed DenialReason) NEVER claims refreshing
        const broken = await resolver.InspectBrokenDelegatedConnection('Microsoft Graph', ALICE, undefined, {
            AgentId: PEPPER_AGENT_ID,
            AgentName: 'Pepper',
            RequiredScopes: ['Mail.Read'],
            RequireExplicitBinding: true,
        });
        expect(broken).not.toBeNull();
        expect(broken?.DenialReason).toBe('not_bound_or_disabled');
        expect(broken?.FailureDetail).toContain("Agent 'Pepper'");
        expect(broken?.FailureDetail).toContain('Microsoft 365');
        expect(broken?.FailureDetail).not.toMatch(/refreshing/i);

        // 3. ManageMyEmailInboxAction returns AGENT_NOT_BOUND + ActionableCommandJSON pointing to My Agents -> Connected Accounts
        const emailAction = new ManageMyEmailInboxAction();
        const emailParams = makeActionParams({ Operation: 'ListMessages' }, PEPPER_AGENT_ID);
        const emailRes = await emailAction.Run(emailParams);

        expect(emailRes.Success).toBe(false);
        expect(emailRes.ResultCode).toBe('AGENT_NOT_BOUND');
        expect(emailRes.Message).toContain("Agent 'Pepper'");
        expect(emailRes.Message).toContain('Microsoft 365');
        expect(emailRes.Message).not.toMatch(/refreshing/i);

        const emailCmd = JSON.parse(String(getOutput(emailParams, 'ActionableCommandJSON'))) as OpenResourceCommand;
        expect(emailCmd.type).toBe('open:resource');
        expect(emailCmd.resourceType).toBe('NavItem');
        expect(emailCmd.entityName).toBe('My Agents');
        expect(emailCmd.resourceId).toBe('Agents');
        expect(emailCmd.parameters).toEqual({ agent: PEPPER_AGENT_ID, tab: 'connected-accounts' });
        expect(emailCmd.label).toContain('Pepper');
        expect(emailCmd.label).toContain('Microsoft 365');

        // 4. GetMyCalendarAndAvailabilityAction returns the same truthful AGENT_NOT_BOUND + CTA
        const calAction = new GetMyCalendarAndAvailabilityAction();
        const calParams = makeActionParams({ Operation: 'GetEvents' }, PEPPER_AGENT_ID);
        const calRes = await calAction.Run(calParams);

        expect(calRes.Success).toBe(false);
        expect(calRes.ResultCode).toBe('AGENT_NOT_BOUND');
        expect(calRes.Message).toContain("Agent 'Pepper'");
        expect(calRes.Message).not.toMatch(/refreshing/i);
        expect(getOutput(calParams, 'ActionableCommandJSON')).toBeTruthy();

        // 5. VerifyMyCommunicationCapabilitiesAction surfaces AGENT_NOT_BOUND + ActionableCommand on gate reports
        const verifyAction = new VerifyMyCommunicationCapabilitiesAction();
        const verifyParams = makeActionParams({}, PEPPER_AGENT_ID);
        const verifyRes = await verifyAction.Run(verifyParams);
        expect(verifyRes.Success).toBe(true);
        const report = getOutput(verifyParams, 'CapabilitiesReport') as {
            EnterpriseProviders: Array<{
                MailReadGate: { Allowed: boolean; ReasonCode: string; Message: string; ActionableCommand?: OpenResourceCommand };
                CalendarGate: { Allowed: boolean; ReasonCode: string; Message: string; ActionableCommand?: OpenResourceCommand };
            }>;
        };
        expect(report.EnterpriseProviders[0].MailReadGate.Allowed).toBe(false);
        expect(report.EnterpriseProviders[0].MailReadGate.ReasonCode).toBe('AGENT_NOT_BOUND');
        expect(report.EnterpriseProviders[0].MailReadGate.Message).not.toMatch(/refreshing/i);
        expect(report.EnterpriseProviders[0].MailReadGate.ActionableCommand?.type).toBe('open:resource');
        expect(report.EnterpriseProviders[0].CalendarGate.ReasonCode).toBe('AGENT_NOT_BOUND');
    });

    it('returns truthful AGENT_NOT_BOUND + ActionableCommandJSON when account has zero bindings (binding_required) or a paused binding', async () => {
        // Zero bindings -> binding_required
        setupLivePepperUnboundScenario([]);
        const emailAction = new ManageMyEmailInboxAction();
        const zeroParams = makeActionParams({ Operation: 'ListMessages' }, PEPPER_AGENT_ID);
        const zeroRes = await emailAction.Run(zeroParams);

        expect(zeroRes.Success).toBe(false);
        expect(zeroRes.ResultCode).toBe('AGENT_NOT_BOUND');
        expect(zeroRes.Message).toContain("Agent 'Pepper'");
        expect(zeroRes.Message).not.toMatch(/refreshing/i);
        expect(getOutput(zeroParams, 'ActionableCommandJSON')).toBeTruthy();

        // Disabled/paused binding -> not_bound_or_disabled
        setupLivePepperUnboundScenario([buildAgentBinding(PEPPER_AGENT_ID, { IsEnabled: false })]);
        const pausedParams = makeActionParams({ Operation: 'ListMessages' }, PEPPER_AGENT_ID);
        const pausedRes = await emailAction.Run(pausedParams);

        expect(pausedRes.Success).toBe(false);
        expect(pausedRes.ResultCode).toBe('AGENT_NOT_BOUND');
        expect(pausedRes.Message).toContain("Agent 'Pepper'");
        expect(pausedRes.Message).not.toMatch(/refreshing/i);
        expect(getOutput(pausedParams, 'ActionableCommandJSON')).toBeTruthy();
    });

    it('returns exact missing scope(s) + INSUFFICIENT_PROVIDER_SCOPES + ActionableCommandJSON on scope_denied (NEVER "refreshing")', async () => {
        // Pepper IS bound to Microsoft 365, but AllowedScopesJSON only permits Calendars.ReadWrite (denies Mail.ReadWrite)
        setupLivePepperUnboundScenario([
            buildAgentBinding(PEPPER_AGENT_ID, {
                IsEnabled: true,
                AllowedScopesJSON: JSON.stringify(['Calendars.ReadWrite']),
            }),
        ]);

        const emailAction = new ManageMyEmailInboxAction();
        const emailParams = makeActionParams({ Operation: 'ListMessages' }, PEPPER_AGENT_ID);
        const res = await emailAction.Run(emailParams);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(res.Message).toContain("Agent 'Pepper'");
        expect(res.Message).toContain('Mail.ReadWrite');
        expect(res.Message).not.toMatch(/refreshing/i);

        const structured = JSON.parse(String(getOutput(emailParams, 'StructuredErrorJSON'))) as CommunicationStructuredError;
        expect(structured.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(structured.MissingScopes).toEqual(['Mail.ReadWrite']);

        const cmd = JSON.parse(String(getOutput(emailParams, 'ActionableCommandJSON'))) as OpenResourceCommand;
        expect(cmd.type).toBe('open:resource');
        expect(cmd.resourceType).toBe('NavItem');
        expect(cmd.entityName).toBe('My Agents');
        expect(cmd.resourceId).toBe('Agents');
        expect(cmd.parameters).toEqual({ agent: PEPPER_AGENT_ID, tab: 'connected-accounts' });
    });

    it('returns truthful error + ActionableCommandJSON on invalid_binding_scopes (NEVER "refreshing")', async () => {
        setupLivePepperUnboundScenario([
            buildAgentBinding(PEPPER_AGENT_ID, {
                IsEnabled: true,
                AllowedScopesJSON: '{not-valid-json',
            }),
        ]);

        const emailAction = new ManageMyEmailInboxAction();
        const emailParams = makeActionParams({ Operation: 'ListMessages' }, PEPPER_AGENT_ID);
        const res = await emailAction.Run(emailParams);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('AGENT_NOT_BOUND');
        expect(res.Message).toMatch(/scope configuration.*invalid/i);
        expect(res.Message).not.toMatch(/refreshing/i);
        expect(getOutput(emailParams, 'ActionableCommandJSON')).toBeTruthy();
    });

    it('never emits "refreshing" on communication_provider_policy_denied or type_disabled', async () => {
        // communication_provider_policy_denied (domain mismatch on account vs commProvider.AllowedEmailDomains)
        setupLivePepperUnboundScenario([buildAgentBinding(PEPPER_AGENT_ID, { IsEnabled: true })], {
            commProvider: buildCommProvider({ AllowedEmailDomains: 'other-corp.com' }),
        });

        const emailAction = new ManageMyEmailInboxAction();
        const policyParams = makeActionParams({ Operation: 'ListMessages' }, PEPPER_AGENT_ID);
        const policyRes = await emailAction.Run(policyParams);

        expect(policyRes.Success).toBe(false);
        expect(policyRes.ResultCode).toBe('MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY');
        expect(policyRes.Message).toMatch(/organization communication policy/i);
        expect(policyRes.Message).not.toMatch(/refreshing/i);

        // type_disabled
        setupLivePepperUnboundScenario([buildAgentBinding(PEPPER_AGENT_ID, { IsEnabled: true })], {
            accountType: buildM365AccountType({ IsEnabledForOrg: false }),
        });
        const disabledParams = makeActionParams({ Operation: 'ListMessages' }, PEPPER_AGENT_ID);
        const disabledRes = await emailAction.Run(disabledParams);

        expect(disabledRes.Success).toBe(false);
        expect(disabledRes.ResultCode).toBe('MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY');
        expect(disabledRes.Message).toMatch(/disabled for this organization/i);
        expect(disabledRes.Message).not.toMatch(/refreshing/i);
    });

    it('returns truthful binding/scope errors + ActionableCommandJSON from connected chat actions (Teams)', async () => {
        setupLivePepperUnboundScenario([buildAgentBinding(COS_AGENT_ID, { IsEnabled: true })]);

        const listChatAction = new ListConnectedChatChannelsAction();
        const listParams = makeActionParams({ Provider: 'teams' }, PEPPER_AGENT_ID);
        const listRes = await listChatAction.Run(listParams);

        expect(listRes.Success).toBe(false);
        expect(listRes.ResultCode).toBe('NOT_AUTHORIZED');
        expect(listRes.Message).toContain("Agent 'Pepper'");
        expect(listRes.Message).toContain('Microsoft Teams');
        expect(listRes.Message).not.toMatch(/refreshing/i);

        const chatCmd = JSON.parse(String(getOutput(listRes, 'ActionableCommandJSON'))) as OpenResourceCommand;
        expect(chatCmd.type).toBe('open:resource');
        expect(chatCmd.resourceType).toBe('NavItem');
        expect(chatCmd.entityName).toBe('My Agents');
        expect(chatCmd.resourceId).toBe('Agents');
        expect(chatCmd.parameters).toEqual({ agent: PEPPER_AGENT_ID, tab: 'connected-accounts' });

        // ReadConnectedChatMessagesAction on scope_denied
        setupLivePepperUnboundScenario([
            buildAgentBinding(PEPPER_AGENT_ID, {
                IsEnabled: true,
                AllowedScopesJSON: JSON.stringify(['Mail.Read']),
            }),
        ]);
        const readChatAction = new ReadConnectedChatMessagesAction();
        const readParams = makeActionParams({ Provider: 'teams', ChannelID: 'team-1::chan-1' }, PEPPER_AGENT_ID);
        const readRes = await readChatAction.Run(readParams);

        expect(readRes.Success).toBe(false);
        expect(readRes.ResultCode).toBe('INSUFFICIENT_SCOPES');
        expect(readRes.Message).toContain('ChannelMessage.Read.All');
        expect(readRes.Message).not.toMatch(/refreshing/i);
        expect(getOutput(readRes, 'ActionableCommandJSON')).toBeTruthy();

        // Missing connected account emits invoke:handler connect CTA
        const noAccountAction = new ListConnectedChatChannelsAction({
            TokenResolver: {
                ResolveTokenDecisionForAccountType: vi.fn().mockResolvedValue({ Status: 'no_account' }),
            },
        });
        const noAcctParams = makeActionParams({ Provider: 'teams' }, PEPPER_AGENT_ID);
        const noAcctRes = await noAccountAction.Run(noAcctParams);
        expect(noAcctRes.Success).toBe(false);
        expect(noAcctRes.ResultCode).toBe('NOT_CONNECTED');
        const connectCmd = JSON.parse(String(getOutput(noAcctRes, 'ActionableCommandJSON'))) as InvokeUICommand;
        expect(connectCmd.type).toBe('invoke:handler');
        expect(connectCmd.handler).toBe('connected-accounts:oauth-consent');
    });

    it('returns truthful AGENT_NOT_BOUND + ActionableCommandJSON even through a legacy resolver lacking ResolveTokenDecisionForCommunicationProvider', async () => {
        setupLivePepperUnboundScenario([buildAgentBinding(COS_AGENT_ID, { IsEnabled: true })]);
        const realResolver = new DefaultUserDelegatedOAuthTokenResolver();
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn().mockResolvedValue(null),
            InspectBrokenDelegatedConnection: (prov, user, md, opts) =>
                realResolver.InspectBrokenDelegatedConnection(prov, user, md, opts),
        };

        const emailAction = new ManageMyEmailInboxAction();
        const emailParams = makeActionParams({ Operation: 'ListMessages' }, PEPPER_AGENT_ID);
        const res = await emailAction.Run(emailParams);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('AGENT_NOT_BOUND');
        expect(res.Message).toContain("Agent 'Pepper'");
        expect(res.Message).not.toMatch(/refreshing/i);
        expect(getOutput(emailParams, 'ActionableCommandJSON')).toBeTruthy();
    });

    it('builds valid verified Explorer open:resource commands for Connected Accounts and Agent Governance', () => {
        const withAgent = BuildOpenConnectedAccountsCommand({
            AgentId: PEPPER_AGENT_ID,
            AgentName: 'Pepper',
            ProviderDisplayName: 'Microsoft 365',
            Purpose: 'grant_access',
        });
        expect(withAgent).toEqual({
            type: 'open:resource',
            label: 'Grant Pepper Access to Microsoft 365',
            icon: 'fa-plug-circle-bolt',
            resourceType: 'NavItem',
            entityName: 'My Agents',
            resourceId: 'Agents',
            parameters: { agent: PEPPER_AGENT_ID, tab: 'connected-accounts' },
        });

        const withoutAgent = BuildOpenConnectedAccountsCommand({ ProviderDisplayName: 'Google' });
        expect(withoutAgent).toEqual({
            type: 'open:resource',
            label: 'Open My Connected Accounts (Google)',
            icon: 'fa-plug-circle-bolt',
            resourceType: 'App',
            resourceId: 'My Connected Accounts',
        });

        const govCmd = BuildOpenAgentGovernanceCommand({ AgentId: PEPPER_AGENT_ID, AgentName: 'Pepper' });
        expect(govCmd).toEqual({
            type: 'open:resource',
            label: 'Open Pepper Governance',
            icon: 'fa-shield-halved',
            resourceType: 'NavItem',
            entityName: 'My Agents',
            resourceId: 'Agents',
            parameters: { agent: PEPPER_AGENT_ID, tab: 'governance' },
        });

        // Org-level policy denials must NOT emit a misleading user governance CTA
        const orgBlocked = BuildActionableCommandForStructuredError({
            Code: 'CHANNEL_POLICY_BLOCKED',
            Message: 'Disabled for org',
            UserActionMessage: 'Disabled for org',
            RemediationKind: 'update_agent_policy',
            PolicyField: 'CommunicationProviderPolicy',
        });
        expect(orgBlocked).toBeNull();

        // User-level governance denials DO emit the Governance CTA
        const userBlocked = BuildActionableCommandForStructuredError(
            {
                Code: 'CHANNEL_POLICY_BLOCKED',
                Message: 'Inbox organization is off',
                UserActionMessage: 'Enable allowInboxOrganization',
                RemediationKind: 'update_agent_policy',
                PolicyField: 'allowInboxOrganization',
            },
            { AgentId: PEPPER_AGENT_ID, AgentName: 'Pepper' }
        );
        expect(userBlocked).toEqual(govCmd);
    });
});
