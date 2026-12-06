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
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
    ValidateConnectedAccountEnvPrefix,
    ValidateConnectedAccountOAuthUrl,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { PurgeBindingsForConnectedAccount } from '../custom/MJUserConnectedAccountEntityServer.server';
import { ValidateUserConnectedAccountTypeMutation } from '../custom/MJUserConnectedAccountTypeEntityServer.server';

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
