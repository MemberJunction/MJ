import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { describe, expect, it } from 'vitest';
import type {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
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
            imports: [CommonModule, FormsModule, MJDialogComponent, MJDialogActionsComponent, MJSwitchComponent, MJButtonDirective],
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
            imports: [CommonModule, FormsModule, MJDialogComponent, MJDialogActionsComponent, MJSwitchComponent, MJButtonDirective],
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

    it('Step 3 renders agent <mj-switch> quick-binds and emits ToggleQuickBindAgent, OpenFullBindings, and Closed', () => {
        const m365Type = makeType({});
        const newAccount = {
            ID: 'acct-new-1',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Label: 'Work',
            ExternalEmail: 'amith@bluecypress.io',
            Status: 'Connected',
        } as MJUserConnectedAccountEntity;
        const juanAgent: ConnectedAccountBindingTargetOption = {
            EntityName: 'MJ: AI Agents',
            EntityID: 'ent-agents',
            RecordID: 'agent-juan-1',
            Name: 'Juan',
            Subtitle: 'Personal agent',
            IconClass: 'fa-solid fa-robot',
        };
        const bindings: MJUserConnectedAccountBindingEntity[] = [];

        const fixture = RenderComponentFixture(ConnectAccountWizardComponent, {
            imports: [CommonModule, FormsModule, MJDialogComponent, MJDialogActionsComponent, MJSwitchComponent, MJButtonDirective],
            declarations: [ConnectAccountWizardComponent],
            inputs: {
                Visible: true,
                Step: 'bind-agents',
                SelectedType: m365Type,
                NewlyConnectedAccount: newAccount,
                AgentTargets: [juanAgent],
                AccountBindings: bindings,
            },
        });

        const quickToggles = Capture(fixture.componentInstance.ToggleQuickBindAgent);
        const fullBindings = Capture(fixture.componentInstance.OpenFullBindings);
        const closed = Capture(fixture.componentInstance.Closed);

        expect(Text(fixture, '.ca-alert--success')).toContain('Microsoft 365 connected');
        expect(fixture.nativeElement.textContent).toContain('Juan');

        fixture.componentInstance.OnAgentToggle(juanAgent);
        fixture.detectChanges(false);
        expect(quickToggles).toEqual([{ Account: newAccount, Target: juanAgent }]);

        const actionButtons = QueryAll(fixture, 'mj-dialog-actions button[mjButton]');
        const openFullBtn = actionButtons.find((b) => b.textContent?.includes('Open Full Bindings'));
        const doneBtn = actionButtons.find((b) => b.textContent?.trim() === 'Done');
        expect(openFullBtn).toBeDefined();
        expect(doneBtn).toBeDefined();

        (openFullBtn as HTMLElement).click();
        (doneBtn as HTMLElement).click();
        expect(fullBindings).toEqual([{ Type: m365Type, Account: newAccount }]);
        expect(closed).toHaveLength(1);
    });
});
