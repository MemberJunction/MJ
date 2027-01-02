/**
 * F-05 security regression tests for GitHub credential resolution (`ResolveGitHubAuth` and `GitHubBaseAction`):
 * - Unprivileged UI users cannot pass arbitrary `CredentialID` or `CredentialName` overrides to
 *   hijack org GitHub App/PAT credentials or other users' credentials (and failures MUST fail closed
 *   rather than falling through to org default credentials or process env tokens).
 * - Wrong credential types (e.g., `MCP OAuth Token`, `API Key`) are rejected even for privileged callers.
 * - `UserOAuth3LO:*` credentials cannot be addressed by explicit `CredentialName`.
 * - Anonymous and impersonated callers are rejected on explicit credential, 3LO, and CompanyID paths.
 * - Authorized Owner/System callers and callers with `MJ: Credentials` Read permission succeed for
 *   valid GitHub-typed credentials.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ImpersonationEntityPolicy,
    type IMetadataProvider,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { CredentialEngine, CredentialExpiredError } from '@memberjunction/credentials';
import {
    GITHUB_ALLOWED_CREDENTIAL_TYPES,
    GitHubRepoNotAllowedError,
    ResolveGitHubAuth,
} from '../custom/github/github-credential-resolver.js';
import { GitHubAuthError } from '../custom/github/github-client.js';
import { GitHubGetRepositoryContextAction } from '../custom/github/github-actions.js';

const GITHUB_PAT_TYPE_ID = '11111111-0000-4000-8000-000000000001';
const MCP_TOKEN_TYPE_ID = '11111111-0000-4000-8000-000000000002';

const ORG_GH_CRED_ID = '22222222-0000-4000-8000-000000000001';
const MCP_CRED_ID = '22222222-0000-4000-8000-000000000002';
const INACTIVE_GH_CRED_ID = '22222222-0000-4000-8000-000000000003';
const COMPANY_ID = '33333333-0000-4000-8000-000000000001';

const UI_USER_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const OWNER_USER_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';

const uiUser = {
    ID: UI_USER_ID,
    Name: 'Unprivileged UI User',
    Email: 'ui@contoso.com',
    Type: 'User',
    IsOwner: false,
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const ownerUser = {
    ID: OWNER_USER_ID,
    Name: 'Org Owner',
    Email: 'owner@contoso.com',
    Type: 'Owner',
    IsOwner: true,
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const systemUser = {
    ID: SYSTEM_USER_ID,
    Name: 'System',
    Email: 'not.set@nowhere.com',
    Type: 'Owner',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

function buildProvider(options: {
    canReadCredentials?: boolean;
    canReadCompanyIntegrations?: boolean;
    canReadCompanies?: boolean;
}): IMetadataProvider {
    return {
        EntityByName: (name: string) => {
            const lower = name.trim().toLowerCase();
            if (lower === 'mj: credentials') {
                return {
                    ID: 'e-cred',
                    Name: 'MJ: Credentials',
                    CheckPermissions: () => options.canReadCredentials === true,
                };
            }
            if (lower === 'mj: company integrations') {
                return {
                    ID: 'e-ci',
                    Name: 'MJ: Company Integrations',
                    CheckPermissions: () => options.canReadCompanyIntegrations === true,
                };
            }
            if (lower === 'mj: companies') {
                return {
                    ID: 'e-co',
                    Name: 'MJ: Companies',
                    CheckPermissions: () => options.canReadCompanies === true,
                };
            }
            return undefined;
        },
    } as unknown as IMetadataProvider;
}

describe('F-05: GitHub credential resolution authorization & type enforcement', () => {
    const getCredentialSpy = vi.fn();

    beforeEach(() => {
        getCredentialSpy.mockReset();
        const engine = CredentialEngine.Instance as unknown as Record<string, unknown>;
        vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue(undefined);
        Object.defineProperty(engine, 'CredentialTypes', {
            configurable: true,
            get: () => [
                { ID: GITHUB_PAT_TYPE_ID, Name: 'GitHub Personal Access Token' },
                { ID: MCP_TOKEN_TYPE_ID, Name: 'MCP OAuth Token' },
            ],
        });
        Object.defineProperty(engine, 'Credentials', {
            configurable: true,
            get: () => [
                {
                    ID: ORG_GH_CRED_ID,
                    Name: 'Org GitHub PAT',
                    CredentialTypeID: GITHUB_PAT_TYPE_ID,
                    IsActive: true,
                    IsDefault: true,
                },
                {
                    ID: MCP_CRED_ID,
                    Name: 'Victim MCP OAuth Token',
                    CredentialTypeID: MCP_TOKEN_TYPE_ID,
                    IsActive: true,
                    IsDefault: false,
                },
                {
                    ID: INACTIVE_GH_CRED_ID,
                    Name: 'Revoked GitHub PAT',
                    CredentialTypeID: GITHUB_PAT_TYPE_ID,
                    IsActive: false,
                    IsDefault: false,
                },
            ],
        });
        getCredentialSpy.mockImplementation(async (name: string) => {
            if (name === 'Org GitHub PAT') {
                return {
                    credential: { ID: ORG_GH_CRED_ID, Name: 'Org GitHub PAT' },
                    values: { token: 'ghp_org_privileged_token', allowMerge: 'true' },
                };
            }
            return {
                credential: { ID: MCP_CRED_ID, Name: 'Victim MCP OAuth Token' },
                values: { accessToken: 'mcp_secret_token' },
            };
        });
        vi.spyOn(CredentialEngine.Instance, 'GetCredential').mockImplementation(getCredentialSpy);
    });

    afterEach(() => {
        ImpersonationEntityPolicy.Instance.Clear();
        vi.restoreAllMocks();
    });

    it('rejects an unprivileged UI user passing CredentialID and does NOT fall through to default/env tokens', async () => {
        const provider = buildProvider({ canReadCredentials: false });
        await expect(
            ResolveGitHubAuth({
                CredentialID: ORG_GH_CRED_ID,
                ContextUser: uiUser,
                Provider: provider,
                Env: { GITHUB_TOKEN: 'ghp_env_should_not_be_used' },
            })
        ).rejects.toBeInstanceOf(GitHubAuthError);

        expect(getCredentialSpy).not.toHaveBeenCalled();
    });

    it('rejects an unprivileged UI user passing CredentialName via GitHub action and returns AUTH_ERROR', async () => {
        const provider = buildProvider({ canReadCredentials: false });
        const action = new GitHubGetRepositoryContextAction();
        const params: RunActionParams = {
            Params: [
                { Name: 'Repository', Type: 'Input', Value: 'MemberJunction/MJ' },
                { Name: 'CredentialName', Type: 'Input', Value: 'Org GitHub PAT' },
            ],
            ContextUser: uiUser,
            Provider: provider,
        } as unknown as RunActionParams;

        const result = await (
            action as unknown as {
                InternalRunAction(p: RunActionParams): Promise<{ Success: boolean; ResultCode?: string; Message?: string }>;
            }
        ).InternalRunAction(params);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('AUTH_ERROR');
        expect(result.Message).toMatch(/not authorized/i);
        expect(getCredentialSpy).not.toHaveBeenCalled();
    });

    it('rejects non-GitHub credential types (e.g. MCP OAuth Token) even for an Owner caller', async () => {
        const provider = buildProvider({ canReadCredentials: true });
        await expect(
            ResolveGitHubAuth({
                CredentialID: MCP_CRED_ID,
                ContextUser: ownerUser,
                Provider: provider,
            })
        ).rejects.toThrow(/not permitted for GitHub/i);

        expect(getCredentialSpy).not.toHaveBeenCalled();
    });

    it('rejects explicit CredentialName targeting a UserOAuth3LO:* credential', async () => {
        const provider = buildProvider({ canReadCredentials: true });
        await expect(
            ResolveGitHubAuth({
                CredentialName: `UserOAuth3LO:GitHub:${UI_USER_ID}`,
                ContextUser: ownerUser,
                Provider: provider,
            })
        ).rejects.toBeInstanceOf(GitHubAuthError);

        expect(getCredentialSpy).not.toHaveBeenCalled();
    });

    it('rejects inactive GitHub credentials on explicit CredentialID lookup', async () => {
        const provider = buildProvider({ canReadCredentials: true });
        await expect(
            ResolveGitHubAuth({
                CredentialID: INACTIVE_GH_CRED_ID,
                ContextUser: ownerUser,
                Provider: provider,
            })
        ).rejects.toThrow(/inactive/i);

        expect(getCredentialSpy).not.toHaveBeenCalled();
    });

    it('rejects impersonated and anonymous callers on explicit CredentialID, 3LO, and CompanyID paths', async () => {
        const provider = buildProvider({ canReadCredentials: true, canReadCompanyIntegrations: true });
        const impersonatedOwner = {
            ...ownerUser,
            ImpersonationContext: {
                ActorUserID: UI_USER_ID,
                TargetUserID: OWNER_USER_ID,
                APIKeyID: 'key-1',
                Mode: 'ActAs',
            },
        } as unknown as UserInfo;

        await expect(
            ResolveGitHubAuth({ CredentialID: ORG_GH_CRED_ID, ContextUser: impersonatedOwner, Provider: provider })
        ).rejects.toBeInstanceOf(GitHubAuthError);

        await expect(
            ResolveGitHubAuth({ UseUserDelegatedAuth: true, ContextUser: impersonatedOwner, Provider: provider })
        ).rejects.toBeInstanceOf(GitHubAuthError);

        await expect(
            ResolveGitHubAuth({ CompanyID: COMPANY_ID, ContextUser: impersonatedOwner, Provider: provider })
        ).rejects.toBeInstanceOf(GitHubAuthError);
    });

    it('rejects CompanyID resolution when caller lacks MJ: Company Integrations Read permission', async () => {
        const provider = buildProvider({ canReadCredentials: true, canReadCompanyIntegrations: false });
        await expect(
            ResolveGitHubAuth({
                CompanyID: COMPANY_ID,
                ContextUser: uiUser,
                Provider: provider,
                Env: { GITHUB_TOKEN: 'ghp_env_should_not_be_used' },
            })
        ).rejects.toThrow(/MJ: Company Integrations/i);
    });

    it('allows Owner, System, and callers with MJ: Credentials Read permission to resolve valid GitHub credentials', async () => {
        const providerWithRead = buildProvider({ canReadCredentials: true });
        for (const caller of [ownerUser, systemUser, uiUser]) {
            const auth = await ResolveGitHubAuth({
                CredentialID: ORG_GH_CRED_ID,
                ContextUser: caller,
                Provider: providerWithRead,
            });
            expect(auth?.Token).toBe('ghp_org_privileged_token');
            expect(auth?.Source).toBe('credential');
        }
        expect(getCredentialSpy).toHaveBeenCalledWith('Org GitHub PAT', expect.objectContaining({
            credentialId: ORG_GH_CRED_ID,
            expectedCredentialTypes: GITHUB_ALLOWED_CREDENTIAL_TYPES,
            requireCallerAuthorization: true,
        }));
    });

    it('P1-4 & P1-2: rejects undefined, anonymous, direct-impersonated, and ALS-impersonated callers even when CredentialID is omitted (never falls back to default or GITHUB_TOKEN)', async () => {
        const provider = buildProvider({ canReadCredentials: true, canReadCompanyIntegrations: true });
        const envWithToken = { GITHUB_TOKEN: 'ghp_env_must_not_leak' };
        const anonymousUser = {
            ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
            Name: 'Anonymous',
            Email: 'anonymous@magic-link.local',
            IsMagicLinkAnonymous: true,
        } as unknown as UserInfo;
        const impersonatedOwner = {
            ...ownerUser,
            ImpersonationContext: {
                ActorUserID: UI_USER_ID,
                TargetUserID: OWNER_USER_ID,
                APIKeyID: 'key-1',
                Mode: 'ActAs',
            },
        } as unknown as UserInfo;

        await expect(ResolveGitHubAuth({ Provider: provider, Env: envWithToken })).rejects.toBeInstanceOf(GitHubAuthError);
        await expect(
            ResolveGitHubAuth({ ContextUser: anonymousUser, Provider: provider, Env: envWithToken })
        ).rejects.toBeInstanceOf(GitHubAuthError);
        await expect(
            ResolveGitHubAuth({ ContextUser: impersonatedOwner, Provider: provider, Env: envWithToken })
        ).rejects.toBeInstanceOf(GitHubAuthError);

        ImpersonationEntityPolicy.Instance.Register({
            IsImpersonated: (u) => u.ID === OWNER_USER_ID,
            IsForbiddenEntity: () => true,
        });
        await expect(
            ResolveGitHubAuth({ ContextUser: ownerUser, Provider: provider, Env: envWithToken })
        ).rejects.toBeInstanceOf(GitHubAuthError);
        expect(getCredentialSpy).not.toHaveBeenCalled();
    });

    it('P1-4: fails closed when UseUserDelegatedAuth is true and caller has no 3LO token (never falls back to org default or GITHUB_TOKEN)', async () => {
        const provider = buildProvider({ canReadCredentials: true });
        vi.spyOn(CredentialEngine.Instance, 'GetUserDelegatedCredential').mockResolvedValue(null);

        await expect(
            ResolveGitHubAuth({
                UseUserDelegatedAuth: true,
                ContextUser: uiUser,
                Provider: provider,
                Env: { GITHUB_TOKEN: 'ghp_env_should_not_be_used' },
            })
        ).rejects.toThrow(/No active user-delegated GitHub OAuth/i);

        expect(getCredentialSpy).not.toHaveBeenCalled();
    });

    it('P1-4: fails closed when explicit CompanyID misses (0 rows, non-UUID, or missing CredentialID) instead of falling back to default or GITHUB_TOKEN', async () => {
        const provider = buildProvider({ canReadCredentials: true, canReadCompanyIntegrations: true });
        const envWithToken = { GITHUB_TOKEN: 'ghp_env_should_not_be_used' };

        // Non-UUID CompanyID
        await expect(
            ResolveGitHubAuth({
                CompanyID: 'not-a-uuid',
                ContextUser: ownerUser,
                Provider: provider,
                Env: envWithToken,
            })
        ).rejects.toThrow(/not a valid UUID/i);

        // 0 rows returned (e.g. RLS filtered or unconfigured company)
        const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [] });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);

        await expect(
            ResolveGitHubAuth({
                CompanyID: COMPANY_ID,
                ContextUser: ownerUser,
                Provider: provider,
                Env: envWithToken,
            })
        ).rejects.toThrow(/No active 'GitHub' integration found/i);

        // Row with null CredentialID
        runViewSpy.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: 'ci-no-cred', CompanyID: COMPANY_ID, CredentialID: null }],
        });
        await expect(
            ResolveGitHubAuth({
                CompanyID: COMPANY_ID,
                ContextUser: ownerUser,
                Provider: provider,
                Env: envWithToken,
            })
        ).rejects.toThrow(/no linked CredentialID/i);

        expect(getCredentialSpy).not.toHaveBeenCalled();
    });

    it('P1-4: resolveDefaultGitHubCredential rethrows GitHubRepoNotAllowedError and CredentialExpiredError instead of falling through to GITHUB_TOKEN', async () => {
        const provider = buildProvider({ canReadCredentials: true });
        const envWithToken = { GITHUB_TOKEN: 'ghp_env_must_not_bypass_allowlist' };

        getCredentialSpy.mockResolvedValueOnce({
            credential: { ID: ORG_GH_CRED_ID, Name: 'Org GitHub PAT' },
            values: {
                token: 'ghp_org_restricted_token',
                allowedRepositories: 'MemberJunction/MJ',
            },
        });

        await expect(
            ResolveGitHubAuth({
                ContextUser: uiUser,
                Provider: provider,
                TargetRepository: { owner: 'EvilOrg', repo: 'SecretRepo' },
                Env: envWithToken,
            })
        ).rejects.toBeInstanceOf(GitHubRepoNotAllowedError);

        getCredentialSpy.mockRejectedValueOnce(
            new CredentialExpiredError('Org GitHub PAT', new Date('2025-01-01T00:00:00Z'), ORG_GH_CRED_ID, 30)
        );
        await expect(
            ResolveGitHubAuth({
                ContextUser: uiUser,
                Provider: provider,
                Env: envWithToken,
            })
        ).rejects.toBeInstanceOf(CredentialExpiredError);
    });

    it('P0-A (F-33 & F-05): denies plain UI user with MJ: Companies Read = true when lacking MJ: Company Integrations or MJ: Credentials Read, while authorized callers succeed with requireCallerAuthorization: true', async () => {
        const runViewSpy = vi.fn().mockResolvedValue({
            Success: true,
            Results: [{ ID: 'ci-gh-1', CompanyID: COMPANY_ID, CredentialID: ORG_GH_CRED_ID }],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);

        // Plain UI user with MJ: Companies Read = true but MJ: Company Integrations Read = false MUST fail closed
        const companiesOnlyProvider = buildProvider({
            canReadCredentials: false,
            canReadCompanyIntegrations: false,
            canReadCompanies: true,
        });
        await expect(
            ResolveGitHubAuth({
                CompanyID: COMPANY_ID,
                ContextUser: uiUser,
                Provider: companiesOnlyProvider,
                Env: { GITHUB_TOKEN: 'ghp_env_should_not_be_used' },
            })
        ).rejects.toBeInstanceOf(GitHubAuthError);
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(getCredentialSpy).not.toHaveBeenCalled();

        // Even with MJ: Company Integrations Read = true, lacking MJ: Credentials Read MUST fail closed
        const ciOnlyProvider = buildProvider({
            canReadCredentials: false,
            canReadCompanyIntegrations: true,
            canReadCompanies: true,
        });
        await expect(
            ResolveGitHubAuth({
                CompanyID: COMPANY_ID,
                ContextUser: uiUser,
                Provider: ciOnlyProvider,
                Env: { GITHUB_TOKEN: 'ghp_env_should_not_be_used' },
            })
        ).rejects.toBeInstanceOf(GitHubAuthError);
        expect(getCredentialSpy).not.toHaveBeenCalled();

        // Authorized caller with both MJ: Company Integrations + MJ: Credentials Read succeeds under own contextUser with requireCallerAuthorization: true
        const authorizedProvider = buildProvider({
            canReadCredentials: true,
            canReadCompanyIntegrations: true,
            canReadCompanies: true,
        });
        const resolved = await ResolveGitHubAuth({
            CompanyID: COMPANY_ID,
            ContextUser: uiUser,
            Provider: authorizedProvider,
        });
        expect(resolved?.Token).toBe('ghp_org_privileged_token');
        expect(resolved?.Source).toBe('company-integration');
        expect(runViewSpy).toHaveBeenLastCalledWith(expect.any(Object), uiUser);
        expect(getCredentialSpy).toHaveBeenCalledWith(
            'Org GitHub PAT',
            expect.objectContaining({
                credentialId: ORG_GH_CRED_ID,
                contextUser: uiUser,
                expectedCredentialTypes: GITHUB_ALLOWED_CREDENTIAL_TYPES,
                requireCallerAuthorization: true,
            })
        );
    });

    it('P1-10: denies unprivileged UI user who omits CredentialID from obtaining org-default credential OR GITHUB_TOKEN env fallback', async () => {
        const deniedProvider = buildProvider({ canReadCredentials: false });
        const envWithToken = { GITHUB_TOKEN: 'ghp_server_env_token_must_not_leak' };

        // Even with default org credential present AND GITHUB_TOKEN in env, UI user denied MJ: Credentials Read fails closed
        await expect(
            ResolveGitHubAuth({
                ContextUser: uiUser,
                Provider: deniedProvider,
                Env: envWithToken,
            })
        ).rejects.toBeInstanceOf(GitHubAuthError);
        expect(getCredentialSpy).not.toHaveBeenCalled();

        // Even when CredentialEngine has NO default credentials (falling through Step 4), Step 5 env fallback MUST still fail closed
        const engine = CredentialEngine.Instance as unknown as Record<string, unknown>;
        Object.defineProperty(engine, 'Credentials', { configurable: true, get: () => [] });
        await expect(
            ResolveGitHubAuth({
                ContextUser: uiUser,
                Provider: deniedProvider,
                Env: envWithToken,
            })
        ).rejects.toBeInstanceOf(GitHubAuthError);
    });

    it('P1-10: passes requireCallerAuthorization: true on Step 4 default credential lookup and permits Step 5 GITHUB_TOKEN only for authorized callers (or minimal empty provider)', async () => {
        const authorizedProvider = buildProvider({ canReadCredentials: true });
        const defaultAuth = await ResolveGitHubAuth({
            ContextUser: uiUser,
            Provider: authorizedProvider,
        });
        expect(defaultAuth?.Token).toBe('ghp_org_privileged_token');
        expect(defaultAuth?.Source).toBe('default-credential');
        expect(getCredentialSpy).toHaveBeenCalledWith(
            'Org GitHub PAT',
            expect.objectContaining({
                credentialId: ORG_GH_CRED_ID,
                contextUser: uiUser,
                expectedCredentialTypes: GITHUB_ALLOWED_CREDENTIAL_TYPES,
                requireCallerAuthorization: true,
            })
        );

        // When no DB default credential exists, Owner and authorized reader can use GITHUB_TOKEN
        const engine = CredentialEngine.Instance as unknown as Record<string, unknown>;
        Object.defineProperty(engine, 'Credentials', { configurable: true, get: () => [] });
        const ownerEnvAuth = await ResolveGitHubAuth({
            ContextUser: ownerUser,
            Provider: buildProvider({ canReadCredentials: false }),
            Env: { GITHUB_TOKEN: 'ghp_env_owner_ok' },
        });
        expect(ownerEnvAuth?.Token).toBe('ghp_env_owner_ok');
        expect(ownerEnvAuth?.Source).toBe('environment');

        const readerEnvAuth = await ResolveGitHubAuth({
            ContextUser: uiUser,
            Provider: authorizedProvider,
            Env: { GITHUB_TOKEN: 'ghp_env_reader_ok' },
        });
        expect(readerEnvAuth?.Token).toBe('ghp_env_reader_ok');
        expect(readerEnvAuth?.Source).toBe('environment');

        // Standalone / minimal mock provider without MJ: Credentials metadata still permits authenticated env fallback
        const minimalProvider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        const minimalEnvAuth = await ResolveGitHubAuth({
            ContextUser: uiUser,
            Provider: minimalProvider,
            Env: { GITHUB_TOKEN: 'ghp_env_minimal_ok' },
        });
        expect(minimalEnvAuth?.Token).toBe('ghp_env_minimal_ok');
        expect(minimalEnvAuth?.Source).toBe('environment');
    });
});
