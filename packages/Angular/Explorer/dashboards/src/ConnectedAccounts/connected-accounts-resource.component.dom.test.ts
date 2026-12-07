import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EMPTY } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunViewParams } from '@memberjunction/core';
import {
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    MJButtonDirective,
    MJDialogActionsComponent,
    MJDialogComponent,
    MJEmptyStateComponent,
    MJFilterChipComponent,
    MJFilterFieldComponent,
    MJFilterPanelComponent,
    MJFilterPopoverComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageSearchComponent,
    MJRefreshButtonComponent,
    MjSlidePanelComponent,
    MJStatBadgeComponent,
    MJSwitchComponent,
    MJTabNavComponent,
} from '@memberjunction/ng-ui-components';
import {
    Click,
    CreateFakeProvider,
    Query,
    QueryAll,
    RenderComponentFixture,
    StubLoadingComponent,
    Text,
} from '@memberjunction/ng-test-utils';
import { ConnectAccountWizardComponent } from './connect-account-wizard.component';
import { ConnectedAccountBindingsDrawerComponent } from './connected-account-bindings-drawer.component';
import { ConnectedAccountsResourceComponent } from './connected-accounts-resource.component';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const GOOGLE_TYPE_ID = '6E72B9A1-1234-4B56-89AB-CDEF01234567';
const SLACK_TYPE_ID = '5BD74A9F-AE6B-4B41-91C6-CEB34763F983';

function createNavStub(initialParams: Record<string, string> = {}) {
    return {
        QueryParamChanged$: EMPTY,
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        UpdateTabQueryParams: vi.fn(),
        ObserveTabQueryParams: () => EMPTY,
        GetTabQueryParams: () => initialParams,
        IsTabShowingResource: vi.fn(() => true),
    };
}

function makeFakeTypes() {
    return [
        {
            ID: M365_TYPE_ID,
            Name: 'Microsoft 365',
            Code: 'microsoft365',
            Category: 'Productivity',
            Description: 'Microsoft 365 mail and calendar',
            IconClass: 'fa-brands fa-microsoft',
            LogoURL: null,
            AuthFlow: 'OAuth2 PKCE',
            AllowMultiplePerUser: false,
            IsEnabledForOrg: true,
            OAuthConfigJSON: JSON.stringify({
                envPrefix: 'M365',
                authorizeUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize',
                tokenUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token',
                credentialNames: ['Microsoft 365 OAuth'],
            }),
            FieldSchemaJSON: null,
            Status: 'Active',
        },
        {
            ID: SLACK_TYPE_ID,
            Name: 'Slack',
            Code: 'slack',
            Category: 'Communication',
            Description: 'Slack messaging',
            IconClass: 'fa-brands fa-slack',
            LogoURL: null,
            AuthFlow: 'OAuth2',
            AllowMultiplePerUser: true,
            IsEnabledForOrg: false,
            OAuthConfigJSON: JSON.stringify({ envPrefix: 'SLACK' }),
            FieldSchemaJSON: null,
            Status: 'Active',
        },
    ];
}

const DASHBOARD_IMPORTS = [
    CommonModule,
    FormsModule,
    MJButtonDirective,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJEmptyStateComponent,
    MJFilterChipComponent,
    MJFilterFieldComponent,
    MJFilterPanelComponent,
    MJFilterPopoverComponent,
    StubLoadingComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageSearchComponent,
    MJRefreshButtonComponent,
    MjSlidePanelComponent,
    MJStatBadgeComponent,
    MJSwitchComponent,
    MJTabNavComponent,
];

describe('ConnectedAccountsResourceComponent (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders non-Owner My Accounts view cleanly with empty-state Connect CTA and zero admin chrome', async () => {
        const provider = CreateFakeProvider({
            currentUser: { ID: 'user-1', Name: 'Standard User', Email: 'user@example.com', Type: 'User' },
            entityByName: (name) => ({ ID: `ent-${name}`, Name: name } as never),
            runViewResults: (params: RunViewParams) => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes();
                }
                return [];
            },
        });
        const navStub = createNavStub({ tab: 'admin' });

        const fixture = RenderComponentFixture(ConnectedAccountsResourceComponent, {
            imports: DASHBOARD_IMPORTS,
            declarations: [
                ConnectedAccountsResourceComponent,
                ConnectAccountWizardComponent,
                ConnectedAccountBindingsDrawerComponent,
            ],
            providers: [{ provide: NavigationService, useValue: navStub }],
            inputs: { Provider: provider, ParentTabId: 'tab-conn-1' },
        });

        await fixture.componentInstance.LoadData();
        fixture.detectChanges(false);

        expect(fixture.componentInstance.IsOwnerAdmin).toBe(false);
        expect(fixture.componentInstance.ActiveTab).toBe('accounts');
        expect(fixture.componentInstance.TabsConfig).toEqual([]);
        expect(Query(fixture, 'mj-tab-nav')).toBeNull();
        expect(fixture.nativeElement.textContent).not.toContain('Organization Connectors');
        expect(fixture.nativeElement.textContent).not.toContain('Disable for Org');

        // Rejects client-tool tab switch to admin fail-closed
        const tools = navStub.SetAgentClientTools.mock.calls.at(-1)?.[1] as Array<{
            Name: string;
            Handler: (params: Record<string, unknown>) => Promise<{ Success: boolean }>;
        }>;
        const switchTool = tools.find((t) => t.Name === 'SwitchConnectedAccountsTab');
        expect(await switchTool?.Handler({ tab: 'admin' })).toEqual(expect.objectContaining({ Success: false }));

        // Clicking empty state CTA opens the guided + Connect Account wizard
        const ctaButton = Query(fixture, 'mj-empty-state button[mjButton]') as HTMLElement | null;
        expect(ctaButton?.textContent).toContain('Connect Your First Account');
        ctaButton?.click();
        fixture.detectChanges(false);
        expect(fixture.componentInstance.WizardVisible).toBe(true);
        expect(Query(fixture, 'mj-connect-account-wizard .mj-dialog-container')).not.toBeNull();
    });

    it('renders non-Owner active & attention personal accounts without any admin org toggles', async () => {
        const provider = CreateFakeProvider({
            currentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
            entityByName: (name) => ({ ID: `ent-${name}`, Name: name } as never),
            runViewResults: (params: RunViewParams) => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes();
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    return [
                        {
                            ID: 'acct-m365-1',
                            TypeID: M365_TYPE_ID,
                            Type: 'Microsoft 365',
                            Label: 'Work Mail',
                            ExternalEmail: 'amith@bluecypress.io',
                            Status: 'Connected',
                        },
                        {
                            ID: 'acct-google-err',
                            TypeID: GOOGLE_TYPE_ID,
                            Type: 'Google Workspace',
                            ExternalEmail: 'amith@gmail.com',
                            Status: 'Expired',
                            LastError: 'Refresh token expired',
                        },
                    ];
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME) {
                    return [
                        {
                            ID: 'bind-1',
                            UserConnectedAccountID: 'acct-m365-1',
                            TargetEntityID: 'ent-MJ: AI Agents',
                            TargetEntity: 'MJ: AI Agents',
                            TargetRecordID: 'agent-juan',
                            IsEnabled: true,
                        },
                    ];
                }
                return [];
            },
        });

        const fixture = RenderComponentFixture(ConnectedAccountsResourceComponent, {
            imports: DASHBOARD_IMPORTS,
            declarations: [
                ConnectedAccountsResourceComponent,
                ConnectAccountWizardComponent,
                ConnectedAccountBindingsDrawerComponent,
            ],
            providers: [{ provide: NavigationService, useValue: createNavStub() }],
            inputs: { Provider: provider, ParentTabId: 'tab-conn-2' },
        });

        await fixture.componentInstance.LoadData();
        fixture.detectChanges(false);

        const cards = QueryAll(fixture, '.ca-card');
        expect(cards).toHaveLength(2);
        expect(Text(fixture, '.ca-grid')).toContain('Work Mail');
        expect(Text(fixture, '.ca-grid')).toContain('Refresh token expired');
        expect(Text(fixture, '.ca-grid')).toContain('1 bound');
        expect(fixture.nativeElement.textContent).not.toContain('Disable for Org');

        const attentionChip = QueryAll(fixture, 'mj-filter-chip').find((c) =>
            c.textContent?.includes('Needs Attention')
        ) as HTMLElement | undefined;
        expect(attentionChip).toBeDefined();
        Click(fixture, 'mj-filter-chip:nth-of-type(3) button');
        fixture.detectChanges(false);
        expect(QueryAll(fixture, '.ca-card')).toHaveLength(1);
        expect(Text(fixture, '.ca-grid')).toContain('amith@gmail.com');
    });

    it('renders Owner-only Organization Connectors tab with readiness badges, <mj-switch>, and OAuth credential hints', async () => {
        const provider = CreateFakeProvider({
            currentUser: { ID: 'owner-1', Name: 'Owner Admin', Email: 'owner@bluecypress.io', Type: 'Owner' },
            entityByName: (name) => ({ ID: `ent-${name}`, Name: name } as never),
            runViewResults: (params: RunViewParams) => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes();
                }
                return [];
            },
        });

        const navStub = createNavStub();
        const fixture = RenderComponentFixture(ConnectedAccountsResourceComponent, {
            imports: DASHBOARD_IMPORTS,
            declarations: [
                ConnectedAccountsResourceComponent,
                ConnectAccountWizardComponent,
                ConnectedAccountBindingsDrawerComponent,
            ],
            providers: [{ provide: NavigationService, useValue: navStub }],
            inputs: { Provider: provider, ParentTabId: 'tab-conn-3' },
        });

        await fixture.componentInstance.LoadData();
        fixture.detectChanges(false);

        expect(fixture.componentInstance.IsOwnerAdmin).toBe(true);
        const tabs = QueryAll(fixture, 'mj-tab-nav [role="tab"]');
        expect(tabs.map((t) => t.textContent?.trim())).toEqual(
            expect.arrayContaining([expect.stringContaining('My Accounts'), expect.stringContaining('Organization Connectors')])
        );

        const adminTab = tabs.find((t) => t.textContent?.includes('Organization Connectors')) as HTMLElement;
        adminTab.click();
        fixture.detectChanges(false);

        expect(fixture.componentInstance.ActiveTab).toBe('admin');
        expect(navStub.UpdateTabQueryParams).toHaveBeenLastCalledWith(
            'tab-conn-3',
            expect.objectContaining({ tab: 'admin' }),
            expect.any(Object)
        );
        expect(Text(fixture, '.ca-setup-hint')).toContain('M365_CLIENT_ID');
        expect(Text(fixture, '.ca-setup-hint')).toContain('M365_CLIENT_SECRET');
        expect(Text(fixture, '.ca-setup-hint')).toContain('M365_TENANT_ID');
        expect(Text(fixture, '.ca-setup-hint')).toContain('/oauth/connected-accounts/microsoft365/callback');
        expect(QueryAll(fixture, 'mj-switch')).toHaveLength(2);
    });
});
