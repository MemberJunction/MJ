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
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { MJConnectAccountDialogComponent } from '@memberjunction/ng-connected-accounts';
import { MJNotificationService } from '@memberjunction/ng-notifications';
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
        ResourceReattached$: EMPTY,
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
    MJConnectAccountDialogComponent,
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
    const mockCreateSimpleNotification = vi.fn<(message: string, style?: string, duration?: number) => void>();

    function stubNotifications(): void {
        mockCreateSimpleNotification.mockClear();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
            CreateSimpleNotification: mockCreateSimpleNotification,
        } as unknown as MJNotificationService);
    }

    afterEach(() => {
        vi.unstubAllGlobals();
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
            currentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex.morgan@northstar.example', Type: 'User' },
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
                            ExternalEmail: 'alex.morgan@northstar.example',
                            Status: 'Connected',
                        },
                        {
                            ID: 'acct-google-err',
                            TypeID: GOOGLE_TYPE_ID,
                            Type: 'Google Workspace',
                            ExternalEmail: 'claire.personal@example.com',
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
        expect(Text(fixture, '.ca-grid')).toContain('claire.personal@example.com');
    });

    it('renders Organization Connectors tab for non-Owner user WITH Connected Accounts: Manage Organization Connectors authorization', async () => {
        const orgAuthId = '704098C7-E0A3-4A8D-A3B0-6C796DDEA62B';
        const devRoleId = 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E';
        const provider = CreateFakeProvider({
            currentUser: {
                ID: 'dev-1',
                Name: 'Delegated Admin',
                Email: 'admin@northstar.example',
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
            currentUser: { ID: 'owner-1', Name: 'Owner Admin', Email: 'owner@northstar.example', Type: 'Owner' },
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
            currentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex.morgan@northstar.example', Type: 'User' },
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
                            ExternalEmail: 'alex.morgan@northstar.example',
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

    it('renders 1:M Work Surfaces woven into active accounts (M365=3, Google=3, Slack=1, GitHub=0) with DM controls, missing scope hint, turn-off confirmation, and zero AI budget cap UI', async () => {
        const GITHUB_TYPE_ID = '41431084-3060-4A8A-92C7-C3641FB2EA60';
        const WORK_SURFACE_ROWS = [
            {
                ID: 'C4100001-8A2B-4E91-9D31-000000000001',
                Code: 'MicrosoftMail',
                Name: 'Microsoft 365 Mail',
                Category: 'Mail',
                ConnectedAccountProvider: 'Microsoft 365',
                SupportsChannelSelection: false,
                SupportsDirectMessages: false,
                IsEnabledForOrg: true,
                DefaultDailyCostCapUSD: 1,
                IconClass: 'fa-solid fa-envelope',
                IsActive: true,
            },
            {
                ID: 'C4100001-8A2B-4E91-9D31-000000000003',
                Code: 'MicrosoftCalendar',
                Name: 'Microsoft 365 Calendar',
                Category: 'Calendar',
                ConnectedAccountProvider: 'Microsoft 365',
                SupportsChannelSelection: false,
                SupportsDirectMessages: false,
                IsEnabledForOrg: true,
                DefaultDailyCostCapUSD: 0.5,
                IconClass: 'fa-solid fa-calendar-days',
                IsActive: true,
            },
            {
                ID: 'C4100001-8A2B-4E91-9D31-000000000006',
                Code: 'TeamsChat',
                Name: 'Microsoft Teams Chat',
                Category: 'Chat',
                ConnectedAccountProvider: 'Microsoft 365',
                SupportsChannelSelection: true,
                SupportsDirectMessages: true,
                IsEnabledForOrg: true,
                DefaultDailyCostCapUSD: 1,
                IconClass: 'fa-brands fa-microsoft',
                IsActive: true,
            },
            {
                ID: 'C4100001-8A2B-4E91-9D31-000000000002',
                Code: 'Gmail',
                Name: 'Gmail',
                Category: 'Mail',
                ConnectedAccountProvider: 'Google',
                SupportsChannelSelection: false,
                SupportsDirectMessages: false,
                IsEnabledForOrg: true,
                DefaultDailyCostCapUSD: 1,
                IconClass: 'fa-brands fa-google',
                IsActive: true,
            },
            {
                ID: 'C4100001-8A2B-4E91-9D31-000000000004',
                Code: 'GoogleCalendar',
                Name: 'Google Calendar',
                Category: 'Calendar',
                ConnectedAccountProvider: 'Google',
                SupportsChannelSelection: false,
                SupportsDirectMessages: false,
                IsEnabledForOrg: true,
                DefaultDailyCostCapUSD: 0.5,
                IconClass: 'fa-regular fa-calendar',
                IsActive: true,
            },
            {
                ID: 'FDF5905C-26F1-4773-9D05-CAFF3459C6D7',
                Code: 'GoogleChat',
                Name: 'Google Chat',
                Category: 'Chat',
                ConnectedAccountProvider: 'Google',
                SupportsChannelSelection: true,
                SupportsDirectMessages: true,
                IsEnabledForOrg: true,
                DefaultDailyCostCapUSD: 1,
                IconClass: 'fa-brands fa-google',
                IsActive: true,
            },
            {
                ID: 'C4100001-8A2B-4E91-9D31-000000000005',
                Code: 'Slack',
                Name: 'Slack',
                Category: 'Chat',
                ConnectedAccountProvider: 'Slack',
                SupportsChannelSelection: true,
                SupportsDirectMessages: true,
                IsEnabledForOrg: true,
                DefaultDailyCostCapUSD: 1,
                IconClass: 'fa-brands fa-slack',
                IsActive: true,
            },
        ];

        const savedRecords: Array<Record<string, unknown>> = [];
        let nextSaveSucceeds = true;
        let nextSaveError = 'Server validation failed';

        const prefStore: Array<Record<string, unknown>> = [
            {
                ID: 'pref-m365-mail',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000001',
                UserConnectedAccountID: 'acct-m365-1',
                IsEnabled: true,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 1,
                ExclusionsJSON: JSON.stringify({ senders: ['noreply@vendor.test'], domains: ['ads.test'] }),
                AdminOptedInByUser: 'IT Admin',
                AdminOptedInAt: new Date('2026-12-01T12:00:00Z'),
                UserOptedOutAt: null,
                Revert: vi.fn(),
                Save: vi.fn(async function (this: Record<string, unknown>) {
                    savedRecords.push({ ...this });
                    if (!nextSaveSucceeds) {
                        this['LatestResult'] = { CompleteMessage: nextSaveError };
                        return false;
                    }
                    return true;
                }),
            },
            {
                ID: 'pref-m365-cal',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000003',
                UserConnectedAccountID: 'acct-m365-1',
                IsEnabled: false,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 0.5,
                ExclusionsJSON: null,
                AdminOptedInByUser: null,
                AdminOptedInAt: null,
                UserOptedOutAt: new Date('2026-12-02T12:00:00Z'),
                Revert: vi.fn(),
                Save: vi.fn(async function (this: Record<string, unknown>) {
                    savedRecords.push({ ...this });
                    return true;
                }),
            },
        ];

        const allCatalogTypes = [
            ...makeFakeTypes().map((t) => ({ ...t, IsEnabledForOrg: true })),
            {
                ID: GOOGLE_TYPE_ID,
                Name: 'Google',
                Code: 'google',
                Category: 'Productivity',
                Description: 'Google Workspace',
                IconClass: 'fa-brands fa-google',
                LogoURL: null,
                AuthFlow: 'OAuth2 PKCE',
                AllowMultiplePerUser: false,
                IsEnabledForOrg: true,
                OAuthConfigJSON: JSON.stringify({ envPrefix: 'GOOGLE' }),
                FieldSchemaJSON: null,
                Status: 'Active',
            },
            {
                ID: GITHUB_TYPE_ID,
                Name: 'GitHub',
                Code: 'github',
                Category: 'Developer Tools',
                Description: 'GitHub PAT',
                IconClass: 'fa-brands fa-github',
                LogoURL: null,
                AuthFlow: 'Personal Access Token',
                AllowMultiplePerUser: true,
                IsEnabledForOrg: true,
                OAuthConfigJSON: null,
                FieldSchemaJSON: JSON.stringify({ fields: [{ name: 'access_token', label: 'PAT', type: 'password', required: true }] }),
                Status: 'Active',
            },
        ];

        const provider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex.morgan@northstar.example', Type: 'User' },
            entityByName: fakeEntityByName,
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return allCatalogTypes;
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    return [
                        {
                            ID: 'acct-m365-1',
                            TypeID: M365_TYPE_ID,
                            Type: 'Microsoft 365',
                            Label: 'Work M365',
                            ExternalEmail: 'alex.morgan@northstar.example',
                            GrantedScopes: 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite',
                            Status: 'Connected',
                        },
                        {
                            ID: 'acct-google-1',
                            TypeID: GOOGLE_TYPE_ID,
                            Type: 'Google',
                            ExternalEmail: 'claire.personal@example.com',
                            GrantedScopes: 'openid email https://www.googleapis.com/auth/gmail.readonly',
                            Status: 'Connected',
                        },
                        {
                            ID: 'acct-slack-1',
                            TypeID: SLACK_TYPE_ID,
                            Type: 'Slack',
                            DisplayName: 'Northstar Slack',
                            GrantedScopes: 'channels:read,channels:history,users:read',
                            Status: 'Connected',
                        },
                        {
                            ID: 'acct-gh-1',
                            TypeID: GITHUB_TYPE_ID,
                            Type: 'GitHub',
                            DisplayName: 'alex-gh',
                            Status: 'Connected',
                        },
                    ];
                }
                if (params.EntityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                    return WORK_SURFACE_ROWS;
                }
                if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                    return prefStore;
                }
                return [];
            },
        });

        Object.assign(provider, {
            GetEntityObject: vi.fn(async () => {
                const obj: Record<string, unknown> = {
                    ID: `pref-new-${prefStore.length + 1}`,
                    UserID: '',
                    WorkSurfaceTypeID: '',
                    UserConnectedAccountID: null,
                    IsEnabled: false,
                    IncludeDirectMessages: false,
                    DailyCostCapUSD: 1,
                    LatestResult: null,
                    Save: vi.fn(async function (this: Record<string, unknown>) {
                        savedRecords.push({ ...this });
                        if (!nextSaveSucceeds) {
                            this['LatestResult'] = { CompleteMessage: nextSaveError };
                            return false;
                        }
                        prefStore.push(this);
                        return true;
                    }),
                };
                return obj;
            }),
        });

        stubNotifications();
        const fixture = RenderComponentFixture(ConnectedAccountsResourceComponent, {
            imports: DASHBOARD_IMPORTS,
            declarations: [
                ConnectedAccountsResourceComponent,
                ConnectAccountWizardComponent,
                ConnectedAccountBindingsDrawerComponent,
            ],
            providers: [{ provide: NavigationService, useValue: createNavStub() }],
            inputs: { Provider: provider, ParentTabId: 'tab-conn-ws' },
        });

        await fixture.componentInstance.LoadData();
        fixture.detectChanges(false);

        // 4 cards rendered: GitHub has 0 work surfaces, M365=3, Google=3, Slack=1
        const sections = QueryAll(fixture, '.ca-work-surfaces');
        expect(sections).toHaveLength(3);
        const allSurfaceRows = QueryAll(fixture, '.ca-ws-row');
        expect(allSurfaceRows).toHaveLength(7);
        // AI budget cap controls MUST NOT appear on connected accounts
        expect(fixture.nativeElement.textContent).not.toContain('/day');
        expect(Query(fixture, '.ca-ws-cap-input')).toBeNull();

        // Provenance + exclusions badge rendered on Microsoft 365 Mail; Opted out badge on Calendar
        const mailRow = Query(fixture, '[data-surface-code="MicrosoftMail"]') as HTMLElement;
        expect(mailRow.textContent).toContain('2 exclusions');
        expect(mailRow.textContent).toContain('Enabled by IT Admin');
        // Non-DM surface MUST NOT render Direct Messages sub-row
        expect(mailRow.querySelector('.ca-ws-dm-row')).toBeNull();

        const calRow = Query(fixture, '[data-surface-code="MicrosoftCalendar"]') as HTMLElement;
        expect(calRow.textContent).toContain('Opted out');

        // Teams Chat renders DM switch (default off) + missing Chat.Read scope hint
        const teamsRow = Query(fixture, '[data-surface-code="TeamsChat"]') as HTMLElement;
        const dmSwitch = teamsRow.querySelector('.ca-ws-dm-row button[role="switch"]') as HTMLButtonElement;
        expect(dmSwitch).not.toBeNull();
        expect(dmSwitch.getAttribute('aria-checked')).toBe('false');
        expect(teamsRow.textContent).toContain('Chat.Read');

        // Clicking Allow Direct Messages on Teams Chat (while parent surface is Off) enables both in one Save()
        dmSwitch.click();
        await vi.waitFor(() => expect(savedRecords.length).toBeGreaterThanOrEqual(1));
        await vi.waitFor(() => expect(fixture.componentInstance.BusyKeys.size).toBe(0));
        fixture.detectChanges(false);

        const dmSave = savedRecords.at(-1);
        expect(dmSave?.['WorkSurfaceTypeID']).toBe('C4100001-8A2B-4E91-9D31-000000000006');
        expect(dmSave?.['UserConnectedAccountID']).toBe('acct-m365-1');
        expect(dmSave?.['IsEnabled']).toBe(true);
        expect(dmSave?.['IncludeDirectMessages']).toBe(true);

        // Clicking Update Permissions on Teams Chat (when connector is available) opens the Reconnect wizard
        const m365Type = fixture.componentInstance.AccountTypes.find((t) => t.Code === 'microsoft365')!;
        m365Type.Configured = true;
        m365Type.Available = true;
        fixture.componentInstance.OnSearchChange('');
        fixture.detectChanges(false);
        const teamsRowAfterRefresh = Query(fixture, '[data-surface-code="TeamsChat"]') as HTMLElement;
        const updatePermsBtn = teamsRowAfterRefresh.querySelector(
            '.ca-ws-scope-hint button[mjButton]'
        ) as HTMLButtonElement;
        expect(updatePermsBtn?.textContent).toContain('Update Permissions');
        updatePermsBtn.click();
        fixture.detectChanges(false);
        expect(fixture.componentInstance.WizardVisible).toBe(true);
        expect(fixture.componentInstance.WizardStep).toBe('configure');
        fixture.componentInstance.CloseConnectWizard();
        fixture.detectChanges(false);

        // Turning OFF Microsoft 365 Mail opens alertdialog confirmation; Confirm saves IsEnabled=false
        const mailRowCurrent = Query(fixture, '[data-surface-code="MicrosoftMail"]') as HTMLElement;
        const mailSwitch = mailRowCurrent.querySelector('.ca-ws-row__main button[role="switch"]') as HTMLButtonElement;
        expect(mailSwitch.getAttribute('aria-checked')).toBe('true');
        mailSwitch.click();
        fixture.detectChanges(false);
        expect(fixture.componentInstance.PendingSurfaceDisable?.Surface.Code).toBe('MicrosoftMail');
        expect(Query(fixture, 'mj-dialog [role="alertdialog"]')).not.toBeNull();

        // Confirm button is leftmost in dialog actions (MJ dialog button placement)
        const dialogBtns = QueryAll(
            fixture,
            'mj-dialog mj-dialog-actions button[mjButton]'
        ) as HTMLButtonElement[];
        expect(dialogBtns[0]?.textContent?.trim()).toBe('Turn Off Surface');
        expect(dialogBtns[1]?.textContent?.trim()).toBe('Cancel');
        const countBeforeDisable = savedRecords.length;
        dialogBtns[0].click();
        await vi.waitFor(() => expect(savedRecords.length).toBeGreaterThan(countBeforeDisable));
        await vi.waitFor(() => expect(fixture.componentInstance.BusyKeys.size).toBe(0));
        fixture.detectChanges(false);

        const disableSave = savedRecords.at(-1);
        expect(disableSave?.['IsEnabled']).toBe(false);
        expect(disableSave?.['IncludeDirectMessages']).toBe(false);

        // Server Save() failure on an existing preference calls Revert() and surfaces LatestResult.CompleteMessage via Explorer shell toast
        nextSaveSucceeds = false;
        nextSaveError = 'Organization policy blocked direct message opt-in.';
        const slackRow = Query(fixture, '[data-surface-code="Slack"]') as HTMLElement;
        const slackDmSwitch = slackRow.querySelector('.ca-ws-dm-row button[role="switch"]') as HTMLButtonElement;
        const countBeforeFail = savedRecords.length;
        slackDmSwitch.click();
        await vi.waitFor(() => expect(savedRecords.length).toBeGreaterThan(countBeforeFail));
        await vi.waitFor(() => expect(fixture.componentInstance.BusyKeys.size).toBe(0));
        fixture.detectChanges(false);

        expect(mockCreateSimpleNotification).toHaveBeenCalledWith(
            'Organization policy blocked direct message opt-in.',
            'error',
            6000
        );
    });

    it('renders a primary Reconnect button directly on Disconnected cards when org-enabled and hides it when Disabled for Org', async () => {
        const provider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex.morgan@northstar.example', Type: 'User' },
            entityByName: fakeEntityByName,
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes(); // M365: IsEnabledForOrg=true, Slack: IsEnabledForOrg=false
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    return [
                        {
                            ID: 'acct-m365-disconnected',
                            TypeID: M365_TYPE_ID,
                            Type: 'Microsoft 365',
                            Label: 'Work M365',
                            ExternalEmail: 'alex.morgan@northstar.example',
                            Status: 'Disconnected',
                        },
                        {
                            ID: 'acct-slack-disconnected',
                            TypeID: SLACK_TYPE_ID,
                            Type: 'Slack',
                            Label: 'Team Slack',
                            DisplayName: 'Northstar Slack',
                            Status: 'Disconnected',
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
            inputs: { Provider: provider, ParentTabId: 'tab-conn-disc' },
        });

        await fixture.componentInstance.LoadData();
        fixture.detectChanges(false);

        const cards = QueryAll(fixture, '.ca-card');
        expect(cards).toHaveLength(2);

        const m365Card = cards.find((c) => c.textContent?.includes('Work M365')) as HTMLElement | undefined;
        const slackCard = cards.find((c) => c.textContent?.includes('Team Slack')) as HTMLElement | undefined;
        expect(m365Card).toBeDefined();
        expect(slackCard).toBeDefined();

        // Disconnected + IsEnabledForOrg=true -> shows prominent primary Reconnect alongside Access & Bindings (no Disconnect)
        const m365FooterBtns = Array.from(
            m365Card!.querySelectorAll('.ca-card__footer button[mjButton]')
        ) as HTMLButtonElement[];
        expect(m365FooterBtns.map((b) => b.textContent?.trim())).toEqual(['Access & Bindings', 'Reconnect']);
        const reconnectBtn = m365FooterBtns[1];
        expect(reconnectBtn.classList.contains('mj-btn--primary')).toBe(true);

        // Clicking Reconnect opens the Connect Wizard directly on step 'configure' for the disconnected account
        reconnectBtn.click();
        fixture.detectChanges(false);
        expect(fixture.componentInstance.WizardVisible).toBe(true);
        expect(fixture.componentInstance.WizardStep).toBe('configure');
        expect(fixture.componentInstance.WizardCanChangeType).toBe(false);
        expect(fixture.componentInstance.WizardExistingAccount?.ID).toBe('acct-m365-disconnected');
        expect(fixture.componentInstance.WizardSelectedType?.Code).toBe('microsoft365');

        // Disconnected + IsEnabledForOrg=false -> shows Disabled for Org badge and gates Reconnect off cleanly
        expect(slackCard!.textContent).toContain('Disabled for Org');
        const slackFooterBtns = Array.from(
            slackCard!.querySelectorAll('.ca-card__footer button[mjButton]')
        ) as HTMLButtonElement[];
        expect(slackFooterBtns.map((b) => b.textContent?.trim())).toEqual(['Access & Bindings']);
    });

    it('keeps Org Access toggle ON when org-enabled connector is blocked by Communication Provider policy, shows policy callout, and uses Explorer shell toast', async () => {
        stubNotifications();
        let slackEnabledInDb = false;
        const policyReason = "Personal delegated OAuth is disabled on Communication Provider 'Microsoft Graph'.";

        const fetchMock = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.endsWith('/oauth/connected-accounts/slack/org-enabled')) {
                slackEnabledInDb = true;
                return new Response(JSON.stringify({ success: true, enabledForOrg: true }), { status: 200 });
            }
            if (url.endsWith('/oauth/connected-accounts/providers')) {
                return new Response(
                    JSON.stringify({
                        providers: [
                            {
                                typeId: M365_TYPE_ID,
                                code: 'microsoft365',
                                enabledForOrg: true,
                                policyAllowed: false,
                                policyBlockedReason: policyReason,
                                configured: true,
                                available: false,
                            },
                            {
                                typeId: SLACK_TYPE_ID,
                                code: 'slack',
                                enabledForOrg: slackEnabledInDb,
                                policyAllowed: false,
                                policyBlockedReason: policyReason,
                                configured: true,
                                available: false,
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            return new Response('{}', { status: 404 });
        });
        vi.stubGlobal('fetch', fetchMock);

        const baseProvider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'owner-1', Name: 'Owner Admin', Email: 'owner@northstar.example', Type: 'Owner' },
            entityByName: fakeEntityByName,
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes().map((t) =>
                        t.ID === SLACK_TYPE_ID ? { ...t, IsEnabledForOrg: slackEnabledInDb } : t
                    );
                }
                return [];
            },
        });
        Object.setPrototypeOf(baseProvider, GraphQLDataProvider.prototype);
        Object.defineProperties(baseProvider, {
            ConfigData: {
                value: { MJAPIURL: 'http://localhost:4001', Token: 'jwt-owner-1' },
                configurable: true,
            },
        });

        const fixture = RenderComponentFixture(ConnectedAccountsResourceComponent, {
            imports: DASHBOARD_IMPORTS,
            declarations: [
                ConnectedAccountsResourceComponent,
                ConnectAccountWizardComponent,
                ConnectedAccountBindingsDrawerComponent,
            ],
            providers: [{ provide: NavigationService, useValue: createNavStub({ tab: 'admin' }) }],
            inputs: { Provider: baseProvider, ParentTabId: 'tab-conn-policy' },
        });

        await fixture.componentInstance.LoadData();
        fixture.componentInstance.OnTabChange('admin');
        fixture.detectChanges(false);

        const slackType = fixture.componentInstance.AccountTypes.find((t) => t.Code === 'slack')!;
        expect(slackType.EnabledForOrg).toBe(false);

        // Toggle Slack ON -> shell toast fires, NO inline green banner, and toggle STAYS ON after reload
        await fixture.componentInstance.OnOrgEnabledSwitchChange(slackType, true);
        fixture.detectChanges(false);

        expect(mockCreateSimpleNotification).toHaveBeenCalledWith(
            'Slack enabled for your organization.',
            'success',
            3500
        );
        expect(Query(fixture, '.ca-alert--success')).toBeNull();

        const reloadedSlack = fixture.componentInstance.AccountTypes.find((t) => t.Code === 'slack')!;
        expect(reloadedSlack.EnabledForOrg).toBe(true);
        expect(reloadedSlack.PolicyAllowed).toBe(false);
        expect(reloadedSlack.Available).toBe(false);
        expect(fixture.nativeElement.textContent).toContain('Blocked by Org Policy');
        expect(Text(fixture, '.ca-setup-hint--policy')).toContain(policyReason);
    });

    it('enabling a disabled connector with no policy block transitions straight to Ready without flashing Blocked by Org Policy', async () => {
        stubNotifications();
        let slackEnabledInDb = false;

        const fetchMock = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.endsWith('/oauth/connected-accounts/slack/org-enabled')) {
                slackEnabledInDb = true;
                return new Response(JSON.stringify({ success: true, enabledForOrg: true }), { status: 200 });
            }
            if (url.endsWith('/oauth/connected-accounts/providers')) {
                return new Response(
                    JSON.stringify({
                        providers: [
                            {
                                typeId: SLACK_TYPE_ID,
                                code: 'slack',
                                enabledForOrg: slackEnabledInDb,
                                policyAllowed: true,
                                policyBlockedReason: null,
                                configured: true,
                                available: slackEnabledInDb,
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            return new Response('{}', { status: 404 });
        });
        vi.stubGlobal('fetch', fetchMock);

        const baseProvider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'owner-1', Name: 'Owner Admin', Email: 'owner@northstar.example', Type: 'Owner' },
            entityByName: fakeEntityByName,
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes().map((t) =>
                        t.ID === SLACK_TYPE_ID ? { ...t, IsEnabledForOrg: slackEnabledInDb } : t
                    );
                }
                return [];
            },
        });
        Object.setPrototypeOf(baseProvider, GraphQLDataProvider.prototype);
        Object.defineProperties(baseProvider, {
            ConfigData: {
                value: { MJAPIURL: 'http://localhost:4001', Token: 'jwt-owner-1' },
                configurable: true,
            },
        });

        const fixture = RenderComponentFixture(ConnectedAccountsResourceComponent, {
            imports: DASHBOARD_IMPORTS,
            declarations: [
                ConnectedAccountsResourceComponent,
                ConnectAccountWizardComponent,
                ConnectedAccountBindingsDrawerComponent,
            ],
            providers: [{ provide: NavigationService, useValue: createNavStub({ tab: 'admin' }) }],
            inputs: { Provider: baseProvider, ParentTabId: 'tab-conn-enable-clean' },
        });

        await fixture.componentInstance.LoadData();
        fixture.componentInstance.OnTabChange('admin');
        fixture.detectChanges(false);

        const slackType = fixture.componentInstance.AccountTypes.find((t) => t.Code === 'slack')!;
        expect(slackType.EnabledForOrg).toBe(false);

        await fixture.componentInstance.OnOrgEnabledSwitchChange(slackType, true);
        fixture.detectChanges(false);

        const reloadedSlack = fixture.componentInstance.AccountTypes.find((t) => t.Code === 'slack')!;
        expect(reloadedSlack.EnabledForOrg).toBe(true);
        expect(reloadedSlack.PolicyAllowed).toBe(true);
        expect(reloadedSlack.Available).toBe(true);
        expect(Query(fixture, '.ca-setup-hint--policy')).toBeNull();
        expect(fixture.nativeElement.textContent).not.toContain('Blocked by Org Policy');
    });

    it('surfaces a non-blocking actionable error banner when GET /providers rejects with Failed to fetch', async () => {
        stubNotifications();
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

        const baseProvider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'owner-1', Name: 'Owner Admin', Email: 'owner@northstar.example', Type: 'Owner' },
            entityByName: fakeEntityByName,
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return makeFakeTypes();
                }
                return [];
            },
        });
        Object.setPrototypeOf(baseProvider, GraphQLDataProvider.prototype);
        Object.defineProperties(baseProvider, {
            ConfigData: {
                value: { MJAPIURL: 'http://localhost:4001', Token: 'jwt-owner-1' },
                configurable: true,
            },
        });

        const fixture = RenderComponentFixture(ConnectedAccountsResourceComponent, {
            imports: DASHBOARD_IMPORTS,
            declarations: [
                ConnectedAccountsResourceComponent,
                ConnectAccountWizardComponent,
                ConnectedAccountBindingsDrawerComponent,
            ],
            providers: [{ provide: NavigationService, useValue: createNavStub({ tab: 'admin' }) }],
            inputs: { Provider: baseProvider, ParentTabId: 'tab-conn-cors-err' },
        });

        await fixture.componentInstance.LoadData();
        fixture.componentInstance.OnTabChange('admin');
        fixture.detectChanges(false);

        const alertBanner = Query(fixture, '.ca-alert--error[role="alert"]');
        expect(alertBanner).not.toBeNull();
        expect(alertBanner?.textContent).toContain('http://localhost:4001');
        expect(alertBanner?.textContent).toContain('MJ_EXPLORER_URL');
        expect(alertBanner?.textContent).toContain('cors.allowedOrigins');
        // Cards still render non-blockingly underneath the banner
        expect(QueryAll(fixture, '.ca-card').length).toBeGreaterThan(0);
    });
});
