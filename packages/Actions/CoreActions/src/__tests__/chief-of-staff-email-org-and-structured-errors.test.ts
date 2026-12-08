import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity, MJCommunicationProviderEntity } from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    type InvokeUICommand,
} from '@memberjunction/ai-core-plus';
import { LocalJsonCommunicationProvider, MJ_MOCK_COMM_DIR_ENV } from '@memberjunction/communication-engine';
import type { BaseCommunicationProvider, CommunicationStructuredError } from '@memberjunction/communication-types';

const { mockGetProvider, mockProvidersList, mockRunViewFn, mockGetEntityObjectFn } = vi.hoisted(() => ({
    mockGetProvider: vi.fn(),
    mockProvidersList: [] as MJCommunicationProviderEntity[],
    mockRunViewFn: vi.fn(),
    mockGetEntityObjectFn: vi.fn(),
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
            static Provider = {} as IMetadataProvider;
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
    GetMyCalendarAndAvailabilityAction,
    ManageMyCalendarEventAction,
    ManageMyEmailInboxAction,
    VerifyMyCommunicationCapabilitiesAction,
} from '../custom/ai/user-scoped-communication.action';

const ALICE: UserInfo = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Alice Executive',
    Email: 'alice@company.com',
} as UserInfo;

function makeParams(entries: Record<string, unknown>, context?: Record<string, unknown>): RunActionParams {
    const params: ActionParam[] = Object.entries(entries).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input',
    }));
    return {
        Action: { Name: 'TestAction' } as RunActionParams['Action'],
        ContextUser: ALICE,
        Params: params,
        Provider: { GetEntityObject: mockGetEntityObjectFn } as unknown as IMetadataProvider,
        Context: context ?? { AgentID: 'agent-cos-id' },
    } as RunActionParams;
}

function getOutput(params: RunActionParams, name: string): unknown {
    return params.Params.find((p) => p.Name.toLowerCase() === name.toLowerCase())?.Value;
}

describe('Manage My Email Inbox organization & structured OAuth consent errors', () => {
    let tempDir: string;
    let prevMockDir: string | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = null;
        mockProvidersList.length = 0;
        prevMockDir = process.env[MJ_MOCK_COMM_DIR_ENV];
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-cos-org-'));
        process.env[MJ_MOCK_COMM_DIR_ENV] = tempDir;
    });

    afterEach(() => {
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = null;
        if (prevMockDir === undefined) {
            delete process.env[MJ_MOCK_COMM_DIR_ENV];
        } else {
            process.env[MJ_MOCK_COMM_DIR_ENV] = prevMockDir;
        }
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    function mockPolicyAndEmailSettings(
        policy: Partial<MJAIAgentUserPolicyEntity>,
        emailSettings: Record<string, unknown> | null
    ): void {
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockResolvedValue({
            status: 'found',
            policy: {
                ID: '22222222-2222-4222-8222-222222222222',
                Status: 'Active',
                EmailChannelMode: 'DraftOnly',
                CalendarChannelMode: 'Autonomous',
                RequireApprovalForExternalComms: true,
                RequireApprovalForDestructiveActions: true,
                ...policy,
            } as MJAIAgentUserPolicyEntity,
        });

        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: AI Agent User Policy Communication Channels') {
                return {
                    Success: true,
                    Results: emailSettings
                        ? [
                              {
                                  CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                                  CommunicationProviderID: null,
                                  Mode: 'Draft Only',
                                  SettingsJSON: JSON.stringify(emailSettings),
                              },
                          ]
                        : [],
                };
            }
            return { Success: true, Results: [] };
        });
    }

    it('blocks inbox organization with CHANNEL_POLICY_BLOCKED when allowInboxOrganization is false/unset', async () => {
        mockPolicyAndEmailSettings({ EmailChannelMode: 'DraftOnly' }, null);
        const action = new ManageMyEmailInboxAction();
        const runParams = makeParams({ Operation: 'CreateFolder', FolderName: 'VIP' });

        const result = await action.Run(runParams);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('CHANNEL_POLICY_BLOCKED');
        expect(getOutput(runParams, 'ErrorCode')).toBe('CHANNEL_POLICY_BLOCKED');
        const structured = JSON.parse(String(getOutput(runParams, 'StructuredErrorJSON'))) as CommunicationStructuredError;
        expect(structured.Code).toBe('CHANNEL_POLICY_BLOCKED');
        expect(structured.PolicyField).toBe('allowInboxOrganization');
        expect(structured.RemediationKind).toBe('update_agent_policy');
    });

    it('permits CreateFolder, batch MoveMessage, ArchiveMessage, and MarkAsRead orthogonally while EmailChannelMode=DraftOnly', async () => {
        mockPolicyAndEmailSettings({ EmailChannelMode: 'DraftOnly' }, { allowInboxOrganization: true });
        const localProvider = new LocalJsonCommunicationProvider();
        mockGetProvider.mockReturnValue(localProvider);

        const action = new ManageMyEmailInboxAction();

        // 1. List seeded messages to grab IDs
        const listParams = makeParams({ Operation: 'ListMessages', MaxMessages: 10 });
        const listRes = await action.Run(listParams);
        expect(listRes.Success).toBe(true);
        const messages = getOutput(listParams, 'Messages') as Array<{ ExternalSystemRecordID: string }>;
        expect(messages.length).toBeGreaterThanOrEqual(2);
        const [id1, id2] = messages.map((m) => m.ExternalSystemRecordID);

        // 2. CreateFolder (idempotent)
        const createParams = makeParams({ Operation: 'CreateFolder', FolderName: 'Finance' });
        const createRes = await action.Run(createParams);
        expect(createRes.Success).toBe(true);
        expect(getOutput(createParams, 'AlreadyExisted')).toBe(false);

        // 3. Batch MoveMessage by DestinationFolderName with CreateFolderIfMissing
        const moveParams = makeParams({
            Operation: 'MoveMessage',
            MessageIDs: [id1, id2],
            DestinationFolderName: 'Briefing/2026',
            CreateFolderIfMissing: true,
        });
        const moveRes = await action.Run(moveParams);
        expect(moveRes.Success).toBe(true);
        expect(getOutput(moveParams, 'AffectedCount')).toBe(2);

        // 4. Batch MarkAsRead (mark unread via alias)
        const markParams = makeParams({
            Operation: 'MarkAsUnread',
            MessageIDs: [id1, id2],
        });
        const markRes = await action.Run(markParams);
        expect(markRes.Success).toBe(true);
        expect(getOutput(markParams, 'AffectedCount')).toBe(2);

        // 5. Batch ArchiveMessage
        const archiveParams = makeParams({
            Operation: 'ArchiveMessage',
            MessageIDs: [id1, id2],
        });
        const archiveRes = await action.Run(archiveParams);
        expect(archiveRes.Success).toBe(true);
        expect(getOutput(archiveParams, 'AffectedCount')).toBe(2);
    });

    it('blocks DeleteMessage with CHANNEL_POLICY_BLOCKED when only allowInboxOrganization=true, and requires bound approval when allowInboxDelete=true', async () => {
        mockPolicyAndEmailSettings(
            { EmailChannelMode: 'DraftOnly', RequireApprovalForDestructiveActions: true },
            { allowInboxOrganization: true }
        );

        const action = new ManageMyEmailInboxAction();
        const deniedParams = makeParams({
            Operation: 'DeleteMessage',
            MessageIDs: ['msg-1', 'msg-2'],
        });
        const deniedRes = await action.Run(deniedParams);
        expect(deniedRes.Success).toBe(false);
        expect(deniedRes.ResultCode).toBe('CHANNEL_POLICY_BLOCKED');
        const deniedStructured = JSON.parse(
            String(getOutput(deniedParams, 'StructuredErrorJSON'))
        ) as CommunicationStructuredError;
        expect(deniedStructured.PolicyField).toBe('allowInboxDelete');

        mockPolicyAndEmailSettings(
            { EmailChannelMode: 'DraftOnly', RequireApprovalForDestructiveActions: true },
            { allowInboxOrganization: true, allowInboxDelete: true }
        );
        mockGetEntityObjectFn.mockResolvedValue({
            ID: 'req-delete-1',
            Save: vi.fn().mockResolvedValue(true),
        });

        const delParams = makeParams({
            Operation: 'DeleteMessage',
            MessageIDs: ['msg-1', 'msg-2'],
        });
        const delRes = await action.Run(delParams);

        expect(delRes.Success).toBe(true);
        expect(delRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(getOutput(delParams, 'ApprovalRequestID')).toBe('req-delete-1');
    });

    it('strictly denies inbox organization when EmailChannelMode is Disabled even if allowInboxOrganization=true', async () => {
        mockPolicyAndEmailSettings({ EmailChannelMode: 'Disabled' }, { allowInboxOrganization: true });
        const action = new ManageMyEmailInboxAction();
        const runParams = makeParams({ Operation: 'CreateFolder', FolderName: 'VIP' });
        const result = await action.Run(runParams);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('CHANNEL_POLICY_BLOCKED');
        const structured = JSON.parse(
            String(getOutput(runParams, 'StructuredErrorJSON'))
        ) as CommunicationStructuredError;
        expect(structured.PolicyField).toBe('EmailChannelMode');
    });

    it('fails fast with INSUFFICIENT_PROVIDER_SCOPES and invoke:handler ActionableCommandJSON when delegated Mail.ReadWrite is missing', async () => {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        mockPolicyAndEmailSettings({ EmailChannelMode: 'DraftOnly' }, { allowInboxOrganization: true });

        mockProvidersList.push({
            ID: 'prov-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            SupportsCalendar: true,
            EnterpriseScopeMode: 'TenantWide',
            AllowUserDelegatedOAuth: true,
        } as MJCommunicationProviderEntity);

        const providerStub = {
            supportsOperation: vi.fn((op: string) => op === 'VerifyMailboxAccess' || op === 'MoveMessage'),
            VerifyMailboxAccess: vi.fn().mockResolvedValue({ CanReadMail: true, CanReadCalendar: true }),
            MoveMessage: vi.fn(),
        } as unknown as BaseCommunicationProvider;
        mockGetProvider.mockReturnValue(providerStub);

        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(),
            ResolveTokenDecisionForCommunicationProvider: vi.fn().mockResolvedValue({
                Status: 'resolved',
                Token: {
                    Provider: 'Microsoft 365',
                    AccountTypeCode: 'microsoft365',
                    TypeID: 'type-ms365',
                    ConnectedAccountID: 'acct-1',
                    ExternalEmail: 'alice@company.com',
                    AccessToken: 'tok-readonly',
                    ExpiresAt: new Date(Date.now() + 3600_000),
                    GrantedScopes: ['openid', 'profile', 'Mail.Read'],
                },
            }),
        };

        const action = new ManageMyEmailInboxAction();
        const moveParams = makeParams({
            Operation: 'MoveMessage',
            MessageIDs: ['m-1', 'm-2'],
            DestinationFolderName: 'Archive',
        });
        const res = await action.Run(moveParams);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(providerStub.MoveMessage).not.toHaveBeenCalled();

        const structured = JSON.parse(String(getOutput(moveParams, 'StructuredErrorJSON'))) as CommunicationStructuredError;
        expect(structured.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(structured.AccountTypeCode).toBe('microsoft365');
        expect(structured.MissingScopes).toEqual(['Mail.ReadWrite']);
        expect(structured.RemediationKind).toBe('oauth_incremental_consent');

        const cmd = JSON.parse(String(getOutput(moveParams, 'ActionableCommandJSON'))) as InvokeUICommand;
        expect(cmd.type).toBe('invoke:handler');
        expect(cmd.handler).toBe('connected-accounts:oauth-consent');
        expect(cmd.params?.accountTypeCode).toBe('microsoft365');
        expect(cmd.params?.requestedScopes).toEqual(['Mail.ReadWrite']);
    });

    it('emits INSUFFICIENT_PROVIDER_SCOPES and invoke:handler ActionableCommandJSON on ManageMyCalendarEventAction when Calendars.ReadWrite is missing', async () => {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        mockPolicyAndEmailSettings({ CalendarChannelMode: 'Autonomous' }, null);

        mockProvidersList.push({
            ID: 'prov-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            SupportsCalendar: true,
            EnterpriseScopeMode: 'TenantWide',
            AllowUserDelegatedOAuth: true,
        } as MJCommunicationProviderEntity);

        const providerStub = {
            supportsOperation: vi.fn((op: string) => op === 'VerifyMailboxAccess' || op === 'CreateCalendarEvent'),
            VerifyMailboxAccess: vi.fn().mockResolvedValue({ CanReadMail: true, CanReadCalendar: true }),
            CreateCalendarEvent: vi.fn().mockResolvedValue({
                Success: false,
                ErrorMessage: 'HTTP 403 ErrorAccessDenied',
                StructuredError: {
                    Code: 'INSUFFICIENT_PROVIDER_SCOPES',
                    Message: 'Missing Calendars.ReadWrite',
                    UserActionMessage: 'Grant Calendars.ReadWrite to create events.',
                    ProviderSlug: 'microsoft-graph',
                    AccountTypeCode: 'microsoft365',
                    MissingScopes: ['Calendars.ReadWrite'],
                    RemediationKind: 'oauth_incremental_consent',
                },
            }),
        } as unknown as BaseCommunicationProvider;
        mockGetProvider.mockReturnValue(providerStub);

        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(),
            ResolveTokenDecisionForCommunicationProvider: vi.fn().mockResolvedValue({
                Status: 'resolved',
                Token: {
                    Provider: 'Microsoft 365',
                    AccountTypeCode: 'microsoft365',
                    TypeID: 'type-ms365',
                    ConnectedAccountID: 'acct-1',
                    ExternalEmail: 'alice@company.com',
                    AccessToken: 'tok-cal-readonly',
                    ExpiresAt: new Date(Date.now() + 3600_000),
                    GrantedScopes: null, // Unknown ahead of time -> exercises provider 403 StructuredError path
                },
            }),
        };

        const action = new ManageMyCalendarEventAction();
        const calParams = makeParams({
            Operation: 'Create',
            Subject: 'Board Review',
            StartTime: '2026-12-10T15:00:00Z',
            EndTime: '2026-12-10T16:00:00Z',
        });
        const res = await action.Run(calParams);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(providerStub.CreateCalendarEvent).toHaveBeenCalledTimes(1);

        const cmd = JSON.parse(String(getOutput(calParams, 'ActionableCommandJSON'))) as InvokeUICommand;
        expect(cmd.type).toBe('invoke:handler');
        expect(cmd.handler).toBe('connected-accounts:oauth-consent');
        expect(cmd.params?.requestedScopes).toEqual(['Calendars.ReadWrite']);
    });

    it('returns INSUFFICIENT_PROVIDER_SCOPES (not MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY) when delegated preflight fails', async () => {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        mockPolicyAndEmailSettings({ EmailChannelMode: 'DraftOnly', CalendarChannelMode: 'ReadOnly' }, null);

        mockProvidersList.push({
            ID: 'prov-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            SupportsCalendar: true,
            EnterpriseScopeMode: 'TenantWide',
            AllowUserDelegatedOAuth: true,
        } as MJCommunicationProviderEntity);

        const providerStub = {
            supportsOperation: vi.fn((op: string) => op === 'VerifyMailboxAccess' || op === 'GetEvents'),
            VerifyMailboxAccess: vi.fn().mockResolvedValue({
                CanReadMail: false,
                CanReadCalendar: false,
                ErrorMessage: 'ErrorAccessDenied',
            }),
            GetEvents: vi.fn(),
        } as unknown as BaseCommunicationProvider;
        mockGetProvider.mockReturnValue(providerStub);

        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(),
            ResolveTokenDecisionForCommunicationProvider: vi.fn().mockResolvedValue({
                Status: 'resolved',
                Token: {
                    Provider: 'Microsoft 365',
                    AccountTypeCode: 'microsoft365',
                    TypeID: 'type-ms365',
                    ConnectedAccountID: 'acct-1',
                    ExternalEmail: 'alice@company.com',
                    AccessToken: 'tok-user-only',
                    ExpiresAt: new Date(Date.now() + 3600_000),
                    GrantedScopes: ['User.Read'],
                },
            }),
        };

        const calAction = new GetMyCalendarAndAvailabilityAction();
        const calParams = makeParams({
            Operation: 'GetEvents',
            StartTime: '2026-12-10T00:00:00Z',
            EndTime: '2026-12-11T00:00:00Z',
        });
        const calRes = await calAction.Run(calParams);
        expect(calRes.Success).toBe(false);
        expect(calRes.ResultCode).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        const cmd = JSON.parse(String(getOutput(calParams, 'ActionableCommandJSON'))) as InvokeUICommand;
        expect(cmd.handler).toBe('connected-accounts:oauth-consent');
        expect(cmd.params?.requestedScopes).toEqual(['Calendars.Read']);
    });

    it('enriches provider 403 errors with INSUFFICIENT_PROVIDER_SCOPES and ActionableCommandJSON on ListMessages, Send, and GetEvents', async () => {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        mockPolicyAndEmailSettings(
            {
                EmailChannelMode: 'SendAsUser',
                CalendarChannelMode: 'ReadOnly',
                RequireApprovalForExternalComms: false,
            },
            null
        );

        mockProvidersList.push({
            ID: 'prov-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            SupportsCalendar: true,
            EnterpriseScopeMode: 'TenantWide',
            AllowUserDelegatedOAuth: true,
        } as MJCommunicationProviderEntity);

        const providerStub = {
            supportsOperation: vi.fn(() => true),
            VerifyMailboxAccess: vi.fn().mockResolvedValue({ CanReadMail: true, CanReadCalendar: true }),
            GetMessages: vi.fn().mockResolvedValue({
                Success: false,
                Messages: [],
                ErrorMessage: 'HTTP 403 ErrorAccessDenied',
                StructuredError: {
                    Code: 'INSUFFICIENT_PROVIDER_SCOPES',
                    Message: 'Missing Mail.Read',
                    UserActionMessage: 'Grant Mail.Read',
                    ProviderSlug: 'microsoft365',
                    AccountTypeCode: 'microsoft365',
                    MissingScopes: ['Mail.Read'],
                    RemediationKind: 'oauth_incremental_consent',
                },
            }),
            SendSingleMessage: vi.fn().mockResolvedValue({
                Success: false,
                Error: 'HTTP 403 ErrorAccessDenied',
                StructuredError: {
                    Code: 'INSUFFICIENT_PROVIDER_SCOPES',
                    Message: 'Missing Mail.Send',
                    UserActionMessage: 'Grant Mail.Send',
                    ProviderSlug: 'microsoft365',
                    AccountTypeCode: 'microsoft365',
                    MissingScopes: ['Mail.Send'],
                    RemediationKind: 'oauth_incremental_consent',
                },
            }),
            GetEvents: vi.fn().mockResolvedValue({
                Success: false,
                Events: [],
                ErrorMessage: 'HTTP 403 ErrorAccessDenied',
                StructuredError: {
                    Code: 'INSUFFICIENT_PROVIDER_SCOPES',
                    Message: 'Missing Calendars.Read',
                    UserActionMessage: 'Grant Calendars.Read',
                    ProviderSlug: 'microsoft365',
                    AccountTypeCode: 'microsoft365',
                    MissingScopes: ['Calendars.Read'],
                    RemediationKind: 'oauth_incremental_consent',
                },
            }),
        } as unknown as BaseCommunicationProvider;
        mockGetProvider.mockReturnValue(providerStub);

        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(),
            ResolveTokenDecisionForCommunicationProvider: vi.fn().mockResolvedValue({
                Status: 'resolved',
                Token: {
                    Provider: 'Microsoft 365',
                    AccountTypeCode: 'microsoft365',
                    TypeID: 'type-ms365',
                    ConnectedAccountID: 'acct-1',
                    ExternalEmail: 'alice@company.com',
                    AccessToken: 'tok-partial',
                    ExpiresAt: new Date(Date.now() + 3600_000),
                    GrantedScopes: null,
                },
            }),
        };

        const emailAction = new ManageMyEmailInboxAction();
        const listParams = makeParams({ Operation: 'ListMessages' });
        const listRes = await emailAction.Run(listParams);
        expect(listRes.Success).toBe(false);
        expect(listRes.ResultCode).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(JSON.parse(String(getOutput(listParams, 'ActionableCommandJSON'))).params?.requestedScopes).toEqual([
            'Mail.Read',
        ]);

        const sendParams = makeParams({
            Operation: 'Send',
            To: 'bob@company.com',
            Subject: 'Hi',
            Body: 'Hello',
        });
        const sendRes = await emailAction.Run(sendParams);
        expect(sendRes.Success).toBe(false);
        expect(sendRes.ResultCode).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(JSON.parse(String(getOutput(sendParams, 'ActionableCommandJSON'))).params?.requestedScopes).toEqual([
            'Mail.Send',
        ]);

        const calAction = new GetMyCalendarAndAvailabilityAction();
        const calParams = makeParams({
            Operation: 'GetEvents',
            StartTime: '2026-12-10T00:00:00Z',
            EndTime: '2026-12-11T00:00:00Z',
        });
        const calRes = await calAction.Run(calParams);
        expect(calRes.Success).toBe(false);
        expect(calRes.ResultCode).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(JSON.parse(String(getOutput(calParams, 'ActionableCommandJSON'))).params?.requestedScopes).toEqual([
            'Calendars.Read',
        ]);
    });

    it('uses personal delegated OAuth for inbox reads and organization when EmailChannelMode=SendAsAgent, even when a utility mailbox exists', async () => {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        const policyObj = {
            ID: 'pol-send-as-agent',
            AgentID: 'agent-cos-id',
            UserID: ALICE.ID,
            Status: 'Active',
            EmailChannelMode: 'SendAsAgent',
            CalendarChannelMode: 'ReadOnly',
            RequireApprovalForExternalComms: false,
            RequireApprovalForDestructiveActions: true,
        } as MJAIAgentUserPolicyEntity;
        AgentUserPolicyEngine.Instance.ClearCache();
        mockRunViewFn.mockImplementation(async (rvParams: { EntityName: string }) => {
            if (rvParams.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [policyObj] };
            }
            if (rvParams.EntityName === 'MJ: AI Agent User Policy Communication Channels') {
                return {
                    Success: true,
                    Results: [
                        {
                            CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                            CommunicationProviderID: null,
                            Mode: 'Reply Autonomous',
                            SettingsJSON: JSON.stringify({ allowInboxOrganization: true }),
                        },
                    ],
                };
            }
            if (rvParams.EntityName === 'MJ: AI Bridge Agent Identities') {
                return {
                    Success: true,
                    Results: [{ ID: 'util-1', IdentityValue: 'juan-alice@company.com', DisplayName: 'Juan' }],
                };
            }
            return { Success: true, Results: [] };
        });

        mockProvidersList.push({
            ID: 'prov-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            SupportsCalendar: true,
            EnterpriseScopeMode: 'TenantWide',
            AllowUserDelegatedOAuth: true,
        } as MJCommunicationProviderEntity);

        const verifyMock = vi.fn().mockResolvedValue({ CanReadMail: true, CanReadCalendar: true });
        const createFolderMock = vi.fn().mockResolvedValue({
            Success: true,
            AlreadyExisted: false,
            Folder: { ID: 'fld-lp', Name: 'Low Priority' },
        });
        const moveMock = vi.fn().mockResolvedValue({ Success: true, MovedCount: 2 });
        const listFoldersMock = vi.fn().mockResolvedValue({
            Success: true,
            Folders: [{ ID: 'fld-lp', Name: 'Low Priority' }],
        });
        const getMessagesMock = vi.fn().mockResolvedValue({ Success: true, Messages: [] });
        mockGetProvider.mockReturnValue({
            supportsOperation: vi.fn(() => true),
            VerifyMailboxAccess: verifyMock,
            CreateFolder: createFolderMock,
            MoveMessage: moveMock,
            ListFolders: listFoldersMock,
            GetMessages: getMessagesMock,
        } as unknown as BaseCommunicationProvider);

        const resolveDecisionMock = vi.fn().mockResolvedValue({
            Status: 'resolved',
            Token: {
                Provider: 'Microsoft 365',
                AccountTypeCode: 'microsoft365',
                TypeID: 'type-ms365',
                ConnectedAccountID: 'acct-1',
                ExternalEmail: 'alice@company.com',
                AccessToken: 'delegated-tok-alice',
                ExpiresAt: new Date(Date.now() + 3600_000),
                GrantedScopes: ['User.Read', 'Mail.ReadWrite'],
            },
        });
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(),
            ResolveTokenDecisionForCommunicationProvider: resolveDecisionMock,
        };

        const action = new ManageMyEmailInboxAction();

        const createRes = await action.Run(makeParams({ Operation: 'CreateFolder', FolderName: 'Low Priority' }));
        expect(createRes.Success).toBe(true);
        expect(createFolderMock).toHaveBeenCalledWith(
            expect.objectContaining({ FolderName: 'Low Priority' }),
            expect.objectContaining({ delegatedAccessToken: 'delegated-tok-alice' })
        );

        const moveRes = await action.Run(
            makeParams({ Operation: 'MoveMessage', MessageIDs: ['m1', 'm2'], DestinationFolderName: 'Low Priority' })
        );
        expect(moveRes.Success).toBe(true);
        expect(moveMock).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ delegatedAccessToken: 'delegated-tok-alice' })
        );

        const listFoldersRes = await action.Run(makeParams({ Operation: 'ListFolders' }));
        expect(listFoldersRes.Success).toBe(true);
        expect(listFoldersMock).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ delegatedAccessToken: 'delegated-tok-alice' })
        );

        const listMsgsRes = await action.Run(makeParams({ Operation: 'ListMessages' }));
        expect(listMsgsRes.Success).toBe(true);
        expect(getMessagesMock).toHaveBeenCalledWith(
            expect.objectContaining({ Identifier: 'alice@company.com' }),
            expect.objectContaining({ delegatedAccessToken: 'delegated-tok-alice' })
        );
        expect(resolveDecisionMock).toHaveBeenCalledTimes(4);
    });

    it('fails closed with UTILITY_MAILBOX_NOT_CONFIGURED for SendAsAgent outbound Send/CreateDraft when no utility mailbox exists, and prefers utility mailbox when configured', async () => {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        const policyObj = {
            ID: 'pol-send-as-agent-2',
            AgentID: 'agent-cos-id',
            UserID: ALICE.ID,
            Status: 'Active',
            EmailChannelMode: 'SendAsAgent',
            CalendarChannelMode: 'ReadOnly',
            RequireApprovalForExternalComms: false,
            RequireApprovalForDestructiveActions: true,
        } as MJAIAgentUserPolicyEntity;

        mockProvidersList.push({
            ID: 'prov-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            SupportsCalendar: true,
            EnterpriseScopeMode: 'TenantWide',
            AllowUserDelegatedOAuth: true,
        } as MJCommunicationProviderEntity);

        const verifyMock = vi.fn().mockResolvedValue({ CanReadMail: true, CanReadCalendar: true });
        const createDraftMock = vi.fn().mockResolvedValue({ Success: true, DraftID: 'draft-1' });
        const sendMock = vi.fn().mockResolvedValue({ Success: true });
        mockGetProvider.mockReturnValue({
            supportsOperation: vi.fn(() => true),
            VerifyMailboxAccess: verifyMock,
            CreateDraft: createDraftMock,
            SendSingleMessage: sendMock,
        } as unknown as BaseCommunicationProvider);

        const resolveDecisionMock = vi.fn().mockResolvedValue({
            Status: 'resolved',
            Token: {
                Provider: 'Microsoft 365',
                AccountTypeCode: 'microsoft365',
                TypeID: 'type-ms365',
                ConnectedAccountID: 'acct-1',
                ExternalEmail: 'alice@company.com',
                AccessToken: 'delegated-tok-alice',
                ExpiresAt: new Date(Date.now() + 3600_000),
                GrantedScopes: ['User.Read', 'Mail.ReadWrite', 'Mail.Send'],
            },
        });
        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(),
            ResolveTokenDecisionForCommunicationProvider: resolveDecisionMock,
        };

        // Case A: NO utility mailbox configured -> Send and CreateDraft MUST fail closed (never silently send as personal OAuth identity)
        AgentUserPolicyEngine.Instance.ClearCache();
        mockRunViewFn.mockImplementation(async (rvParams: { EntityName: string }) => {
            if (rvParams.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [policyObj] };
            }
            return { Success: true, Results: [] };
        });

        const action = new ManageMyEmailInboxAction();
        const draftParams = makeParams({ Operation: 'CreateDraft', To: 'bob@company.com', Subject: 'Draft', Body: 'Hi' });
        const draftRes = await action.Run(draftParams);
        expect(draftRes.Success).toBe(false);
        expect(draftRes.ResultCode).toBe('UTILITY_MAILBOX_NOT_CONFIGURED');
        expect(createDraftMock).not.toHaveBeenCalled();
        expect(verifyMock).not.toHaveBeenCalled();
        expect(resolveDecisionMock).not.toHaveBeenCalled();

        const sendParams = makeParams({ Operation: 'Send', To: 'bob@company.com', Subject: 'Hello', Body: 'Body' });
        const sendRes = await action.Run(sendParams);
        expect(sendRes.Success).toBe(false);
        expect(sendRes.ResultCode).toBe('UTILITY_MAILBOX_NOT_CONFIGURED');
        expect(sendRes.Message).toMatch(/dedicated utility mailbox/i);
        expect(sendMock).not.toHaveBeenCalled();

        // Case B: Utility mailbox IS configured -> Send prefers the utility mailbox without delegated OAuth
        mockRunViewFn.mockImplementation(async (rvParams: { EntityName: string }) => {
            if (rvParams.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [policyObj] };
            }
            if (rvParams.EntityName === 'MJ: AI Bridge Agent Identities') {
                return {
                    Success: true,
                    Results: [{ ID: 'util-1', IdentityValue: 'juan-alice@company.com', DisplayName: 'Juan' }],
                };
            }
            return { Success: true, Results: [] };
        });

        const sendUtilityParams = makeParams({
            Operation: 'Send',
            To: 'bob@company.com',
            Subject: 'From Juan',
            Body: 'Sent via utility mailbox',
        });
        const sendUtilityRes = await action.Run(sendUtilityParams);
        expect(sendUtilityRes.Success).toBe(true);
        expect(getOutput(sendUtilityParams, 'TargetMailbox')).toBe('juan-alice@company.com');
        expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ From: 'juan-alice@company.com' }));
        expect(resolveDecisionMock).not.toHaveBeenCalled();
    });

    it('returns structured ACCOUNT_NOT_CONNECTED with inline OAuth connect CTA instead of throwing when no personal OAuth or enterprise credentials exist', async () => {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        mockPolicyAndEmailSettings({ EmailChannelMode: 'DraftOnly' }, { allowInboxOrganization: true });

        mockProvidersList.push({
            ID: 'prov-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            SupportsCalendar: true,
            EnterpriseScopeMode: 'TenantWide',
            AllowUserDelegatedOAuth: true,
        } as MJCommunicationProviderEntity);

        const verifyMock = vi.fn().mockRejectedValue(
            new Error('Missing required credentials for Microsoft Graph: tenantId, clientId, clientSecret')
        );
        mockGetProvider.mockReturnValue({
            supportsOperation: vi.fn(() => true),
            VerifyMailboxAccess: verifyMock,
            CreateFolder: vi.fn(),
        } as unknown as BaseCommunicationProvider);

        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(),
            ResolveTokenDecisionForCommunicationProvider: vi.fn().mockResolvedValue({
                Status: 'none',
                Reason: 'no_connected_account',
            }),
        };

        const action = new ManageMyEmailInboxAction();
        const runParams = makeParams({ Operation: 'CreateFolder', FolderName: 'Low Priority' });
        const res = await action.Run(runParams);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCOUNT_NOT_CONNECTED');
        const structured = JSON.parse(
            String(getOutput(runParams, 'StructuredErrorJSON'))
        ) as CommunicationStructuredError;
        expect(structured.Code).toBe('ACCOUNT_NOT_CONNECTED');
        expect(structured.RemediationKind).toBe('connect_account');
        expect(structured.AccountTypeCode).toBe('microsoft365');
        const cmd = JSON.parse(String(getOutput(runParams, 'ActionableCommandJSON'))) as InvokeUICommand;
        expect(cmd.type).toBe('invoke:handler');
        expect(cmd.handler).toBe('connected-accounts:oauth-consent');
        expect(cmd.params?.accountTypeCode).toBe('microsoft365');
    });

    it('reports delegated read/calendar capability under SendAsAgent without a utility mailbox while isolating UTILITY_MAILBOX_NOT_CONFIGURED to MailOutboundGate', async () => {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
        const policyObj = {
            ID: 'pol-send-as-agent-verify',
            AgentID: 'agent-cos-id',
            UserID: ALICE.ID,
            Status: 'Active',
            EmailChannelMode: 'SendAsAgent',
            CalendarChannelMode: 'ReadOnly',
            MessagingChannelMode: 'Enabled',
            RequireApprovalForExternalComms: false,
            RequireApprovalForDestructiveActions: true,
        } as MJAIAgentUserPolicyEntity;

        mockProvidersList.push({
            ID: 'prov-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            SupportsCalendar: true,
            SupportsFreeBusy: true,
            EnterpriseScopeMode: 'TenantWide',
            AllowUserDelegatedOAuth: true,
        } as MJCommunicationProviderEntity);

        mockGetProvider.mockReturnValue({
            supportsOperation: vi.fn(() => true),
            VerifyMailboxAccess: vi.fn().mockResolvedValue({ CanReadMail: true, CanReadCalendar: true }),
        } as unknown as BaseCommunicationProvider);

        BaseUserScopedCommunicationAction.DelegatedOAuthResolver = {
            ResolveTokenForCommunicationProvider: vi.fn(),
            ResolveTokenDecisionForCommunicationProvider: vi.fn().mockResolvedValue({
                Status: 'resolved',
                Token: {
                    Provider: 'Microsoft 365',
                    AccountTypeCode: 'microsoft365',
                    TypeID: 'type-ms365',
                    ConnectedAccountID: 'acct-1',
                    ExternalEmail: 'alice@company.com',
                    AccessToken: 'delegated-tok-alice',
                    ExpiresAt: new Date(Date.now() + 3600_000),
                    GrantedScopes: ['User.Read', 'Mail.ReadWrite', 'Calendars.ReadWrite', 'ChannelMessage.Read.All'],
                },
            }),
        };

        AgentUserPolicyEngine.Instance.ClearCache();
        mockRunViewFn.mockImplementation(async (rvParams: { EntityName: string }) => {
            if (rvParams.EntityName === 'MJ: AI Agent User Policies') {
                return { Success: true, Results: [policyObj] };
            }
            return { Success: true, Results: [] };
        });

        const verifyAction = new VerifyMyCommunicationCapabilitiesAction();
        const verifyParams = makeParams({});
        const res = await verifyAction.Run(verifyParams);

        expect(res.Success).toBe(true);
        const report = getOutput(verifyParams, 'CapabilitiesReport') as {
            AgentUtilityMailbox: unknown;
            EnterpriseProviders: Array<{
                ProviderName: string;
                MailGate: { Allowed: boolean; ReasonCode: string; UsingDelegatedOAuth?: boolean; CanReadMail: boolean };
                MailReadGate: { Allowed: boolean; ReasonCode: string; UsingDelegatedOAuth?: boolean; CanReadMail: boolean };
                MailOutboundGate: { Allowed: boolean; ReasonCode: string; Message: string };
                CalendarGate: { Allowed: boolean; ReasonCode: string; UsingDelegatedOAuth?: boolean } | null;
            }>;
        };

        expect(report.AgentUtilityMailbox).toBeNull();
        expect(report.EnterpriseProviders).toHaveLength(1);
        // MailReadGate explicitly confirms delegated read works under SendAsAgent even without a utility mailbox
        expect(report.EnterpriseProviders[0].MailReadGate.Allowed).toBe(true);
        expect(report.EnterpriseProviders[0].MailReadGate.ReasonCode).toBe('ALLOWED_USER_DELEGATED_OAUTH');
        expect(report.EnterpriseProviders[0].MailReadGate.UsingDelegatedOAuth).toBe(true);
        expect(report.EnterpriseProviders[0].MailReadGate.CanReadMail).toBe(true);
        expect(report.EnterpriseProviders[0].CalendarGate?.Allowed).toBe(true);
        // MailGate and MailOutboundGate stay semantically consistent for SendAsAgent outbound posture
        expect(report.EnterpriseProviders[0].MailGate.Allowed).toBe(false);
        expect(report.EnterpriseProviders[0].MailGate.ReasonCode).toBe('UTILITY_MAILBOX_NOT_CONFIGURED');
        expect(report.EnterpriseProviders[0].MailOutboundGate.Allowed).toBe(false);
        expect(report.EnterpriseProviders[0].MailOutboundGate.ReasonCode).toBe('UTILITY_MAILBOX_NOT_CONFIGURED');
        expect(report.EnterpriseProviders[0].MailOutboundGate.Message).toMatch(/Microsoft Teams/i);
    });
});
