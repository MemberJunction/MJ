import { describe, it, expect, vi } from 'vitest';
import type {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import {
    BuildConnectedAccountsAgentContext,
    BuildInitialSecretFieldValues,
    CompleteOAuthPendingConnection,
    FindBindingForTarget,
    FormatAccountIdentityBadge,
    FormatTokenExpiryRelative,
    GroupConnectedAccountCards,
    IsOAuthAuthFlow,
    IsSecretAuthFlow,
    LaunchOAuthConsentPopup,
    ParseBindingAllowedScopes,
    SanitizeConnectedAccountIconClass,
    SanitizeConnectedAccountLogoUrl,
    SerializeBindingAllowedScopes,
    ValidateOAuthAuthorizeUrl,
    ValidateOAuthLaunchUrl,
    ValidateSecretFormInputs,
    type ConnectedAccountTypeCatalogItem,
} from '../ConnectedAccounts/connected-accounts-helpers';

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
        AvailableScopes: [],
        Status: 'Active',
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
                    ExternalEmail: 'amith@bluecypress.io',
                    DisplayName: 'Amith',
                    ExternalAccountID: 'aad-1',
                    Status: 'Connected',
                    ExpiresAt: new Date(now + 54 * 60 * 1000),
                },
                now
            )
        ).toBe('Connected as amith@bluecypress.io · Expires in 54m');

        expect(
            FormatAccountIdentityBadge(
                {
                    ExternalEmail: null,
                    DisplayName: 'amith-gh',
                    ExternalAccountID: 'amith-gh',
                    Status: 'Connected',
                    ExpiresAt: null,
                },
                now
            )
        ).toBe('Connected as amith-gh');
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
        expect(ValidateSecretFormInputs(schema, { username: 'amith' })).toContain('Personal Access Token');
        expect(ValidateSecretFormInputs(schema, { username: 'amith', access_token: 'ghp_123' })).toBeNull();
    });

    it('groups cards by category order, applies search/category/status filters, and counts enabled bindings', () => {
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
                ExternalEmail: 'amith@bluecypress.io',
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
            SearchText: 'bluecypress',
            CategoryFilter: 'all',
            StatusFilter: 'all',
        });
        expect(searchByEmail).toHaveLength(1);

        const matchedBinding = FindBindingForTarget(bindings, 'acct-m365-1', 'ent-agents', 'MJ: AI Agents', 'agent-pepper');
        expect(matchedBinding?.ID).toBe('bind-1');
    });

    it('builds safe read-only agent context without secrets', () => {
        const ctx = BuildConnectedAccountsAgentContext({
            SearchText: 'mail',
            CategoryFilter: 'Productivity',
            StatusFilter: 'connected',
            Types: [makeType({})],
            ActiveAccounts: [
                {
                    ID: 'acct-1',
                    TypeID: M365_TYPE_ID,
                    Type: 'Microsoft 365',
                    Label: 'Work',
                    Status: 'Connected',
                } as MJUserConnectedAccountEntity,
            ],
            EnabledBindingCount: 2,
            VisibleTypeNames: ['Microsoft 365'],
            SelectedAccountForBindingsLabel: 'Microsoft 365 (Work)',
        });

        expect(ctx['Surface']).toBe('my-connected-accounts');
        expect(ctx['ConnectedAccountCount']).toBe(1);
        expect(ctx['EnabledBindingCount']).toBe(2);
        expect(ctx['ConnectedAccounts']).toEqual(['Microsoft 365 (Work)']);
        expect(ctx['BindingsDrawerOpen']).toBe(true);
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
                JSON.stringify({ success: true, externalEmail: 'alice@gmail.com' }),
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
            expect(completed).toEqual({ Success: true, ExternalEmail: 'alice@gmail.com' });
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
