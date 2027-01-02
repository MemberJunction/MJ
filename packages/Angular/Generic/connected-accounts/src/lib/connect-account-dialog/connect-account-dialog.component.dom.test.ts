import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
    MJInboxAccountEntity,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { Capture, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    ConnectedAccountsClientService,
    type ConnectDialogAccountTypeItem,
    type ConnectDialogTargetOption,
} from '../connected-accounts-client.service';
import { MJConnectAccountDialogComponent } from './connect-account-dialog.component';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const OUTLOOK_CHANNEL_ID = '2DBE890C-D677-4B0A-932A-80651EA6A669';
const TEAMS_CHANNEL_ID = '3719E1D3-EAC8-4D2A-8CB9-39402A31A119';

function makeM365Type(): ConnectDialogAccountTypeItem {
    return {
        TypeId: M365_TYPE_ID,
        Name: 'Microsoft 365',
        Code: 'microsoft365',
        Category: 'Productivity',
        Description: 'Microsoft 365 mail, calendar, and Teams chats',
        IconClass: 'fa-brands fa-microsoft',
        LogoURL: null,
        AuthFlow: 'OAuth2 PKCE',
        AllowMultiplePerUser: true,
        EnabledForOrg: true,
        Configured: true,
        Available: true,
        FieldSchema: null,
        DefaultScopes: ['openid', 'profile', 'email', 'offline_access', 'User.Read', 'Mail.ReadWrite'],
        AvailableScopes: [
            { scope: 'User.Read', label: 'Profile' },
            { scope: 'Mail.ReadWrite', label: 'Outlook Email' },
            { scope: 'Chat.Read', label: 'Microsoft Teams Chats' },
        ],
        Status: 'Active',
    };
}

describe('MJConnectAccountDialogComponent (Shared L2 Connect Account Dialog)', () => {
    it('Step 3 shows BOTH Applications (Unified Inbox channels) AND AI Agents with [Save & Enable] leftmost and [Skip / Close] right', () => {
        const account = {
            ID: 'uca-icf-claire-1',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Label: 'ICF Geneva Work',
            ExternalEmail: 'claire.dubois@icf-cheese.org',
            Status: 'Connected',
        } as MJUserConnectedAccountEntity;

        const agents: ConnectDialogTargetOption[] = [
            {
                EntityName: 'MJ: AI Agents',
                EntityID: 'ent-agents',
                RecordID: 'agent-cos-1',
                Name: 'Chief of Staff',
                Subtitle: 'Executive coordination assistant',
                IconClass: 'fa-solid fa-robot',
            },
            {
                EntityName: 'MJ: AI Agents',
                EntityID: 'ent-agents',
                RecordID: 'agent-icf-ops-2',
                Name: 'ICF Operations Assistant',
                Subtitle: 'Cold-chain logistics specialist',
                IconClass: 'fa-solid fa-robot',
            },
        ];

        const apps: ConnectDialogTargetOption[] = [
            {
                EntityName: 'MJ: Applications',
                EntityID: 'ent-apps',
                RecordID: 'app-inbox',
                Name: 'Inbox',
                Subtitle: 'Unified Inbox',
                IconClass: 'fa-solid fa-envelope',
            },
            {
                EntityName: 'MJ: Applications',
                EntityID: 'ent-apps',
                RecordID: 'app-kh',
                Name: 'Knowledge Hub',
                Subtitle: 'Organization documents',
                IconClass: 'fa-solid fa-book',
            },
        ];

        const fixture = RenderComponentFixture(MJConnectAccountDialogComponent, {
            imports: [MJConnectAccountDialogComponent],
            inputs: {
                Controlled: true,
                Visible: true,
                Step: 'bind-agents',
                SelectedType: makeM365Type(),
                NewlyConnectedAccount: account,
                AgentTargets: agents,
                ApplicationTargets: apps,
                InboxChannelTypes: [
                    {
                        ID: OUTLOOK_CHANNEL_ID,
                        Name: 'OutlookGraph',
                        DisplayName: 'Outlook',
                        DriverClass: 'OutlookGraph',
                        Icon: 'fa-solid fa-envelope',
                        UserConnectedAccountTypeID: M365_TYPE_ID,
                        IsActive: true,
                    },
                    {
                        ID: TEAMS_CHANNEL_ID,
                        Name: 'TeamsDelegatedChat',
                        DisplayName: 'Teams',
                        DriverClass: 'TeamsDelegatedChat',
                        Icon: 'fa-solid fa-comments',
                        UserConnectedAccountTypeID: M365_TYPE_ID,
                        IsActive: true,
                    },
                ],
                InboxAccounts: [],
                DefaultEnableInboxChannels: true,
                ShowOpenFullBindings: false,
            },
        });

        const savedEvents = Capture(fixture.componentInstance.SavePostConnectBindings);
        const closedEvents = Capture(fixture.componentInstance.Closed);

        // Section 1: Applications renders Unified Inbox with Outlook Email & Microsoft Teams + Knowledge Hub
        const appsSection = Query(fixture, '[data-testid="ca-post-connect-applications"]');
        expect(appsSection).not.toBeNull();
        expect(appsSection?.textContent).toContain('Unified Inbox');
        expect(appsSection?.textContent).toContain('Outlook Email');
        expect(appsSection?.textContent).toContain('Microsoft Teams');
        expect(appsSection?.textContent).toContain('Knowledge Hub');

        // Section 2: AI Agents renders Chief of Staff & ICF Operations Assistant
        const agentsSection = Query(fixture, '[data-testid="ca-post-connect-agents"]');
        expect(agentsSection).not.toBeNull();
        expect(agentsSection?.textContent).toContain('Chief of Staff');
        expect(agentsSection?.textContent).toContain('ICF Operations Assistant');

        // Uncheck Teams, toggle Chief of Staff ON
        const teamsCb = Query(fixture, '[data-testid="ca-inbox-channel-checkbox-TeamsDelegatedChat"]') as HTMLInputElement;
        expect(teamsCb.checked).toBe(true);
        teamsCb.click();
        fixture.componentInstance.OnAgentToggle(agents[0]!);
        fixture.detectChanges(false);

        // MJ Dialog Button Rule: Primary [Save & Enable] ALWAYS leftmost, [Skip / Close] right
        const actionButtons = QueryAll(fixture, 'mj-dialog-actions button[mjButton]');
        expect(actionButtons.length).toBe(2);
        expect(actionButtons[0]!.dataset['testid']).toBe('ca-wizard-save-enable-btn');
        expect(actionButtons[0]!.textContent).toContain('Save & Enable');
        expect(actionButtons[1]!.dataset['testid']).toBe('ca-wizard-skip-close-btn');
        expect(actionButtons[1]!.textContent).toContain('Skip / Close');

        (actionButtons[0] as HTMLElement).click();
        fixture.detectChanges(false);

        expect(savedEvents).toHaveLength(1);
        expect(savedEvents[0]!.Submission).toEqual({
            AccountId: 'uca-icf-claire-1',
            InboxChannelSelections: [
                {
                    ChannelTypeId: OUTLOOK_CHANNEL_ID,
                    DriverClass: 'OutlookGraph',
                    DisplayName: 'Outlook Email',
                    ExistingInboxAccountId: null,
                    Enabled: true,
                },
                {
                    ChannelTypeId: TEAMS_CHANNEL_ID,
                    DriverClass: 'TeamsDelegatedChat',
                    DisplayName: 'Microsoft Teams',
                    ExistingInboxAccountId: null,
                    Enabled: false,
                },
            ],
            SelectedApplicationIds: [],
            SelectedAgentIds: ['agent-cos-1'],
        });

        (actionButtons[1] as HTMLElement).click();
        expect(closedEvents).toHaveLength(1);
    });

    it('ConnectedAccountsClientService.SavePostConnectBindings creates MJ: Inbox Accounts and agent bindings via ProviderToUse', async () => {
        const savedInboxRows: Array<Record<string, unknown>> = [];
        const savedBindings: Array<Record<string, unknown>> = [];
        let createdSeq = 0;

        const provider = {
            CurrentUser: { ID: 'user-claire-1', Email: 'claire.dubois@icf-cheese.org' },
            EntityByName: (name: string) => {
                if (name === 'MJ: Inbox Accounts') return { ID: 'ent-inbox-accounts', Name: name };
                if (name === 'MJ: AI Agents') return { ID: 'ent-agents', Name: name };
                if (name === 'MJ: Applications') return { ID: 'ent-apps', Name: name };
                return undefined;
            },
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
            GetEntityObject: vi.fn(async (entityName: string) => {
                createdSeq++;
                const row: Record<string, unknown> = {
                    ID: `created-${createdSeq}`,
                    Save: vi.fn(async () => {
                        if (entityName === 'MJ: Inbox Accounts') {
                            savedInboxRows.push({ ...row });
                        } else {
                            savedBindings.push({ ...row });
                        }
                        return true;
                    }),
                };
                return row as unknown as MJInboxAccountEntity & MJUserConnectedAccountBindingEntity;
            }),
        } as unknown as IMetadataProvider;

        const client = new ConnectedAccountsClientService();
        const account = {
            ID: 'uca-icf-claire-1',
            TypeID: M365_TYPE_ID,
            Label: 'ICF Work M365',
            ExternalEmail: 'claire.dubois@icf-cheese.org',
        } as MJUserConnectedAccountEntity;

        const result = await client.SavePostConnectBindings(
            provider,
            account,
            {
                AccountId: 'uca-icf-claire-1',
                InboxChannelSelections: [
                    {
                        ChannelTypeId: OUTLOOK_CHANNEL_ID,
                        DriverClass: 'OutlookGraph',
                        DisplayName: 'Outlook Email',
                        ExistingInboxAccountId: null,
                        Enabled: true,
                    },
                    {
                        ChannelTypeId: TEAMS_CHANNEL_ID,
                        DriverClass: 'TeamsDelegatedChat',
                        DisplayName: 'Microsoft Teams',
                        ExistingInboxAccountId: null,
                        Enabled: false,
                    },
                ],
                SelectedApplicationIds: ['app-kh'],
                SelectedAgentIds: ['agent-cos-1'],
            },
            []
        );

        expect(result.Success).toBe(true);
        expect(result.EnabledInboxAccountIds).toEqual(['created-1']);
        expect(result.EnabledChannelNames).toEqual(['Outlook Email']);
        expect(savedInboxRows).toHaveLength(2);
        expect(savedInboxRows[0]).toMatchObject({
            ChannelTypeID: OUTLOOK_CHANNEL_ID,
            OwnerUserID: 'user-claire-1',
            UserConnectedAccountID: 'uca-icf-claire-1',
            AccountScope: 'Personal',
            IsActive: true,
            HealthStatus: 'Healthy',
        });
        expect(savedInboxRows[1]).toMatchObject({
            ChannelTypeID: TEAMS_CHANNEL_ID,
            IsActive: false,
            DisplayLabel: 'ICF Work M365 — Teams',
        });
        expect(savedBindings).toHaveLength(2);
        expect(savedBindings[0]).toMatchObject({ TargetEntityID: 'ent-apps', TargetRecordID: 'app-kh', IsEnabled: true });
        expect(savedBindings[1]).toMatchObject({ TargetEntityID: 'ent-agents', TargetRecordID: 'agent-cos-1', IsEnabled: true });
    });

    it('ReconnectTarget auto-jumps directly to Step 2 Reconnect with matched account and missing OAuth scopes pre-selected', async () => {
        const m365Type: ConnectDialogAccountTypeItem = {
            ...makeM365Type(),
            AvailableScopes: [
                { scope: 'User.Read', label: 'Profile' },
                { scope: 'Mail.ReadWrite', label: 'Outlook Email' },
                { scope: 'Team.ReadBasic.All', label: 'Teams List' },
                { scope: 'Channel.ReadBasic.All', label: 'Teams Channels' },
                { scope: 'ChannelMessage.Read.All', label: 'Teams Channel Messages' },
            ],
        };
        const existingAccount = {
            ID: 'uca-alex-m365',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Label: 'Alex Northstar Industrial M365',
            ExternalEmail: 'alex.morgan@northstar.example',
            Status: 'Connected',
            Scopes: 'User.Read Mail.ReadWrite',
        } as unknown as MJUserConnectedAccountEntity;

        const clientStub = {
            LoadConnectDialogCatalog: vi.fn(async () => ({
                AccountTypes: [m365Type],
                ConnectedAccounts: [existingAccount],
                AccountBindings: [],
                AgentTargets: [],
                ApplicationTargets: [],
                InboxChannelTypes: [],
                InboxAccounts: [
                    {
                        ID: 'inbox-teams-ch-1',
                        ChannelTypeID: TEAMS_CHANNEL_ID,
                        UserConnectedAccountID: 'uca-alex-m365',
                        DisplayLabel: 'Teams Channels',
                        AddressOrHandle: 'alex.morgan@northstar.example',
                        IsActive: true,
                    },
                ],
            })),
        } as unknown as ConnectedAccountsClientService;

        const fixture = RenderComponentFixture(MJConnectAccountDialogComponent, {
            imports: [MJConnectAccountDialogComponent],
            providers: [{ provide: ConnectedAccountsClientService, useValue: clientStub }],
            inputs: {
                Controlled: false,
                ReconnectTarget: {
                    InboxAccountId: 'inbox-teams-ch-1',
                    DriverClass: 'TeamsDelegatedChannels',
                    EmailOrHandle: 'alex.morgan@northstar.example',
                    RequiredScopes: [
                        'Team.ReadBasic.All',
                        'Channel.ReadBasic.All',
                        'ChannelMessage.Read.All',
                    ],
                },
                Visible: true,
            },
        });

        await vi.waitFor(() => {
            expect(fixture.componentInstance.Step).toBe('configure');
        });
        fixture.detectChanges();

        expect(fixture.componentInstance.DialogTitle).toBe('Reconnect Microsoft 365');
        expect(fixture.componentInstance.ExistingAccount?.ID).toBe('uca-alex-m365');
        expect(fixture.componentInstance.SelectedOAuthScopes.has('Team.ReadBasic.All')).toBe(true);
        expect(fixture.componentInstance.SelectedOAuthScopes.has('Channel.ReadBasic.All')).toBe(true);
        expect(fixture.componentInstance.SelectedOAuthScopes.has('ChannelMessage.Read.All')).toBe(true);
    });

    it('Opus H2 & L2: ReconnectTarget never overwrites a sibling account when email does not match exactly and drops unknown scopes', async () => {
        const m365Type: ConnectDialogAccountTypeItem = {
            ...makeM365Type(),
            AvailableScopes: [
                { scope: 'User.Read', label: 'Profile' },
                { scope: 'Team.ReadBasic.All', label: 'Teams List' },
            ],
        };
        const accountA = {
            ID: 'uca-m365-a',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Label: 'Personal alice@contoso.com mirror',
            ExternalEmail: 'other-a@contoso.com',
            Status: 'Connected',
        } as unknown as MJUserConnectedAccountEntity;
        const accountB = {
            ID: 'uca-m365-b',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Label: 'Work Account B',
            ExternalEmail: 'other-b@contoso.com',
            Status: 'Connected',
        } as unknown as MJUserConnectedAccountEntity;

        const clientStub = {
            LoadConnectDialogCatalog: vi.fn(async () => ({
                AccountTypes: [m365Type],
                ConnectedAccounts: [accountA, accountB],
                AccountBindings: [],
                AgentTargets: [],
                ApplicationTargets: [],
                InboxChannelTypes: [],
                InboxAccounts: [],
            })),
        } as unknown as ConnectedAccountsClientService;

        const fixture = RenderComponentFixture(MJConnectAccountDialogComponent, {
            imports: [MJConnectAccountDialogComponent],
            providers: [{ provide: ConnectedAccountsClientService, useValue: clientStub }],
            inputs: {
                Controlled: false,
                ReconnectTarget: {
                    InboxAccountId: 'inbox-unlinked',
                    DriverClass: 'TeamsDelegatedChannels',
                    EmailOrHandle: 'alice@contoso.com',
                    RequiredScopes: ['Team.ReadBasic.All', 'Unknown.Injected.Scope'],
                },
                Visible: true,
            },
        });

        await vi.waitFor(() => {
            expect(fixture.componentInstance.Step).toBe('configure');
        });
        fixture.detectChanges();

        // Never falls back to fuzzy label match or typeAccounts[0] (Opus H2)
        expect(fixture.componentInstance.ExistingAccount).toBeNull();
        expect(fixture.componentInstance.DialogTitle).toBe('Connect Microsoft 365');
        // Known scope selected, unknown scope dropped (Opus L2)
        expect(fixture.componentInstance.SelectedOAuthScopes.has('Team.ReadBasic.All')).toBe(true);
        expect(fixture.componentInstance.SelectedOAuthScopes.has('Unknown.Injected.Scope')).toBe(false);
    });
});
