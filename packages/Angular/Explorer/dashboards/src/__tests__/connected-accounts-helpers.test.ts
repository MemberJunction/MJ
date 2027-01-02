import { describe, it, expect, vi } from 'vitest';
import type {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
} from '@memberjunction/core-entities';
import { UUIDMap } from '@memberjunction/global';
import {
    BuildConnectedAccountsAgentContext,
    BuildInitialSecretFieldValues,
    BuildInitialSelectedOAuthScopes,
    BuildSubmittedOAuthScopes,
    CompleteOAuthPendingConnection,
    ExtractConnectedAccountTypeSetupHint,
    ExtractCurrentlyGrantedScopeSet,
    ExtractRequiredBaseOAuthScopes,
    FindBindingForTarget,
    FormatAccountIdentityBadge,
    FormatTokenExpiryRelative,
    IsOAuthAuthFlow,
    IsSecretAuthFlow,
    LaunchOAuthConsentPopup,
    MergeConnectedAccountTypeCatalog,
    ParseBindingAllowedScopes,
    ParseOAuthScopeTokens,
    SanitizeConnectedAccountIconClass,
    SanitizeConnectedAccountLogoUrl,
    SerializeBindingAllowedScopes,
    ValidateOAuthAuthorizeUrl,
    ValidateOAuthLaunchUrl,
    ValidateSecretFormInputs,
    type ConnectedAccountTypeCatalogItem,
    type RawConnectedAccountProviderAvailability,
} from '../ConnectedAccounts/connected-accounts-helpers';
import {
    DisconnectConnectedAccount,
    FetchConnectedAccountProviders,
    SetConnectedAccountOrgEnabled,
    StartConnectedAccountOAuth,
    SubmitConnectedAccountSecret,
} from '../ConnectedAccounts/connected-accounts-api';
import {
    BuildConnectedAccountsClientTools,
    BuildConnectedAccountsQueryParams,
    BuildMyConnectedAccountItems,
    FilterConnectWizardTypes,
    GroupAdminAccountTypeCards,
    GroupConnectedAccountCards,
    ParseConnectedAccountsQueryState,
} from '../ConnectedAccounts/connected-accounts-view-models';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const GITHUB_TYPE_ID = '9A2F1123-1111-4111-9111-111111111111';
const SLACK_TYPE_ID = '5BD74A9F-AE6B-4B41-91C6-CEB34763F983';
const GOOGLE_TYPE_ID = '6E72B9A1-1234-4B56-89AB-CDEF01234567';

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
        AvailableScopes: [],
        Status: 'Active',
        SetupHint: null,
        ...overrides,
    };
}

describe('connected-accounts-helpers', () => {
    it('classifies OAuth and Secret auth flows accurately', () => {
        expect(IsOAuthAuthFlow('OAuth2 PKCE')).toBe(true);
        expect(IsOAuthAuthFlow('OAuth2')).toBe(true);
        expect(IsOAuthAuthFlow('API Key')).toBe(false);
        expect(IsSecretAuthFlow('API Key')).toBe(true);
        expect(IsSecretAuthFlow('Personal Access Token')).toBe(true);
        expect(IsSecretAuthFlow('OAuth2 PKCE')).toBe(false);
    });

    it('formats human-readable expiry countdowns and identity badges', () => {
        const now = Date.parse('2026-12-06T12:00:00.000Z');
        expect(FormatTokenExpiryRelative(new Date(now + 54 * 60 * 1000), now)).toBe('Expires in 54m');
        expect(FormatTokenExpiryRelative(new Date(now + (2 * 60 + 15) * 60 * 1000), now)).toBe('Expires in 2h 15m');
        expect(FormatTokenExpiryRelative(new Date(now + 3 * 24 * 60 * 60 * 1000), now)).toBe('Expires in 3d');
        expect(FormatTokenExpiryRelative(new Date(now - 5000), now)).toBe('Expired');
        expect(FormatTokenExpiryRelative(null, now)).toBeNull();

        expect(
            FormatAccountIdentityBadge(
                {
                    ExternalEmail: 'alex.morgan@northstar.example',
                    DisplayName: 'Alex',
                    ExternalAccountID: 'aad-1',
                    Status: 'Connected',
                    ExpiresAt: new Date(now + 54 * 60 * 1000),
                },
                now
            )
        ).toBe('Connected as alex.morgan@northstar.example · Expires in 54m');

        expect(
            FormatAccountIdentityBadge(
                {
                    ExternalEmail: null,
                    DisplayName: 'alex-gh',
                    ExternalAccountID: 'alex-gh',
                    Status: 'Connected',
                    ExpiresAt: null,
                },
                now
            )
        ).toBe('Connected as alex-gh');
    });

    it('parses and serializes AllowedScopesJSON cleanly (empty -> [] fail-closed, allowAllScopes -> null)', () => {
        expect(ParseBindingAllowedScopes(null)).toEqual([]);
        expect(ParseBindingAllowedScopes('not-json')).toEqual([]);
        expect(ParseBindingAllowedScopes('["Mail.ReadWrite", "Calendars.ReadWrite"]')).toEqual([
            'Mail.ReadWrite',
            'Calendars.ReadWrite',
        ]);
        expect(SerializeBindingAllowedScopes([])).toBe('[]');
        expect(SerializeBindingAllowedScopes([], true)).toBeNull();
        expect(SerializeBindingAllowedScopes(['Mail.ReadWrite', 'Mail.ReadWrite', '  '])).toBe('["Mail.ReadWrite"]');
    });

    it('validates FieldSchemaJSON inputs before secret submission', () => {
        const schema = {
            fields: [
                { name: 'username', label: 'Username', type: 'text' as const, required: true },
                { name: 'access_token', label: 'Personal Access Token', type: 'password' as const, required: true },
            ],
        };
        expect(ValidateSecretFormInputs(schema, { username: 'alex' })).toContain('Personal Access Token');
        expect(ValidateSecretFormInputs(schema, { username: 'alex', access_token: 'ghp_123' })).toBeNull();
    });

    it('groups legacy cards by category order, applies search/category/status filters, and counts enabled bindings', () => {
        const types = [
            makeType({ TypeId: GITHUB_TYPE_ID, Name: 'GitHub', Code: 'github', Category: 'Developer Tools', AuthFlow: 'Personal Access Token' }),
            makeType({ TypeId: M365_TYPE_ID, Name: 'Microsoft 365', Code: 'microsoft365', Category: 'Productivity' }),
            makeType({ TypeId: SLACK_TYPE_ID, Name: 'Slack', Code: 'slack', Category: 'Communication', EnabledForOrg: false, Available: false }),
        ];
        const accounts = [
            {
                ID: 'acct-m365-1',
                TypeID: M365_TYPE_ID,
                Type: 'Microsoft 365',
                Status: 'Connected',
                ExternalEmail: 'alex.morgan@northstar.example',
                Label: 'Work',
            } as MJUserConnectedAccountEntity,
        ];
        const bindings = [
            {
                ID: 'bind-1',
                UserConnectedAccountID: 'acct-m365-1',
                TargetEntityID: 'ent-agents',
                TargetEntity: 'MJ: AI Agents',
                TargetRecordID: 'agent-pepper',
                IsEnabled: true,
            } as MJUserConnectedAccountBindingEntity,
        ];

        const allGroups = GroupConnectedAccountCards(types, accounts, bindings, {
            SearchText: '',
            CategoryFilter: 'all',
            StatusFilter: 'all',
        });
        expect(allGroups.map((g) => g.Category)).toEqual(['Productivity', 'Communication', 'Developer Tools']);
        expect(allGroups[0].Cards[0].TotalBindingCount).toBe(1);

        const connectedOnly = GroupConnectedAccountCards(types, accounts, bindings, {
            SearchText: '',
            CategoryFilter: 'all',
            StatusFilter: 'connected',
        });
        expect(connectedOnly).toHaveLength(1);
        expect(connectedOnly[0].Cards[0].Type.Name).toBe('Microsoft 365');

        const searchByEmail = GroupConnectedAccountCards(types, accounts, bindings, {
            SearchText: 'northstar',
            CategoryFilter: 'all',
            StatusFilter: 'all',
        });
        expect(searchByEmail).toHaveLength(1);

        const matchedBinding = FindBindingForTarget(bindings, 'acct-m365-1', 'ent-agents', 'MJ: AI Agents', 'agent-pepper');
        expect(matchedBinding?.ID).toBe('bind-1');
    });

    it('projects My Accounts cards (Active + Disconnected/Needs Attention) and never leaks unconfigured org types', () => {
        const now = Date.parse('2026-12-06T12:00:00.000Z');
        const types = [
            makeType({ TypeId: M365_TYPE_ID, Name: 'Microsoft 365', Code: 'microsoft365', Category: 'Productivity' }),
            makeType({ TypeId: GOOGLE_TYPE_ID, Name: 'Google Workspace', Code: 'google', Category: 'Productivity', Available: true }),
            makeType({
                TypeId: SLACK_TYPE_ID,
                Name: 'Slack',
                Code: 'slack',
                Category: 'Communication',
                EnabledForOrg: false,
                Configured: false,
                Available: false,
            }),
        ];
        const accounts = [
            {
                ID: 'acct-m365',
                TypeID: M365_TYPE_ID,
                Type: 'Microsoft 365',
                Status: 'Connected',
                ExternalEmail: 'alex.morgan@northstar.example',
                Label: 'Work M365',
                ExpiresAt: new Date(now + 45 * 60 * 1000),
            } as MJUserConnectedAccountEntity,
            {
                ID: 'acct-google-expired',
                TypeID: GOOGLE_TYPE_ID,
                Type: 'Google Workspace',
                Status: 'Expired',
                ExternalEmail: 'claire.personal@example.com',
                Label: 'Personal Gmail',
                LastError: 'Refresh token revoked',
            } as MJUserConnectedAccountEntity,
            {
                ID: 'acct-slack-disabled',
                TypeID: SLACK_TYPE_ID,
                Type: 'Slack',
                Status: 'Connected',
                DisplayName: 'Northstar Slack',
            } as MJUserConnectedAccountEntity,
        ];
        const bindings = [
            {
                ID: 'bind-1',
                UserConnectedAccountID: 'acct-m365',
                TargetEntityID: 'ent-agents',
                TargetEntity: 'MJ: AI Agents',
                TargetRecordID: 'agent-juan',
                IsEnabled: true,
            } as MJUserConnectedAccountBindingEntity,
        ];

        const all = BuildMyConnectedAccountItems(accounts, types, bindings, { NowMs: now });
        expect(all.AllCount).toBe(3);
        expect(all.ActiveCount).toBe(1);
        expect(all.AttentionCount).toBe(2);
        expect(all.Items[0].Account.ID).toBe('acct-m365');
        expect(all.Items[0].ExpiryRelative).toBe('Expires in 45m');
        expect(all.Items[0].BindingCount).toBe(1);
        expect(all.Items[0].CanReconnect).toBe(true);
        expect(all.Items[0].CanDisconnect).toBe(true);

        const slackCard = all.Items.find((i) => i.Account.ID === 'acct-slack-disabled');
        expect(slackCard?.IsOrgDisabled).toBe(true);
        expect(slackCard?.NeedsAttention).toBe(true);
        expect(slackCard?.CanReconnect).toBe(false);
        expect(slackCard?.CanDisconnect).toBe(true);

        const attentionOnly = BuildMyConnectedAccountItems(accounts, types, bindings, {
            StatusFilter: 'attention',
            NowMs: now,
        });
        expect(attentionOnly.Items.map((i) => i.Account.ID)).toEqual(['acct-google-expired', 'acct-slack-disabled']);

        const activeOnly = BuildMyConnectedAccountItems(accounts, types, bindings, {
            StatusFilter: 'active',
            NowMs: now,
        });
        expect(activeOnly.Items.map((i) => i.Account.ID)).toEqual(['acct-m365']);
    });

    it('enables Reconnect on Disconnected/Expired/Revoked/Error cards when org-enabled and gates cleanly when disabled for org', () => {
        const types = [
            makeType({
                TypeId: M365_TYPE_ID,
                Name: 'Microsoft 365',
                Code: 'microsoft365',
                EnabledForOrg: true,
                Configured: true,
                Available: true,
                ServerAvailabilityKnown: true,
            }),
            makeType({
                TypeId: GOOGLE_TYPE_ID,
                Name: 'Google',
                Code: 'google',
                EnabledForOrg: true,
                Configured: false,
                Available: false,
                ServerAvailabilityKnown: false,
            }),
            makeType({
                TypeId: SLACK_TYPE_ID,
                Name: 'Slack',
                Code: 'slack',
                EnabledForOrg: false,
                Configured: true,
                Available: false,
                ServerAvailabilityKnown: true,
            }),
            makeType({
                TypeId: GITHUB_TYPE_ID,
                Name: 'GitHub',
                Code: 'github',
                AuthFlow: 'OAuth2',
                EnabledForOrg: true,
                Configured: false,
                Available: false,
                ServerAvailabilityKnown: true,
            }),
        ];
        const accounts = [
            {
                ID: 'acct-m365-disc',
                TypeID: M365_TYPE_ID,
                Type: 'Microsoft 365',
                Status: 'Disconnected',
                ExternalEmail: 'alex.morgan@northstar.example',
            } as MJUserConnectedAccountEntity,
            {
                ID: 'acct-google-fallback',
                TypeID: '',
                Type: 'Google',
                Status: 'Revoked',
                ExternalEmail: 'claire.personal@example.com',
            } as MJUserConnectedAccountEntity,
            {
                ID: 'acct-slack-disc-disabled',
                TypeID: SLACK_TYPE_ID,
                Type: 'Slack',
                Status: 'Disconnected',
                DisplayName: 'Northstar Slack',
            } as MJUserConnectedAccountEntity,
            {
                ID: 'acct-gh-unconfigured',
                TypeID: GITHUB_TYPE_ID,
                Type: 'GitHub',
                Status: 'Error',
                DisplayName: 'alex-gh',
            } as MJUserConnectedAccountEntity,
        ];

        const result = BuildMyConnectedAccountItems(accounts, types, []);
        const byId = new Map(result.Items.map((item) => [item.Account.ID, item]));

        expect(byId.get('acct-m365-disc')?.CanReconnect).toBe(true);
        expect(byId.get('acct-m365-disc')?.CanDisconnect).toBe(false);
        expect(byId.get('acct-m365-disc')?.NeedsAttention).toBe(true);

        // Falls back to acct.Type name match & allows reconnect when server probe was unavailable for an org-enabled type
        expect(byId.get('acct-google-fallback')?.Type?.Code).toBe('google');
        expect(byId.get('acct-google-fallback')?.CanReconnect).toBe(true);

        // Disabled for org is strictly gated off
        expect(byId.get('acct-slack-disc-disabled')?.IsOrgDisabled).toBe(true);
        expect(byId.get('acct-slack-disc-disabled')?.CanReconnect).toBe(false);

        // Explicitly reported as unconfigured by MJAPI stays gated off
        expect(byId.get('acct-gh-unconfigured')?.CanReconnect).toBe(false);
    });

    it('filters Step 1 Connect Wizard types strictly to EnabledForOrg && Available and marks single-account reconnects', () => {
        const types = [
            makeType({ TypeId: M365_TYPE_ID, Name: 'Microsoft 365', Code: 'microsoft365', AllowMultiplePerUser: false }),
            makeType({
                TypeId: GOOGLE_TYPE_ID,
                Name: 'Google Workspace',
                Code: 'google',
                Description: 'Gmail and Google Calendar',
                AllowMultiplePerUser: true,
            }),
            makeType({ TypeId: GITHUB_TYPE_ID, Name: 'GitHub', Code: 'github', AuthFlow: 'Personal Access Token', Configured: false, Available: false }),
            makeType({ TypeId: SLACK_TYPE_ID, Name: 'Slack', Code: 'slack', EnabledForOrg: false, Available: false }),
        ];
        const accounts = [
            {
                ID: 'acct-m365',
                TypeID: M365_TYPE_ID,
                Status: 'Connected',
            } as MJUserConnectedAccountEntity,
            {
                ID: 'acct-google-old',
                TypeID: GOOGLE_TYPE_ID,
                Status: 'Disconnected',
            } as MJUserConnectedAccountEntity,
        ];

        const result = FilterConnectWizardTypes(types, accounts, '');
        expect(result.HiddenTypesCount).toBe(2);
        expect(result.Options.map((o) => o.Type.Code)).toEqual(['google', 'microsoft365']);
        expect(result.Options[0].AlreadyConnectedSingleAccount).toBe(false);
        expect(result.Options[0].ExistingActiveAccount).toBeNull();
        expect(result.Options[1].AlreadyConnectedSingleAccount).toBe(true);
        expect(result.Options[1].ExistingActiveAccount?.ID).toBe('acct-m365');

        const filtered = FilterConnectWizardTypes(types, accounts, 'microsoft');
        expect(filtered.Options).toHaveLength(1);
        expect(filtered.Options[0].Type.Code).toBe('microsoft365');
    });

    it('groups Owner-only Organization Connectors with ReadinessStatus and extracts non-secret OAuth setup hints', () => {
        const m365Hint = ExtractConnectedAccountTypeSetupHint({
            Code: 'microsoft365',
            AuthFlow: 'OAuth2 PKCE',
            OAuthConfigJSON: JSON.stringify({
                envPrefix: 'M365',
                authorizeUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize',
                tokenUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token',
                credentialNames: ['Microsoft 365 OAuth'],
            }),
        });
        expect(m365Hint).toEqual({
            EnvPrefix: 'M365',
            ClientIdEnvVar: 'M365_CLIENT_ID',
            ClientSecretEnvVar: 'M365_CLIENT_SECRET',
            TenantIdEnvVar: 'M365_TENANT_ID',
            CallbackPath: '/oauth/connected-accounts/microsoft365/callback',
            CredentialNames: ['Microsoft 365 OAuth'],
        });

        expect(
            ExtractConnectedAccountTypeSetupHint({
                Code: 'github',
                AuthFlow: 'Personal Access Token',
                OAuthConfigJSON: null,
            })
        ).toBeNull();

        const groups = GroupAdminAccountTypeCards(
            [
                makeType({ TypeId: M365_TYPE_ID, Name: 'Microsoft 365', Code: 'microsoft365', EnabledForOrg: true, Configured: true, Available: true, SetupHint: m365Hint }),
                makeType({ TypeId: GOOGLE_TYPE_ID, Name: 'Google Workspace', Code: 'google', EnabledForOrg: true, Configured: false, Available: false }),
                makeType({ TypeId: SLACK_TYPE_ID, Name: 'Slack', Code: 'slack', Category: 'Communication', EnabledForOrg: false, Configured: false, Available: false }),
            ],
            [],
            { SearchText: '', CategoryFilter: 'all', StatusFilter: 'needs-setup' }
        );
        expect(groups).toHaveLength(1);
        expect(groups[0].Cards[0].ReadinessStatus).toBe('needs-setup');
        expect(groups[0].Cards[0].StatusLabel).toBe('Missing OAuth Credentials');
    });

    it('preserves EnabledForOrg=true while surfacing PolicyBlockedReason when server connect policy blocks an org-enabled connector', () => {
        const entity = {
            ID: M365_TYPE_ID,
            Name: 'Microsoft 365',
            Code: 'microsoft365',
            Category: 'Productivity',
            Description: 'M365 mail and calendar',
            IconClass: 'fa-brands fa-microsoft',
            LogoURL: null,
            AuthFlow: 'OAuth2 PKCE',
            AllowMultiplePerUser: false,
            IsEnabledForOrg: true,
            OAuthConfigJSON: JSON.stringify({ envPrefix: 'OAUTH_MICROSOFT365' }),
            FieldSchemaJSON: null,
            Status: 'Active',
        } as unknown as MJUserConnectedAccountTypeEntity;

        const serverMap = new UUIDMap<RawConnectedAccountProviderAvailability>();
        serverMap.Set(M365_TYPE_ID, {
            typeId: M365_TYPE_ID,
            enabledForOrg: true,
            policyAllowed: false,
            policyBlockedReason: "Personal delegated OAuth is disabled on Communication Provider 'Microsoft Graph'.",
            configured: true,
            available: false,
        });

        const merged = MergeConnectedAccountTypeCatalog([entity], serverMap);
        expect(merged).toHaveLength(1);
        expect(merged[0].EnabledForOrg).toBe(true);
        expect(merged[0].PolicyAllowed).toBe(false);
        expect(merged[0].Available).toBe(false);
        expect(merged[0].PolicyBlockedReason).toContain(
            "Personal delegated OAuth is disabled on Communication Provider 'Microsoft Graph'."
        );

        // Admin view keeps the org toggle enabled and shows 'Blocked by Org Policy'
        const adminGroups = GroupAdminAccountTypeCards(merged, [], {
            SearchText: '',
            CategoryFilter: 'all',
            StatusFilter: 'all',
        });
        expect(adminGroups[0].Cards[0].ReadinessStatus).toBe('needs-setup');
        expect(adminGroups[0].Cards[0].StatusLabel).toBe('Blocked by Org Policy');

        // User wizard remains strictly fail-closed
        const wizard = FilterConnectWizardTypes(merged, [], '');
        expect(wizard.Options).toHaveLength(0);
        expect(wizard.HiddenTypesCount).toBe(1);

        // Existing Connected account under a policy-blocked connector is surfaced as attention/blocked with no active work surfaces
        const existingAccount = {
            ID: 'acct-m365-policy-blocked',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Label: 'Work M365',
            ExternalEmail: 'alice@contoso.com',
            Status: 'Connected',
        } as unknown as MJUserConnectedAccountEntity;
        const myAccounts = BuildMyConnectedAccountItems([existingAccount], merged, []);
        expect(myAccounts.ActiveCount).toBe(0);
        expect(myAccounts.AttentionCount).toBe(1);
        expect(myAccounts.Items[0].IsActive).toBe(false);
        expect(myAccounts.Items[0].NeedsAttention).toBe(true);
        expect(myAccounts.Items[0].IsOrgDisabled).toBe(false);
        expect(myAccounts.Items[0].IsPolicyBlocked).toBe(true);
        expect(myAccounts.Items[0].StatusTone).toBe('warn');
        expect(myAccounts.Items[0].CanReconnect).toBe(false);
        expect(myAccounts.Items[0].WorkSurfaces).toEqual([]);
    });

    it('CompleteOAuthPendingConnection formats actionable origin/config error on network rejection and redacts bearer tokens', async () => {
        vi.stubGlobal('window', { location: { origin: 'http://localhost:4285' } });
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
        try {
            let caught = '';
            try {
                await CompleteOAuthPendingConnection({
                    BaseUrl: 'http://localhost:4001/secret-jwt-token',
                    Token: 'secret-jwt-token',
                    TypeCode: 'google',
                    Code: 'auth-code-1',
                    State: 'signed-state-1',
                });
            } catch (error) {
                caught = error instanceof Error ? error.message : String(error);
            }
            expect(caught).toContain('http://localhost:4285');
            expect(caught).toContain('MJ_EXPLORER_URL');
            expect(caught).toContain('cors.allowedOrigins');
            expect(caught).toContain('[redacted]');
            expect(caught).not.toContain('secret-jwt-token');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('enforces fail-closed Owner isolation in query-param parsing, client tools, and agent context', async () => {
        expect(ParseConnectedAccountsQueryState({ tab: 'admin', status: 'needs-setup' }, false)).toEqual({
            ActiveTab: 'accounts',
            SearchText: '',
            MyStatusFilter: 'all',
            AdminCategoryFilter: 'all',
            AdminStatusFilter: 'all',
        });
        expect(ParseConnectedAccountsQueryState({ tab: 'admin', status: 'needs-setup', category: 'Productivity' }, true)).toEqual({
            ActiveTab: 'admin',
            SearchText: '',
            MyStatusFilter: 'all',
            AdminCategoryFilter: 'Productivity',
            AdminStatusFilter: 'needs-setup',
        });
        expect(
            BuildConnectedAccountsQueryParams(
                {
                    ActiveTab: 'admin',
                    SearchText: '  mail ',
                    MyStatusFilter: 'all',
                    AdminCategoryFilter: 'Productivity',
                    AdminStatusFilter: 'ready',
                },
                false
            )
        ).toEqual({
            tab: null,
            search: 'mail',
            category: null,
            status: null,
        });

        let owner = false;
        const switchSpy = vi.fn();
        const catSpy = vi.fn();
        const tools = BuildConnectedAccountsClientTools({
            CanManageOrgConnectors: () => owner,
            GetActiveTab: () => 'accounts',
            GetStats: () => ({
                ConnectedAccountCount: 1,
                AttentionAccountCount: 0,
                EnabledBindingCount: 1,
                VisibleItemCount: 1,
                SearchText: '',
                AdminCategoryFilter: 'all',
                VisibleCategoryCount: 0,
            }),
            Refresh: async () => undefined,
            SwitchTab: switchSpy,
            Search: vi.fn(),
            FilterAdminCategory: catSpy,
        });

        const switchTool = tools.find((t) => t.Name === 'SwitchConnectedAccountsTab')!;
        const catTool = tools.find((t) => t.Name === 'FilterConnectedAccountsByCategory')!;
        expect(await switchTool.Handler({ tab: 'admin' })).toEqual(
            expect.objectContaining({ Success: false })
        );
        expect(switchSpy).not.toHaveBeenCalled();
        expect(await catTool.Handler({ category: 'Productivity' })).toEqual(
            expect.objectContaining({ Success: false })
        );
        expect(catSpy).not.toHaveBeenCalled();

        owner = true;
        expect(await switchTool.Handler({ tab: 'admin' })).toEqual(
            expect.objectContaining({ Success: true })
        );
        expect(switchSpy).toHaveBeenCalledWith('admin');

        const nonOwnerCtx = BuildConnectedAccountsAgentContext({
            ActiveTab: 'admin',
            CanManageOrgConnectors: false,
            SearchText: 'mail',
            CategoryFilter: 'Productivity',
            StatusFilter: 'connected',
            Types: [
                makeType({ TypeId: M365_TYPE_ID, EnabledForOrg: true, Available: true }),
                makeType({ TypeId: SLACK_TYPE_ID, EnabledForOrg: false, Configured: false, Available: false }),
            ],
            ActiveAccounts: [
                {
                    ID: 'acct-1',
                    TypeID: M365_TYPE_ID,
                    Type: 'Microsoft 365',
                    Label: 'Work',
                    Status: 'Connected',
                } as MJUserConnectedAccountEntity,
            ],
            AttentionAccountCount: 1,
            EnabledBindingCount: 2,
            VisibleTypeNames: ['Microsoft 365'],
            SelectedAccountForBindingsLabel: 'Microsoft 365 (Work)',
        });

        expect(nonOwnerCtx['Surface']).toBe('my-connected-accounts');
        expect(nonOwnerCtx['ActiveTab']).toBe('accounts');
        expect(nonOwnerCtx['TotalTypeCount']).toBe(1);
        expect(nonOwnerCtx['ConnectedAccountCount']).toBe(1);
        expect(nonOwnerCtx['AttentionAccountCount']).toBe(1);
        expect(nonOwnerCtx['EnabledBindingCount']).toBe(2);
        expect(nonOwnerCtx['ConnectedAccounts']).toEqual(['Microsoft 365 (Work)']);
        expect(nonOwnerCtx['BindingsDrawerOpen']).toBe(true);
    });

    it('sanitizes unsafe IconClass, LogoURL, authorizeUrl, and prototype-key secret schema fields (XSS defense)', () => {
        expect(SanitizeConnectedAccountIconClass('fa-brands fa-github')).toBe('fa-brands fa-github');
        expect(SanitizeConnectedAccountIconClass('fa-solid fa-plug" onclick="alert(1)')).toBe('fa-solid fa-plug');
        expect(SanitizeConnectedAccountIconClass('evil-class', 'fa-solid fa-robot')).toBe('fa-solid fa-robot');

        expect(SanitizeConnectedAccountLogoUrl('https://cdn.example.com/logo.png')).toBe(
            'https://cdn.example.com/logo.png'
        );
        expect(SanitizeConnectedAccountLogoUrl('javascript:alert(1)')).toBeNull();
        expect(SanitizeConnectedAccountLogoUrl('data:image/svg+xml,<svg></svg>')).toBeNull();
        expect(SanitizeConnectedAccountLogoUrl('http://cdn.example.com/logo.png')).toBeNull();
        expect(SanitizeConnectedAccountLogoUrl('https://user:pass@cdn.example.com/logo.png')).toBeNull();

        expect(ValidateOAuthAuthorizeUrl('https://login.microsoftonline.com/common/oauth2/v2.0/authorize')).toBe(
            'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
        );
        expect(ValidateOAuthAuthorizeUrl('javascript:alert(1)')).toBeNull();
        expect(ValidateOAuthAuthorizeUrl('http://localhost:4000/auth')).toBeNull();

        const values = BuildInitialSecretFieldValues(
            makeType({
                AuthFlow: 'Personal Access Token',
                FieldSchema: {
                    fields: [
                        { name: '__proto__', label: 'Proto', type: 'text', required: false },
                        { name: 'username', label: 'Username', type: 'text', required: true },
                    ],
                },
            })
        );
        expect(Object.hasOwn(values, '__proto__')).toBe(false);
        expect(values['username']).toBe('');
        expect(
            ValidateSecretFormInputs(
                { fields: [{ name: '__proto__', label: 'Proto', type: 'text', required: false }] },
                {}
            )
        ).toMatch(/Invalid credential schema/);
    });

    it('validates same-origin launchUrl (M-1) and completes H-1 OAuth pending_completion securely', async () => {
        expect(
            ValidateOAuthLaunchUrl(
                'https://api.example.com/oauth/connected-accounts/google/start-redirect?ticket=t1',
                'https://api.example.com',
                'google'
            )
        ).toBe('https://api.example.com/oauth/connected-accounts/google/start-redirect?ticket=t1');
        expect(
            ValidateOAuthLaunchUrl(
                'https://evil.example/oauth/connected-accounts/google/start-redirect?ticket=t1',
                'https://api.example.com',
                'google'
            )
        ).toBeNull();
        expect(
            ValidateOAuthLaunchUrl(
                'https://api.example.com/oauth/connected-accounts/slack/start-redirect?ticket=t1',
                'https://api.example.com',
                'google'
            )
        ).toBeNull();

        // Realistic ~3,000-character Microsoft 365 AEAD-sealed launchUrl passes ValidateOAuthLaunchUrl (under 8192 cap)
        // while oversized (>8192) or wrong-origin URLs are still rejected.
        const launchPrefix = 'https://api.example.com/oauth/connected-accounts/microsoft365/start-redirect?ticket=';
        const longTicketUrl = `${launchPrefix}${'a'.repeat(3000 - launchPrefix.length)}`;
        expect(longTicketUrl.length).toBe(3000);
        expect(
            ValidateOAuthLaunchUrl(longTicketUrl, 'https://api.example.com', 'microsoft365')
        ).toBe(longTicketUrl);
        expect(
            ValidateOAuthLaunchUrl(
                `https://api.example.com/oauth/connected-accounts/microsoft365/start-redirect?ticket=${'a'.repeat(8150)}`,
                'https://api.example.com',
                'microsoft365'
            )
        ).toBeNull();
        expect(
            ValidateOAuthLaunchUrl(
                `https://evil.example/oauth/connected-accounts/microsoft365/start-redirect?ticket=${'a'.repeat(2915)}`,
                'https://api.example.com',
                'microsoft365'
            )
        ).toBeNull();

        // Authorize URL limit aligns with server MAX_BUILT_AUTHORIZE_URL_LENGTH (4096)
        const realisticM365AuthorizeUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=${'b'.repeat(2400)}`;
        expect(ValidateOAuthAuthorizeUrl(realisticM365AuthorizeUrl)).toBe(realisticM365AuthorizeUrl);
        expect(
            ValidateOAuthAuthorizeUrl(`https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=${'c'.repeat(4100)}`)
        ).toBeNull();

        const listeners: Array<(e: MessageEvent) => void> = [];
        const popupStub = { closed: false };
        const openSpy = vi.fn().mockReturnValue(popupStub);
        vi.stubGlobal('window', {
            screen: { width: 1440, height: 900 },
            open: openSpy,
            addEventListener: vi.fn((_ev: string, fn: (e: MessageEvent) => void) => listeners.push(fn)),
            removeEventListener: vi.fn((_ev: string, fn: (e: MessageEvent) => void) => {
                const idx = listeners.indexOf(fn);
                if (idx >= 0) listeners.splice(idx, 1);
            }),
        });
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(
                JSON.stringify({ success: true, connectedAccountId: 'acct-new-1', externalEmail: 'alice@gmail.com' }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        );
        vi.stubGlobal('fetch', fetchMock);

        try {
            const onComplete = vi.fn();
            const cleanup = LaunchOAuthConsentPopup({
                AuthorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s1',
                LaunchUrl: 'https://api.example.com/oauth/connected-accounts/google/start-redirect?ticket=t1',
                AllowedAuthorizeHosts: ['accounts.google.com'],
                ExpectedOrigin: 'https://api.example.com',
                ExpectedTypeCode: 'google',
                OnComplete: onComplete,
                OnManualClose: vi.fn(),
            });
            expect(cleanup).not.toBeNull();
            expect(openSpy).toHaveBeenCalledWith(
                'https://api.example.com/oauth/connected-accounts/google/start-redirect?ticket=t1',
                expect.any(String),
                expect.any(String)
            );
            listeners[0]({
                origin: 'https://api.example.com',
                source: popupStub as unknown as Window,
                data: {
                    type: 'mj-connected-account-oauth-complete',
                    typeCode: 'google',
                    status: 'pending_completion',
                    code: 'auth-code-1',
                    state: 'signed-state-1',
                },
            } as MessageEvent);
            expect(onComplete).toHaveBeenCalledWith(
                expect.objectContaining({ status: 'pending_completion', code: 'auth-code-1', state: 'signed-state-1' })
            );

            const completed = await CompleteOAuthPendingConnection({
                BaseUrl: 'https://api.example.com',
                Token: 'jwt-123',
                TypeCode: 'google',
                Code: 'auth-code-1',
                State: 'signed-state-1',
            });
            expect(completed).toEqual({
                Success: true,
                ConnectedAccountId: 'acct-new-1',
                ExternalEmail: 'alice@gmail.com',
            });
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('calls connected-accounts REST API client endpoints cleanly and surfaces server errors', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ providers: [{ typeId: M365_TYPE_ID, enabledForOrg: true, configured: true, available: true }] }),
                    { status: 200 }
                )
            )
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ success: true, connectedAccountId: 'acct-pat-1' }), { status: 200 })
            )
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ success: true, enabledForOrg: false }), { status: 200 })
            )
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ errorMessage: 'Owner admin required' }), { status: 403 })
            );
        vi.stubGlobal('fetch', fetchMock);

        try {
            const conn = { BaseUrl: 'https://api.example.com', Token: 'jwt-owner' };
            const providers = await FetchConnectedAccountProviders(conn);
            expect(providers.Get(M365_TYPE_ID)?.available).toBe(true);

            const secretRes = await SubmitConnectedAccountSecret(conn, 'github', 'GitHub', {
                Fields: { access_token: 'ghp_123' },
                Label: 'Work PAT',
                AccountId: null,
            });
            expect(secretRes).toEqual({ ConnectedAccountId: 'acct-pat-1' });

            const enabledRes = await SetConnectedAccountOrgEnabled(conn, 'slack', 'Slack', false);
            expect(enabledRes).toBe(false);

            await expect(DisconnectConnectedAccount(conn, 'github', 'GitHub', 'acct-pat-1')).rejects.toThrow(
                'Owner admin required (HTTP 403)'
            );
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('computes initial and submitted OAuth scopes cleanly for new connect and reconnect and forwards scopes to POST /start', async () => {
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
                { scope: 'User.Read', label: 'Profile' },
                { scope: 'Mail.ReadWrite', label: 'Mail' },
                { scope: 'Calendars.ReadWrite', label: 'Calendar' },
                { scope: 'ChannelMessage.Read.All', label: 'Teams Channels' },
                { scope: 'Chat.Read', label: 'Teams Chats' },
                { scope: 'OnlineMeetingTranscript.Read.All', label: 'Meeting Transcripts' },
            ],
        });

        expect(ParseOAuthScopeTokens('channels:read, channels:history channels:read')).toEqual([
            'channels:read',
            'channels:history',
        ]);
        expect(ExtractRequiredBaseOAuthScopes(m365Type)).toEqual([
            'openid',
            'profile',
            'email',
            'offline_access',
        ]);

        // New connect selects DefaultScopes intersecting AvailableScopes
        expect(BuildInitialSelectedOAuthScopes(m365Type, null)).toEqual([
            'User.Read',
            'Mail.ReadWrite',
            'Calendars.ReadWrite',
        ]);

        // Reconnect selects union of ExistingAccount.GrantedScopes and required identity defaults (User.Read)
        const existingAccount = {
            GrantedScopes: 'openid profile Mail.ReadWrite OnlineMeetingTranscript.Read.All',
        } as MJUserConnectedAccountEntity;
        expect(ExtractCurrentlyGrantedScopeSet(existingAccount).has('onlinemeetingtranscript.read.all')).toBe(true);
        expect(BuildInitialSelectedOAuthScopes(m365Type, existingAccount)).toEqual([
            'Mail.ReadWrite',
            'OnlineMeetingTranscript.Read.All',
            'User.Read',
        ]);

        // Submitting selected scopes preserves non-toggleable base scopes (openid, profile, email, offline_access)
        const submitted = BuildSubmittedOAuthScopes(m365Type, [
            'User.Read',
            'Mail.ReadWrite',
            'ChannelMessage.Read.All',
            'Chat.Read',
        ]);
        expect(submitted).toEqual([
            'openid',
            'profile',
            'email',
            'offline_access',
            'User.Read',
            'Mail.ReadWrite',
            'ChannelMessage.Read.All',
            'Chat.Read',
        ]);

        // StartConnectedAccountOAuth includes `scopes` in POST /start body when provided
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(
                JSON.stringify({
                    authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?prompt=consent',
                    launchUrl: 'https://api.example.com/oauth/connected-accounts/microsoft365/start-redirect?ticket=t1',
                }),
                { status: 200 }
            )
        );
        vi.stubGlobal('fetch', fetchMock);
        try {
            await StartConnectedAccountOAuth(
                { BaseUrl: 'https://api.example.com', Token: 'jwt-1' },
                'microsoft365',
                'Microsoft 365',
                {
                    Origin: 'https://app.example.com',
                    AccountId: 'acct-m365-1',
                    Label: 'Work',
                    Scopes: submitted.join(' '),
                }
            );
            const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
            expect(JSON.parse(String(init.body))).toEqual({
                origin: 'https://app.example.com',
                accountId: 'acct-m365-1',
                label: 'Work',
                scopes: submitted.join(' '),
            });
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
