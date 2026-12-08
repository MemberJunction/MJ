import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EMPTY } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    EntityInfo,
    type RunViewParams,
    UserRoleInfo,
} from '@memberjunction/core';
import {
    CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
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

function fakeEntityByName(name: string): EntityInfo {
    return new EntityInfo({ ID: `ent-${name}`, Name: name, Fields: [] });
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
                defaultScopes: 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite',
                availableScopes: [
                    { scope: 'User.Read', label: 'Profile', description: 'Read profile' },
                    { scope: 'Mail.ReadWrite', label: 'Mail', description: 'Read and organize mail' },
                    { scope: 'Calendars.ReadWrite', label: 'Calendar', description: 'Manage calendar' },
                    { scope: 'ChannelMessage.Read.All', label: 'Teams Channels', description: 'Read Teams channel messages' },
                    { scope: 'Chat.Read', label: 'Teams Chats & DMs', description: 'Read Teams chats' },
                    { scope: 'OnlineMeetingTranscript.Read.All', label: 'Meeting Transcripts', description: 'Read Teams transcripts' },
                ],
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
            entityByName: fakeEntityByName,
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

        expect(fixture.componentInstance.CanManageOrgConnectors).toBe(false);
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
        const provider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
            entityByName: fakeEntityByName,
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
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

    it('renders Organization Connectors tab for non-Owner user WITH Connected Accounts: Manage Organization Connectors authorization', async () => {
        const orgAuthId = '704098C7-E0A3-4A8D-A3B0-6C796DDEA62B';
        const devRoleId = 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E';
        const provider = CreateFakeProvider({
            currentUser: {
                ID: 'dev-1',
                Name: 'Delegated Admin',
                Email: 'admin@bluecypress.io',
                Type: 'User',
                UserRoles: [new UserRoleInfo({ UserID: 'dev-1', RoleID: devRoleId })],
            },
            entityByName: fakeEntityByName,
            runViewResults: (params: RunViewParams) => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes();
                }
                return [];
            },
        });
        Object.assign(provider, {
            Authorizations: [
                new AuthorizationInfo({
                    ID: orgAuthId,
                    Name: CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
                    ParentID: null,
                    IsActive: true,
                }),
            ],
            AuthorizationRoles: [
                new AuthorizationRoleInfo({
                    ID: 'ar-dev-1',
                    AuthorizationID: orgAuthId,
                    RoleID: devRoleId,
                    Type: 'Allow',
                }),
            ],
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
            inputs: { Provider: provider, ParentTabId: 'tab-conn-auth' },
        });

        await fixture.componentInstance.LoadData();
        fixture.detectChanges(false);

        expect(fixture.componentInstance.CanManageOrgConnectors).toBe(true);
        const tabs = QueryAll(fixture, 'mj-tab-nav [role="tab"]');
        expect(tabs.map((t) => t.textContent?.trim())).toEqual(
            expect.arrayContaining([expect.stringContaining('My Accounts'), expect.stringContaining('Organization Connectors')])
        );

        const adminTab = tabs.find((t) => t.textContent?.includes('Organization Connectors')) as HTMLElement;
        adminTab.click();
        fixture.detectChanges(false);

        expect(fixture.componentInstance.ActiveTab).toBe('admin');
        expect(Text(fixture, '.ca-setup-hint')).toContain('M365_CLIENT_ID');
        expect(QueryAll(fixture, 'mj-switch')).toHaveLength(2);
    });

    it('renders Owner-only Organization Connectors tab with readiness badges, <mj-switch>, and OAuth credential hints', async () => {
        const provider = CreateFakeProvider({
            currentUser: { ID: 'owner-1', Name: 'Owner Admin', Email: 'owner@bluecypress.io', Type: 'Owner' },
            entityByName: fakeEntityByName,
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

        expect(fixture.componentInstance.CanManageOrgConnectors).toBe(true);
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

    it('opens the Connect Wizard on Reconnect for OAuth accounts with GrantedScopes pre-checked and sends selected scopes to POST /start', async () => {
        const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.endsWith('/oauth/connected-accounts/providers')) {
                return new Response(
                    JSON.stringify({
                        providers: [
                            {
                                typeId: M365_TYPE_ID,
                                code: 'microsoft365',
                                enabledForOrg: true,
                                configured: true,
                                available: true,
                                defaultScopes: 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite',
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            return new Response(
                JSON.stringify({
                    authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?prompt=consent',
                    launchUrl: 'https://api.example.com/oauth/connected-accounts/microsoft365/start-redirect?ticket=t1',
                }),
                { status: 200 }
            );
        });
        vi.stubGlobal('fetch', fetchMock);
        const openSpy = vi.spyOn(window, 'open').mockReturnValue({ closed: false } as Window);

        const baseProvider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
            entityByName: fakeEntityByName,
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes();
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    return [
                        {
                            ID: 'acct-m365-1',
                            TypeID: M365_TYPE_ID,
                            Type: 'Microsoft 365',
                            Label: 'Work M365',
                            ExternalEmail: 'amith@bluecypress.io',
                            GrantedScopes: 'openid profile email offline_access User.Read Mail.ReadWrite',
                            Status: 'Connected',
                        },
                    ];
                }
                return [];
            },
        });
        Object.setPrototypeOf(baseProvider, GraphQLDataProvider.prototype);
        Object.defineProperties(baseProvider, {
            ConfigData: {
                value: { MJAPIURL: 'https://api.example.com', Token: 'jwt-user-1' },
                configurable: true,
            },
            Authorizations: { value: [], configurable: true },
            AuthorizationRoles: { value: [], configurable: true },
        });

        try {
            const fixture = RenderComponentFixture(ConnectedAccountsResourceComponent, {
                imports: DASHBOARD_IMPORTS,
                declarations: [
                    ConnectedAccountsResourceComponent,
                    ConnectAccountWizardComponent,
                    ConnectedAccountBindingsDrawerComponent,
                ],
                providers: [{ provide: NavigationService, useValue: createNavStub() }],
                inputs: { Provider: baseProvider, ParentTabId: 'tab-conn-reconn' },
            });

            await fixture.componentInstance.LoadData();
            fixture.detectChanges(false);

            // Click Reconnect on the Microsoft 365 account card
            const reconnectCardBtn = QueryAll(fixture, '.ca-card__footer button[mjButton]').find((b) =>
                b.textContent?.includes('Reconnect')
            ) as HTMLElement | undefined;
            expect(reconnectCardBtn).toBeDefined();
            reconnectCardBtn?.click();
            fixture.detectChanges(false);

            // Opens wizard on 'configure' step instead of immediately firing POST /start
            expect(fixture.componentInstance.WizardVisible).toBe(true);
            expect(fixture.componentInstance.WizardStep).toBe('configure');
            expect(fixture.componentInstance.WizardCanChangeType).toBe(false);
            expect(fixture.componentInstance.WizardExistingAccount?.ID).toBe('acct-m365-1');
            expect(openSpy).not.toHaveBeenCalled();

            // Checkboxes reflect currently granted scopes (User.Read + Mail.ReadWrite) and all AvailableScopes are shown
            const checkboxes = QueryAll(
                fixture,
                'mj-connect-account-wizard .ca-wizard-scope-item__checkbox'
            ) as HTMLInputElement[];
            expect(checkboxes).toHaveLength(6);
            expect(checkboxes.map((cb) => cb.checked)).toEqual([true, true, false, false, false, false]);

            // User selects Teams Channels, Teams Chats & DMs, and Meeting Transcripts
            checkboxes[3].click();
            checkboxes[4].click();
            checkboxes[5].click();
            fixture.detectChanges(false);

            const authorizeBtn = QueryAll(
                fixture,
                'mj-connect-account-wizard mj-dialog-actions button[mjButton]'
            ).find((b) => b.textContent?.includes('Reconnect & Authorize')) as HTMLElement | undefined;
            expect(authorizeBtn).toBeDefined();
            authorizeBtn?.click();
            await Promise.resolve();
            await Promise.resolve();

            const startCall = fetchMock.mock.calls.find(([url]) =>
                String(url).endsWith('/oauth/connected-accounts/microsoft365/start')
            );
            expect(startCall).toBeDefined();
            const sentBody = JSON.parse(String(startCall?.[1]?.body ?? '{}')) as {
                accountId?: string;
                label?: string;
                scopes?: string;
            };
            expect(sentBody.accountId).toBe('acct-m365-1');
            expect(sentBody.label).toBe('Work M365');
            const sentScopes = (sentBody.scopes ?? '').split(' ');
            expect(sentScopes).toEqual(
                expect.arrayContaining([
                    'openid',
                    'profile',
                    'email',
                    'offline_access',
                    'User.Read',
                    'Mail.ReadWrite',
                    'ChannelMessage.Read.All',
                    'Chat.Read',
                    'OnlineMeetingTranscript.Read.All',
                ])
            );
            expect(sentScopes).not.toContain('Calendars.ReadWrite');
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
