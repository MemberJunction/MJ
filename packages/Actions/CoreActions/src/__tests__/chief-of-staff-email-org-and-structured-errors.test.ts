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
    ManageMyCalendarEventAction,
    ManageMyEmailInboxAction,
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

    it('requires bound approval for DeleteMessage when allowInboxOrganization=true and RequireApprovalForDestructiveActions=true', async () => {
        mockPolicyAndEmailSettings(
            { EmailChannelMode: 'DraftOnly', RequireApprovalForDestructiveActions: true },
            { allowInboxOrganization: true }
        );
        mockGetEntityObjectFn.mockResolvedValue({
            ID: 'req-delete-1',
            Save: vi.fn().mockResolvedValue(true),
        });

        const action = new ManageMyEmailInboxAction();
        const delParams = makeParams({
            Operation: 'DeleteMessage',
            MessageIDs: ['msg-1', 'msg-2'],
        });
        const delRes = await action.Run(delParams);

        expect(delRes.Success).toBe(true);
        expect(delRes.ResultCode).toBe('APPROVAL_REQUIRED');
        expect(getOutput(delParams, 'ApprovalRequestID')).toBe('req-delete-1');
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
});
