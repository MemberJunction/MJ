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
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { CredentialEngine } from '@memberjunction/credentials';
import {
    GITHUB_ALLOWED_CREDENTIAL_TYPES,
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
});
