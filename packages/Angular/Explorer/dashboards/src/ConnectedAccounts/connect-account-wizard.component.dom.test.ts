import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { describe, expect, it } from 'vitest';
import type {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { MJConnectAccountDialogComponent } from '@memberjunction/ng-connected-accounts';
import {
    MJButtonDirective,
    MJDialogActionsComponent,
    MJDialogComponent,
    MJSwitchComponent,
} from '@memberjunction/ng-ui-components';
import { Capture, Click, Query, QueryAll, RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import { ConnectAccountWizardComponent } from './connect-account-wizard.component';
import type {
    ConnectedAccountBindingTargetOption,
    ConnectedAccountTypeCatalogItem,
} from './connected-accounts-helpers';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const GITHUB_TYPE_ID = '9A2F1123-1111-4111-9111-111111111111';
const SLACK_TYPE_ID = '5BD74A9F-AE6B-4B41-91C6-CEB34763F983';

function makeType(overrides: Partial<ConnectedAccountTypeCatalogItem>): ConnectedAccountTypeCatalogItem {
    return {
        TypeId: M365_TYPE_ID,
        Name: 'Microsoft 365',
        Code: 'microsoft365',
        Category: 'Productivity',
        Description: 'Microsoft 365 mail and calendar',
        IconClass: 'fa-brands fa-microsoft',
        LogoURL: null,
        AuthFlow: 'OAuth2 PKCE',
        AllowMultiplePerUser: false,
        EnabledForOrg: true,
        Configured: true,
        Available: true,
        FieldSchema: null,
        AvailableScopes: [{ scope: 'Mail.ReadWrite', label: 'Mail & Calendar' }],
        Status: 'Active',
        SetupHint: null,
        ...overrides,
    };
}

describe('ConnectAccountWizardComponent (DOM)', () => {
    it('Step 1 hides disabled/unconfigured types, isolates Owner footer, and emits SelectType', () => {
        const types = [
            makeType({ TypeId: M365_TYPE_ID, Name: 'Microsoft 365', Code: 'microsoft365', EnabledForOrg: true, Configured: true, Available: true }),
            makeType({ TypeId: SLACK_TYPE_ID, Name: 'Slack (Disabled)', Code: 'slack', EnabledForOrg: false, Configured: false, Available: false }),
        ];

        const fixture = RenderComponentFixture(ConnectAccountWizardComponent, {
            imports: [CommonModule, FormsModule, MJConnectAccountDialogComponent, MJDialogComponent, MJDialogActionsComponent, MJSwitchComponent, MJButtonDirective],
            declarations: [ConnectAccountWizardComponent],
            inputs: {
                Visible: true,
                Step: 'select-type',
                AccountTypes: types,
                ConnectedAccounts: [],
                CanManageOrgConnectors: false,
            },
        });

        const selected = Capture(fixture.componentInstance.SelectType);
        const typeButtons = QueryAll(fixture, '.ca-wizard-type-item');
        expect(typeButtons).toHaveLength(1);
        expect(typeButtons[0].textContent).toContain('Microsoft 365');
        expect(fixture.nativeElement.textContent).not.toContain('Slack (Disabled)');
        expect(Query(fixture, '.ca-wizard-admin-note')).toBeNull();

        Click(fixture, '.ca-wizard-type-item');
        expect(selected).toHaveLength(1);
        expect(selected[0].Type.Code).toBe('microsoft365');

        fixture.componentRef.setInput('CanManageOrgConnectors', true);
        fixture.detectChanges(false);
        expect(Query(fixture, '.ca-wizard-admin-note')).not.toBeNull();
    });

    it('Step 2 validates FieldSchemaJSON required inputs and emits SubmitSecret with optional Label', () => {
        const githubType = makeType({
            TypeId: GITHUB_TYPE_ID,
            Name: 'GitHub',
            Code: 'github',
            Category: 'Developer Tools',
            AuthFlow: 'Personal Access Token',
            FieldSchema: {
                fields: [
                    { name: 'access_token', label: 'Personal Access Token', type: 'password', required: true },
                ],
            },
        });

        const fixture = RenderComponentFixture(ConnectAccountWizardComponent, {
            imports: [CommonModule, FormsModule, MJConnectAccountDialogComponent, MJDialogComponent, MJDialogActionsComponent, MJSwitchComponent, MJButtonDirective],
            declarations: [ConnectAccountWizardComponent],
            inputs: {
                Visible: true,
                Step: 'configure',
                SelectedType: githubType,
            },
        });

        const submitted = Capture(fixture.componentInstance.SubmitSecret);
        fixture.componentInstance.LabelInput = '  Work GitHub  ';
        const connectBtn = QueryAll(fixture, 'mj-dialog-actions button[mjButton]').find((b) =>
            b.textContent?.includes('Connect GitHub')
        ) as HTMLElement | undefined;
        expect(connectBtn).toBeDefined();
        connectBtn?.click();
        fixture.detectChanges(false);

        expect(submitted).toHaveLength(0);
        expect(Text(fixture, '.ca-alert--error')).toContain('Personal Access Token is required.');

        fixture.componentInstance.SecretFieldValues['access_token'] = 'ghp_test_token_123';
        connectBtn?.click();
        fixture.detectChanges(false);

        expect(submitted).toHaveLength(1);
        expect(submitted[0]).toEqual({
            Type: githubType,
            ExistingAccount: null,
            Label: 'Work GitHub',
            Fields: { access_token: 'ghp_test_token_123' },
        });
    });

    it('Step 3 renders BOTH Applications (Unified Inbox channels) and AI Agents with [Save & Enable] leftmost and [Skip / Close] right', () => {
        const m365Type = makeType({});
        const newAccount = {
            ID: 'acct-new-1',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Label: 'ICF Work',
            ExternalEmail: 'claire@icf-cheese.org',
            Status: 'Connected',
        } as MJUserConnectedAccountEntity;
        const juanAgent: ConnectedAccountBindingTargetOption = {
            EntityName: 'MJ: AI Agents',
            EntityID: 'ent-agents',
            RecordID: 'agent-cos-1',
            Name: 'Chief of Staff',
            Subtitle: 'Executive coordination agent',
            IconClass: 'fa-solid fa-robot',
        };
        const bindings: MJUserConnectedAccountBindingEntity[] = [];

        const fixture = RenderComponentFixture(ConnectAccountWizardComponent, {
            imports: [CommonModule, FormsModule, MJConnectAccountDialogComponent, MJDialogComponent, MJDialogActionsComponent, MJSwitchComponent, MJButtonDirective],
            declarations: [ConnectAccountWizardComponent],
            inputs: {
                Visible: true,
                Step: 'bind-agents',
                SelectedType: m365Type,
                NewlyConnectedAccount: newAccount,
                AgentTargets: [juanAgent],
                ApplicationTargets: [
                    {
                        EntityName: 'MJ: Applications',
                        EntityID: 'ent-apps',
                        RecordID: 'app-inbox',
                        Name: 'Inbox',
                        Subtitle: 'Unified Inbox',
                        IconClass: 'fa-solid fa-envelope',
                    },
                ],
                InboxChannelTypes: [
                    {
                        ID: '2DBE890C-D677-4B0A-932A-80651EA6A669',
                        Name: 'OutlookGraph',
                        DisplayName: 'Outlook',
                        DriverClass: 'OutlookGraph',
                        Icon: 'fa-solid fa-envelope',
                        UserConnectedAccountTypeID: M365_TYPE_ID,
                        IsActive: true,
                    },
                    {
                        ID: '3719E1D3-EAC8-4D2A-8CB9-39402A31A119',
                        Name: 'TeamsDelegatedChat',
                        DisplayName: 'Teams',
                        DriverClass: 'TeamsDelegatedChat',
                        Icon: 'fa-solid fa-comments',
                        UserConnectedAccountTypeID: M365_TYPE_ID,
                        IsActive: true,
                    },
                ],
                InboxAccounts: [],
                AccountBindings: bindings,
            },
        });

        const quickToggles = Capture(fixture.componentInstance.ToggleQuickBindAgent);
        const saveSubmissions = Capture(fixture.componentInstance.SavePostConnectBindings);
        const fullBindings = Capture(fixture.componentInstance.OpenFullBindings);
        const closed = Capture(fixture.componentInstance.Closed);

        expect(Text(fixture, '.ca-alert--success')).toContain('Microsoft 365 connected');
        expect(Query(fixture, '[data-testid="ca-post-connect-applications"]')?.textContent).toContain('Unified Inbox');
        expect(Query(fixture, '[data-testid="ca-post-connect-applications"]')?.textContent).toContain('Outlook Email');
        expect(Query(fixture, '[data-testid="ca-post-connect-applications"]')?.textContent).toContain('Microsoft Teams');
        expect(Query(fixture, '[data-testid="ca-post-connect-agents"]')?.textContent).toContain('Chief of Staff');

        const outlookCb = Query(fixture, '[data-testid="ca-inbox-channel-checkbox-OutlookGraph"]') as HTMLInputElement;
        outlookCb.click();
        fixture.componentInstance.OnAgentToggle(juanAgent);
        fixture.detectChanges(false);
        expect(quickToggles).toEqual([{ Account: newAccount, Target: juanAgent }]);

        const actionButtons = QueryAll(fixture, 'mj-dialog-actions button[mjButton]');
        expect(actionButtons[0]?.getAttribute('data-testid')).toBe('ca-wizard-save-enable-btn');
        expect(actionButtons[0]?.textContent).toContain('Save & Enable');
        const openFullBtn = actionButtons.find((b) => b.textContent?.includes('Open Full Bindings'));
        const skipCloseBtn = actionButtons.find((b) => b.textContent?.includes('Skip / Close'));
        expect(openFullBtn).toBeDefined();
        expect(skipCloseBtn).toBeDefined();

        (actionButtons[0] as HTMLElement).click();
        expect(saveSubmissions).toHaveLength(1);
        expect(saveSubmissions[0]!.Submission.InboxChannelSelections[0]!.Enabled).toBe(true);
        expect(saveSubmissions[0]!.Submission.SelectedAgentIds).toEqual(['agent-cos-1']);

        (openFullBtn as HTMLElement).click();
        (skipCloseBtn as HTMLElement).click();
        expect(fullBindings).toEqual([{ Type: m365Type, Account: newAccount }]);
        expect(closed).toHaveLength(1);
    });

    it('Step 2 OAuth reconnect pre-checks GrantedScopes, shows Granted badges, allows adding/removing scopes, and emits SubmitOAuth with selected Scopes', () => {
        const m365Type = makeType({
            DefaultScopes: [
                'openid',
                'profile',
                'email',
                'offline_access',
                'User.Read',
                'Mail.ReadWrite',
                'Calendars.ReadWrite',
            ],
            AvailableScopes: [
                { scope: 'User.Read', label: 'Profile', description: 'Read your basic profile' },
                { scope: 'Mail.ReadWrite', label: 'Mail (Read, Draft & Organize)', description: 'Read and organize mail' },
                { scope: 'Calendars.ReadWrite', label: 'Calendar (Read & Write)', description: 'Manage calendar events' },
                { scope: 'ChannelMessage.Read.All', label: 'Teams Channels', description: 'Read Teams channel messages' },
                { scope: 'Chat.Read', label: 'Teams Chats & DMs', description: 'Read Teams 1:1 and group chats' },
                { scope: 'OnlineMeetingTranscript.Read.All', label: 'Meeting Transcripts', description: 'Retrieve meeting transcripts' },
            ],
        });
        const existingAccount = {
            ID: 'acct-m365-1',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Label: 'Work M365',
            ExternalEmail: 'alex.morgan@northstar.example',
            GrantedScopes: 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite',
            Status: 'Connected',
        } as MJUserConnectedAccountEntity;

        const fixture = RenderComponentFixture(ConnectAccountWizardComponent, {
            imports: [CommonModule, FormsModule, MJConnectAccountDialogComponent, MJDialogComponent, MJDialogActionsComponent, MJSwitchComponent, MJButtonDirective],
            declarations: [ConnectAccountWizardComponent],
            inputs: {
                Visible: true,
                Step: 'configure',
                CanChangeType: false,
                SelectedType: m365Type,
                ExistingAccount: existingAccount,
                InitialLabel: 'Work M365',
            },
        });

        const submitted = Capture(fixture.componentInstance.SubmitOAuth);
        const checkboxes = QueryAll(fixture, '.ca-wizard-scope-item__checkbox') as HTMLInputElement[];
        expect(checkboxes).toHaveLength(6);
        // Currently granted scopes are pre-checked; new Teams/Transcript scopes start unchecked
        expect(checkboxes.map((cb) => cb.checked)).toEqual([true, true, true, false, false, false]);
        // Currently granted badges rendered on the 3 granted scopes
        const grantedBadges = QueryAll(fixture, '.ca-wizard-scope-item .ca-pill--success');
        expect(grantedBadges).toHaveLength(3);

        // Check Teams Channels, Teams Chats & DMs, and Meeting Transcripts; uncheck Calendar
        checkboxes[2].click();
        checkboxes[3].click();
        checkboxes[4].click();
        checkboxes[5].click();
        fixture.detectChanges(false);

        const reconnectBtn = QueryAll(fixture, 'mj-dialog-actions button[mjButton]').find((b) =>
            b.textContent?.includes('Reconnect & Authorize')
        ) as HTMLElement | undefined;
        expect(reconnectBtn).toBeDefined();
        reconnectBtn?.click();
        fixture.detectChanges(false);

        expect(submitted).toHaveLength(1);
        expect(submitted[0].ExistingAccount).toBe(existingAccount);
        expect(submitted[0].Label).toBe('Work M365');
        expect(submitted[0].Scopes).toEqual([
            'openid',
            'profile',
            'email',
            'offline_access',
            'User.Read',
            'Mail.ReadWrite',
            'ChannelMessage.Read.All',
            'Chat.Read',
            'OnlineMeetingTranscript.Read.All',
        ]);
    });

    it('Step 2 OAuth blocks submission when all scopes are unchecked', () => {
        const m365Type = makeType({
            DefaultScopes: ['openid', 'User.Read'],
            AvailableScopes: [
                { scope: 'User.Read', label: 'Profile' },
                { scope: 'Chat.Read', label: 'Teams Chats' },
            ],
        });

        const fixture = RenderComponentFixture(ConnectAccountWizardComponent, {
            imports: [CommonModule, FormsModule, MJConnectAccountDialogComponent, MJDialogComponent, MJDialogActionsComponent, MJSwitchComponent, MJButtonDirective],
            declarations: [ConnectAccountWizardComponent],
            inputs: {
                Visible: true,
                Step: 'configure',
                SelectedType: m365Type,
            },
        });

        const submitted = Capture(fixture.componentInstance.SubmitOAuth);
        const checkboxes = QueryAll(fixture, '.ca-wizard-scope-item__checkbox') as HTMLInputElement[];
        expect(checkboxes.map((cb) => cb.checked)).toEqual([true, false]);
        // Uncheck the only selected scope
        checkboxes[0].click();
        fixture.detectChanges(false);

        const continueBtn = QueryAll(fixture, 'mj-dialog-actions button[mjButton]').find((b) =>
            b.textContent?.includes('Continue with Microsoft 365')
        ) as HTMLElement | undefined;
        continueBtn?.click();
        fixture.detectChanges(false);

        expect(submitted).toHaveLength(0);
        expect(Text(fixture, '.ca-alert--error')).toContain('Select at least one permission to continue.');
    });
});
