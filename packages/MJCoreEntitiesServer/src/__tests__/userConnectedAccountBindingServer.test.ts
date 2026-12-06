import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    type IMetadataProvider,
    RunView,
    type RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    EvaluateConnectedAccountAccess,
    type MJUserConnectedAccountBindingEntity,
    type MJUserConnectedAccountEntity,
    type MJUserConnectedAccountTypeEntity,
    ParseBindingAllowedScopesStrict,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
    ValidateConnectedAccountEnvPrefix,
    ValidateConnectedAccountOAuthUrl,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ValidateUserConnectedAccountBindingMutation } from '../custom/MJUserConnectedAccountBindingEntityServer.server';
import { PurgeBindingsForConnectedAccount } from '../custom/MJUserConnectedAccountEntityServer.server';
import { ValidateUserConnectedAccountTypeMutation } from '../custom/MJUserConnectedAccountTypeEntityServer.server';
import { SafeOAuthHttpsFetch } from '../custom/safeOAuthFetch';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const SYSTEM_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const TYPE_M365_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const ACCOUNT_ID = '55555555-5555-4555-8555-555555555555';
const AGENT_PEPPER_ID = '77777777-7777-4777-8777-777777777777';
const AGENT_OTHER_ID = '88888888-8888-4888-8888-888888888888';

function makeSystemUser(): UserInfo {
    return new UserInfo(undefined, {
        ID: SYSTEM_ID,
        Name: 'System',
        Email: 'system@mj.local',
        Type: 'Owner',
    });
}

function makeActiveType(
    overrides?: Partial<MJUserConnectedAccountTypeEntity>
): MJUserConnectedAccountTypeEntity {
    return {
        ID: TYPE_M365_ID,
        Name: 'Microsoft 365',
        Code: 'microsoft365',
        Status: 'Active',
        IsEnabledForOrg: true,
        ...overrides,
    } as MJUserConnectedAccountTypeEntity;
}

function makeAccount(overrides?: Partial<MJUserConnectedAccountEntity>): MJUserConnectedAccountEntity {
    return {
        ID: ACCOUNT_ID,
        UserID: ALICE_ID,
        TypeID: TYPE_M365_ID,
        Type: 'Microsoft 365',
        Status: 'Connected',
        ...overrides,
    } as MJUserConnectedAccountEntity;
}

describe('MJUserConnectedAccountTypeEntityServer & SSRF/envPrefix guards', () => {
    it('blocks non-Owner/non-System callers from mutating account types', () => {
        const refusal = ValidateUserConnectedAccountTypeMutation({
            canWrite: false,
            authFlow: 'OAuth2 PKCE',
            oauthConfigJson: JSON.stringify({
                authorizeUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize',
                tokenUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token',
            }),
            fieldSchemaJson: null,
        });
        expect(refusal).toMatch(/Only System or Owner/i);
    });

    it('rejects HTTP, loopback, link-local metadata, private IP, and {accessToken} URLs (SSRF guard)', () => {
        expect(ValidateConnectedAccountOAuthUrl('http://oauth.example.com/token', 'tokenUrl')).toMatch(/https/i);
        expect(ValidateConnectedAccountOAuthUrl('https://localhost/token', 'tokenUrl')).toMatch(/private|loopback/i);
        expect(ValidateConnectedAccountOAuthUrl('https://127.0.0.1/token', 'tokenUrl')).toMatch(/private|loopback/i);
        expect(ValidateConnectedAccountOAuthUrl('https://169.254.169.254/latest/meta-data/', 'userInfoUrl')).toMatch(
            /private|loopback/i
        );
        expect(ValidateConnectedAccountOAuthUrl('https://10.0.0.5/oauth/token', 'tokenUrl')).toMatch(
            /private|loopback/i
        );
        expect(ValidateConnectedAccountOAuthUrl('https://[::ffff:127.0.0.1]/token', 'tokenUrl')).toMatch(
            /private|loopback/i
        );
        expect(
            ValidateConnectedAccountOAuthUrl('https://api.hubapi.com/oauth/v1/access-tokens/{accessToken}', 'userInfoUrl')
        ).toMatch(/\{accessToken\}/i);
        expect(
            ValidateConnectedAccountOAuthUrl('https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token', 'tokenUrl')
        ).toBeNull();
    });

    it('rejects arbitrary envPrefix values that do not match ^OAUTH_[A-Z0-9_]+$', () => {
        expect(ValidateConnectedAccountEnvPrefix('AZURE_OPENAI')).toMatch(/OAUTH_/);
        expect(ValidateConnectedAccountEnvPrefix('AWS_SECRET')).toMatch(/OAUTH_/);
        expect(ValidateConnectedAccountEnvPrefix('oauth_lower')).toMatch(/OAUTH_/);
        expect(ValidateConnectedAccountEnvPrefix('OAUTH_GITHUB')).toBeNull();
        expect(ValidateConnectedAccountEnvPrefix(null)).toBeNull();
    });

    it('rejects malformed FieldSchemaJSON and accepts valid PAT schemas', () => {
        expect(
            ValidateUserConnectedAccountTypeMutation({
                canWrite: true,
                authFlow: 'Personal Access Token',
                oauthConfigJson: null,
                fieldSchemaJson: JSON.stringify({ fields: [{ name: '123-bad', type: 'password' }] }),
            })
        ).toMatch(/invalid field name/i);

        expect(
            ValidateUserConnectedAccountTypeMutation({
                canWrite: true,
                authFlow: 'Personal Access Token',
                oauthConfigJson: null,
                fieldSchemaJson: JSON.stringify({
                    fields: [{ name: 'access_token', label: 'Token', type: 'password', required: true }],
                }),
            })
        ).toBeNull();
    });

    it('blocks advanced SSRF vectors (non-443 ports, userinfo @, internal DNS suffixes, hex/octal IPs, ULA/NAT64/Teredo IPv6)', () => {
        expect(ValidateConnectedAccountOAuthUrl('https://oauth.example.com:8443/token', 'tokenUrl')).toMatch(/443|port/i);
        expect(ValidateConnectedAccountOAuthUrl('https://user:pass@oauth.example.com/token', 'tokenUrl')).toMatch(
            /credential|@/i
        );
        expect(ValidateConnectedAccountOAuthUrl('https://metadata.google.internal/token', 'tokenUrl')).toMatch(
            /internal|private/i
        );
        expect(ValidateConnectedAccountOAuthUrl('https://auth.corp/token', 'tokenUrl')).toMatch(/internal|private/i);
        expect(ValidateConnectedAccountOAuthUrl('https://0x7f000001/token', 'tokenUrl')).toMatch(
            /private|loopback|IP|literal/i
        );
        expect(ValidateConnectedAccountOAuthUrl('https://0177.0.0.1/token', 'tokenUrl')).toMatch(
            /private|loopback|IP|literal/i
        );
        expect(ValidateConnectedAccountOAuthUrl('https://[fc00::1]/token', 'tokenUrl')).toMatch(/private|loopback/i);
        expect(ValidateConnectedAccountOAuthUrl('https://[fd12:3456::1]/token', 'tokenUrl')).toMatch(
            /private|loopback/i
        );
        expect(ValidateConnectedAccountOAuthUrl('https://[fe80::1]/token', 'tokenUrl')).toMatch(/private|loopback/i);
        expect(ValidateConnectedAccountOAuthUrl('https://[64:ff9b::127.0.0.1]/token', 'tokenUrl')).toMatch(
            /private|loopback/i
        );
        expect(ValidateConnectedAccountOAuthUrl('https://[2001::1]/token', 'tokenUrl')).toMatch(/private|loopback/i);
    });

    it('blocks prototype pollution, reserved OAuth authorize params, XSS IconClass/LogoURL, and reserved FieldSchema keys', () => {
        expect(
            ValidateUserConnectedAccountTypeMutation({
                canWrite: true,
                authFlow: 'OAuth2 PKCE',
                oauthConfigJson: JSON.stringify({
                    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
                    tokenUrl: 'https://oauth2.googleapis.com/token',
                    extraAuthorizeParams: { redirect_uri: 'https://evil.example/cb' },
                }),
                fieldSchemaJson: null,
            })
        ).toMatch(/reserved/i);

        expect(
            ValidateUserConnectedAccountTypeMutation({
                canWrite: true,
                authFlow: 'OAuth2 PKCE',
                oauthConfigJson: '{"authorizeUrl":"https://accounts.google.com/o/oauth2/v2/auth","tokenUrl":"https://oauth2.googleapis.com/token","__proto__":{"polluted":true}}',
                fieldSchemaJson: null,
            })
        ).toMatch(/valid JSON object/i);

        expect(
            ValidateUserConnectedAccountTypeMutation({
                canWrite: true,
                authFlow: 'OAuth2 PKCE',
                iconClass: 'fa-solid fa-plug" onclick="alert(1)',
                oauthConfigJson: null,
                fieldSchemaJson: null,
            })
        ).toMatch(/IconClass/i);

        expect(
            ValidateUserConnectedAccountTypeMutation({
                canWrite: true,
                authFlow: 'OAuth2 PKCE',
                logoUrl: 'javascript:alert(1)',
                oauthConfigJson: null,
                fieldSchemaJson: null,
            })
        ).toMatch(/LogoURL/i);

        expect(
            ValidateUserConnectedAccountTypeMutation({
                canWrite: true,
                authFlow: 'Personal Access Token',
                oauthConfigJson: null,
                fieldSchemaJson: JSON.stringify({
                    fields: [{ name: 'refreshToken', label: 'Bad', type: 'password', required: true }],
                }),
            })
        ).toMatch(/invalid field name/i);

        expect(
            ValidateUserConnectedAccountTypeMutation({
                canWrite: true,
                authFlow: 'OAuth2 PKCE',
                orgAppCredentialId: 'not-a-uuid',
                oauthConfigJson: null,
                fieldSchemaJson: null,
            })
        ).toMatch(/OrgAppCredentialID/i);
    });

    it('SafeOAuthHttpsFetch blocks DNS-rebinding private IPs and 3xx redirects before leaking credentials', async () => {
        const fetchSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 })) as unknown as typeof fetch;

        await expect(
            SafeOAuthHttpsFetch(
                'https://rebind.attacker.example/oauth/token',
                { method: 'POST', body: 'client_secret=super-secret' },
                {
                    DnsLookupFn: async () => [{ address: '169.254.169.254', family: 4 }],
                    FetchFn: fetchSpy,
                }
            )
        ).rejects.toThrow(/private or loopback/i);
        expect(fetchSpy).not.toHaveBeenCalled();

        const redirectFetch = vi.fn(
            async () =>
                new Response(null, {
                    status: 302,
                    headers: { Location: 'https://169.254.169.254/latest/meta-data/' },
                })
        ) as unknown as typeof fetch;
        await expect(
            SafeOAuthHttpsFetch(
                'https://oauth.example.com/token',
                { method: 'POST' },
                {
                    DnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
                    FetchFn: redirectFetch,
                }
            )
        ).rejects.toThrow(/redirects are blocked/i);
    });
});

describe('EvaluateConnectedAccountAccess (fail-closed single source of truth)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('denies owner mismatch, disconnected account, and org-disabled/inactive account type immediately', async () => {
        const systemUser = makeSystemUser();
        const acct = makeAccount();

        const ownerDenied = await EvaluateConnectedAccountAccess({
            Account: acct,
            OwnerUserId: BOB_ID,
            SystemUser: systemUser,
            AccountTypeOverride: makeActiveType(),
        });
        expect(ownerDenied).toEqual({ Allowed: false, Reason: 'owner_mismatch' });

        const statusDenied = await EvaluateConnectedAccountAccess({
            Account: makeAccount({ Status: 'Disconnected' }),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AccountTypeOverride: makeActiveType(),
        });
        expect(statusDenied).toEqual({ Allowed: false, Reason: 'not_connected' });

        const typeDisabled = await EvaluateConnectedAccountAccess({
            Account: acct,
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AccountTypeOverride: makeActiveType({ IsEnabledForOrg: false }),
        });
        expect(typeDisabled).toEqual({ Allowed: false, Reason: 'type_disabled' });

        const typeDeprecated = await EvaluateConnectedAccountAccess({
            Account: acct,
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AccountTypeOverride: makeActiveType({ Status: 'Disabled' }),
        });
        expect(typeDeprecated).toEqual({ Allowed: false, Reason: 'type_disabled' });
    });

    it('C1: fails closed (binding_required) when zero bindings exist for an agent or application', async () => {
        const systemUser = makeSystemUser();
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                return { Success: true, Results: [makeActiveType()] } as RunViewResult<MJUserConnectedAccountTypeEntity>;
            }
            if (params.EntityName === USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME) {
                // Zero bindings (e.g. brand-new account or user deleted the last binding)
                return { Success: true, Results: [] } as RunViewResult<MJUserConnectedAccountBindingEntity>;
            }
            return { Success: true, Results: [] } as RunViewResult;
        });

        const decision = await EvaluateConnectedAccountAccess({
            Account: makeAccount(),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AgentId: AGENT_PEPPER_ID,
        });
        expect(decision).toEqual({ Allowed: false, Reason: 'binding_required' });
    });

    it('enforces bound target match, IsEnabled, and strict AllowedScopesJSON narrowing', async () => {
        const systemUser = makeSystemUser();
        const bindings: MJUserConnectedAccountBindingEntity[] = [
            {
                ID: 'bind-1',
                UserConnectedAccountID: ACCOUNT_ID,
                UserID: ALICE_ID,
                TargetEntityID: 'ent-agents',
                TargetEntity: 'MJ: AI Agents',
                TargetRecordID: AGENT_PEPPER_ID.toLowerCase(),
                IsEnabled: true,
                AllowedScopesJSON: JSON.stringify(['Mail.ReadWrite']),
            } as MJUserConnectedAccountBindingEntity,
        ];

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                return { Success: true, Results: [makeActiveType()] } as RunViewResult<MJUserConnectedAccountTypeEntity>;
            }
            if (params.EntityName === USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME) {
                return { Success: true, Results: bindings } as RunViewResult<MJUserConnectedAccountBindingEntity>;
            }
            return { Success: true, Results: [] } as RunViewResult;
        });

        const allowed = await EvaluateConnectedAccountAccess({
            Account: makeAccount(),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AgentId: AGENT_PEPPER_ID.toUpperCase(),
            RequiredScopes: ['Mail.ReadWrite'],
        });
        expect(allowed.Allowed).toBe(true);
        if (allowed.Allowed) {
            expect(allowed.AllowedScopes).toEqual(['Mail.ReadWrite']);
        }

        const scopeDenied = await EvaluateConnectedAccountAccess({
            Account: makeAccount(),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AgentId: AGENT_PEPPER_ID,
            RequiredScopes: ['Calendars.ReadWrite'],
        });
        expect(scopeDenied).toEqual({ Allowed: false, Reason: 'scope_denied' });

        // Unmapped / empty RequiredScopes MUST fail closed when AllowedScopesJSON is explicitly narrowed
        const unmappedScopeDenied = await EvaluateConnectedAccountAccess({
            Account: makeAccount(),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AgentId: AGENT_PEPPER_ID,
            RequiredScopes: [],
        });
        expect(unmappedScopeDenied).toEqual({ Allowed: false, Reason: 'scope_denied' });

        // Explicit empty allowlist '[]' MUST fail closed (never silently widen to all scopes)
        bindings[0].AllowedScopesJSON = '[]';
        const emptyAllowlistDenied = await EvaluateConnectedAccountAccess({
            Account: makeAccount(),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AgentId: AGENT_PEPPER_ID,
            RequiredScopes: ['Mail.ReadWrite'],
        });
        expect(emptyAllowlistDenied).toEqual({ Allowed: false, Reason: 'scope_denied' });

        const unboundDenied = await EvaluateConnectedAccountAccess({
            Account: makeAccount(),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AgentId: AGENT_OTHER_ID,
        });
        expect(unboundDenied).toEqual({ Allowed: false, Reason: 'not_bound_or_disabled' });
    });
});

describe('PurgeBindingsForConnectedAccount', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('deletes all child bindings under System authority on account disconnect or identity change', async () => {
        const sysUser = makeSystemUser();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);

        const del1 = vi.fn().mockResolvedValue(true);
        const del2 = vi.fn().mockResolvedValue(true);
        const mockProvider = {
            ProviderType: 'Database',
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    { ID: 'b-1', Delete: del1 },
                    { ID: 'b-2', Delete: del2 },
                ],
            }),
        } as unknown as IMetadataProvider;

        const purged = await PurgeBindingsForConnectedAccount(mockProvider, ACCOUNT_ID);
        expect(purged).toBe(2);
        expect(del1).toHaveBeenCalledTimes(1);
        expect(del2).toHaveBeenCalledTimes(1);
    });
});

describe('Binding precedence, strict scopes, target allowlist, and V202612061200 SS/PG migration lockdown', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('prevents an Application binding from bypassing an unbound or disabled AgentId when both are supplied', async () => {
        const appId = '99999999-9999-4999-8999-999999999999';
        const systemUser = makeSystemUser();
        let bindings: MJUserConnectedAccountBindingEntity[] = [
            {
                ID: 'bind-app-only',
                UserConnectedAccountID: ACCOUNT_ID,
                UserID: ALICE_ID,
                TargetEntityID: 'ent-apps',
                TargetEntity: 'MJ: Applications',
                TargetRecordID: appId,
                IsEnabled: true,
                AllowedScopesJSON: JSON.stringify(['Mail.ReadWrite']),
            } as MJUserConnectedAccountBindingEntity,
        ];

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                return { Success: true, Results: [makeActiveType()] } as RunViewResult<MJUserConnectedAccountTypeEntity>;
            }
            if (params.EntityName === USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME) {
                return { Success: true, Results: bindings } as RunViewResult<MJUserConnectedAccountBindingEntity>;
            }
            return { Success: true, Results: [] } as RunViewResult;
        });

        // Application is bound, but requested AgentId is NOT bound -> MUST deny fail-closed!
        const deniedUnboundAgent = await EvaluateConnectedAccountAccess({
            Account: makeAccount(),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AgentId: AGENT_PEPPER_ID,
            ApplicationId: appId,
            RequiredScopes: ['Mail.ReadWrite'],
        });
        expect(deniedUnboundAgent).toEqual({ Allowed: false, Reason: 'not_bound_or_disabled' });

        // Both bound: effective scopes MUST be the strict intersection (narrower wins)
        bindings = [
            ...bindings,
            {
                ID: 'bind-agent',
                UserConnectedAccountID: ACCOUNT_ID,
                UserID: ALICE_ID,
                TargetEntityID: 'ent-agents',
                TargetEntity: 'MJ: AI Agents',
                TargetRecordID: AGENT_PEPPER_ID,
                IsEnabled: true,
                AllowedScopesJSON: JSON.stringify(['Mail.ReadWrite', 'User.Read']),
            } as MJUserConnectedAccountBindingEntity,
        ];
        const allowedBoth = await EvaluateConnectedAccountAccess({
            Account: makeAccount(),
            OwnerUserId: ALICE_ID,
            SystemUser: systemUser,
            AgentId: AGENT_PEPPER_ID,
            ApplicationId: appId,
            RequiredScopes: ['Mail.ReadWrite'],
        });
        expect(allowedBoth.Allowed).toBe(true);
        if (allowedBoth.Allowed) {
            expect(allowedBoth.AllowedScopes).toEqual(['Mail.ReadWrite']);
        }
    });

    it('rejects wildcard *, scope whitespace, prototype keys, disallowed target entities, and inactive accounts in bindings', () => {
        expect(ParseBindingAllowedScopesStrict('["*"]').Valid).toBe(false);
        expect(ParseBindingAllowedScopesStrict('["Mail.Read Mail.Write"]').Valid).toBe(false);
        expect(ParseBindingAllowedScopesStrict('["__proto__"]').Valid).toBe(false);
        expect(ParseBindingAllowedScopesStrict('{"scopes":["Mail.Read"]}').Valid).toBe(false);

        expect(
            ValidateUserConnectedAccountBindingMutation({
                isSaved: false,
                isSystemUser: false,
                contextUserId: ALICE_ID,
                preSaveUserId: null,
                currentUserId: ALICE_ID,
                parentAccountUserId: ALICE_ID,
                parentAccountStatus: 'Connected',
                accountTypeStatus: 'Active',
                accountTypeEnabledForOrg: true,
                targetEntityName: 'MJ: Entities',
                targetRecordId: AGENT_PEPPER_ID,
                accountIdDirty: true,
                targetEntityIdDirty: true,
                targetRecordIdDirty: true,
                allowedScopesJson: null,
            })
        ).toMatch(/MJ: AI Agents or MJ: Applications/);

        expect(
            ValidateUserConnectedAccountBindingMutation({
                isSaved: false,
                isSystemUser: false,
                contextUserId: ALICE_ID,
                preSaveUserId: null,
                currentUserId: ALICE_ID,
                parentAccountUserId: ALICE_ID,
                parentAccountStatus: 'Connected',
                accountTypeStatus: 'Active',
                accountTypeEnabledForOrg: true,
                targetEntityName: 'MJ: AI Agents',
                targetRecordId: 'not-a-uuid',
                accountIdDirty: true,
                targetEntityIdDirty: true,
                targetRecordIdDirty: true,
                allowedScopesJson: null,
            })
        ).toMatch(/valid UUID/);

        expect(
            ValidateUserConnectedAccountBindingMutation({
                isSaved: false,
                isSystemUser: false,
                contextUserId: ALICE_ID,
                preSaveUserId: null,
                currentUserId: ALICE_ID,
                parentAccountUserId: ALICE_ID,
                parentAccountStatus: 'Revoked',
                accountTypeStatus: 'Active',
                accountTypeEnabledForOrg: true,
                targetEntityName: 'MJ: AI Agents',
                targetRecordId: AGENT_PEPPER_ID,
                accountIdDirty: true,
                targetEntityIdDirty: true,
                targetRecordIdDirty: true,
                allowedScopesJson: null,
            })
        ).toMatch(/Revoked/);
    });

    it('enforces SS & PG V202612061200 lockdown: zero Dev/Int/PUBLIC type writes, zero account/binding Dev/Int grants, clean PG provenance & dropped Provider removal', () => {
        const repoRoot = resolve(__dirname, '../../../..');
        const ssSql = readFileSync(
            resolve(repoRoot, 'migrations/v6/V202612061200__v6.3.x__User_Connected_Account_Types_And_Bindings.sql'),
            'utf8'
        );
        const pgSql = readFileSync(
            resolve(
                repoRoot,
                'migrations-pg/v6/V202612061200__v6.3.x__User_Connected_Account_Types_And_Bindings.pg.sql'
            ),
            'utf8'
        );
        const permJson = readFileSync(
            resolve(repoRoot, 'metadata/entity-permissions/.meeting-providers-connected-accounts-permissions.json'),
            'utf8'
        );

        // PG line-1 provenance + no dropped Provider references in spCreate/spUpdateUserConnectedAccount
        const pgFirstLine = pgSql.split(/\r?\n/, 1)[0];
        expect(pgFirstLine).toMatch(
            /^-- @mj-pg-provenance: split-bake v1 source=V202612061200__v6\.3\.x__User_Connected_Account_Types_And_Bindings\.sql source-sha256=[a-f0-9]{64}/
        );
        expect(pgSql).not.toContain('p_provider');

        // Zero Developer/Integration/UI/PUBLIC writes to UserConnectedAccountType in SS & PG + metadata
        expect(ssSql).toContain(
            'REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];'
        );
        expect(ssSql).toContain(
            'REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];'
        );
        expect(ssSql).toContain('SET ep.[CanRead] = 1, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0');
        expect(pgSql).toContain(
            'REVOKE ALL ON TABLE __mj."UserConnectedAccountType" FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC;'
        );
        expect(pgSql).toContain(
            "EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM \"cdp_UI\", \"cdp_Developer\", \"cdp_Integration\", PUBLIC', r.sig);"
        );
        expect(pgSql).toContain('SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE');

        // Zero Developer/Integration/PUBLIC reads or writes on accounts & bindings in SS & PG
        expect(ssSql).toContain(
            'REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] FROM [cdp_Developer], [cdp_Integration], [public];'
        );
        expect(ssSql).toContain(
            'REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Developer], [cdp_Integration], [public];'
        );
        expect(pgSql).toContain(
            'REVOKE ALL ON TABLE __mj."UserConnectedAccountBinding" FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC;'
        );
        expect(pgSql).toContain(
            'REVOKE ALL ON TABLE __mj."UserConnectedAccount" FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC;'
        );
        expect(pgSql).toContain(
            'REVOKE ALL ON __mj."vwUserConnectedAccountBindings" FROM "cdp_Developer", "cdp_Integration", PUBLIC;'
        );
        expect(pgSql).toContain(
            'REVOKE ALL ON __mj."vwUserConnectedAccounts" FROM "cdp_Developer", "cdp_Integration", PUBLIC;'
        );

        const perms = JSON.parse(permJson) as Array<{
            fields: {
                EntityID: string;
                RoleID: string;
                CanCreate: boolean;
                CanUpdate: boolean;
                CanDelete: boolean;
            };
        }>;
        const devTypePerm = perms.find(
            (p) =>
                p.fields.EntityID.includes('MJ: User Connected Account Types') &&
                p.fields.RoleID.includes('Developer')
        );
        expect(devTypePerm?.fields.CanCreate).toBe(false);
        expect(devTypePerm?.fields.CanUpdate).toBe(false);
        expect(devTypePerm?.fields.CanDelete).toBe(false);
    });
});
