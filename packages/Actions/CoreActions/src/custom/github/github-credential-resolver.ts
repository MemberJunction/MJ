/**
 * @fileoverview Governed GitHub credential resolution for MemberJunction Actions and Agents.
 *
 * Resolves credentials through a deterministic 5-step priority chain:
 *   1. Explicit `CredentialID` or `CredentialName` parameter → `CredentialEngine`
 *   2. Per-User Delegated OAuth 2.0 (`3LO`) when `UseUserDelegatedAuth: true` → `CredentialEngine.GetUserDelegatedCredential`
 *   3. `CompanyID` parameter → active `MJ: Company Integrations` (`Integration='GitHub'`) → `CredentialEngine`
 *   4. Default `GitHub App` or `GitHub Personal Access Token` credential in `CredentialEngine`
 *   5. Process environment fallback (`GITHUB_APP_*` or `GITHUB_TOKEN` / `GH_TOKEN`)
 *
 * Every database credential lookup flows through `CredentialEngine.Instance` so access is
 * audited in `MJ: Audit Logs`, `LastUsedAt` is stamped, `IsActive` is enforced, and
 * expiration policies apply.
 *
 * @module @memberjunction/core-actions/github
 */

import {
    EntityPermissionType,
    type IMetadataProvider,
    ImpersonationEntityPolicy,
    IsAnonymousPrincipal,
    IsOwnerOrSystemUser,
    LogError,
    Metadata,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type { MJCompanyIntegrationEntityType } from '@memberjunction/core-entities';
import {
    CredentialAccessDeniedError,
    CredentialEngine,
    CredentialExpiredError,
    CredentialInactiveError,
    CredentialOwnerMismatchError,
    CredentialTypeMismatchError,
} from '@memberjunction/credentials';
import { EscapeSQLString, IndexByUUID, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    DEFAULT_GITHUB_WRITE_PERMISSIONS,
    IsRepositoryAllowed,
    MintGitHubInstallationToken,
    NormalizePrivateKey,
    ParseAllowedRepositories,
    ReadGitHubAppFromEnv,
    ResolveInstallationRepositoryScope,
    TrimTrailingSlashes,
} from './github-app-auth.js';
import { GitHubAuthError } from './github-client.js';
import type {
    GitHubAuthSource,
    GitHubInstallationPermissions,
    GitHubResolvedAuth,
} from './github-types.js';

export const GITHUB_INTEGRATION_NAME = 'GitHub';

/** Credential types strictly permitted for GitHub actions and credential resolution. */
export const GITHUB_ALLOWED_CREDENTIAL_TYPES: ReadonlyArray<string> = Object.freeze([
    'GitHub App',
    'GitHub Personal Access Token',
]);

/** Name prefix reserved for per-user delegated 3LO credentials (must use `UseUserDelegatedAuth`). */
const USER_DELEGATED_PREFIX = 'useroauth3lo:';

/**
 * Options for resolving GitHub authentication.
 */
export interface ResolveGitHubAuthOptions {
    /** Optional explicit MJ Credential ID. */
    CredentialID?: string;
    /** Optional explicit MJ Credential Name. */
    CredentialName?: string;
    /** Optional MJ Company ID to resolve via `MJ: Company Integrations`. */
    CompanyID?: string;
    /** When true, resolves the calling user's personal 3LO OAuth token (`UserOAuth3LO:GitHub:<userId>`). */
    UseUserDelegatedAuth?: boolean;
    /** Target repository (`owner/repo`) to scope minted GitHub App tokens and validate allowlists. */
    TargetRepository?: { owner: string; repo: string };
    /** Requested GitHub App installation permissions (defaults to `DEFAULT_GITHUB_WRITE_PERMISSIONS`). */
    Permissions?: GitHubInstallationPermissions;
    /** Server-side user context for `CredentialEngine` audit logging, RBAC, and 3LO ownership checks. */
    ContextUser?: UserInfo;
    /** Optional per-request metadata provider for multi-tenant permission and entity lookups. */
    Provider?: IMetadataProvider;
    /** Injectable `fetch` implementation for deterministic unit testing of token minting. */
    FetchImpl?: typeof fetch;
    /** Injectable environment object for testing. */
    Env?: NodeJS.ProcessEnv;
}

function parseBoolFlag(value: unknown, defaultValue: boolean): boolean {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        const lower = value.trim().toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') return true;
        if (lower === 'false' || lower === '0' || lower === 'no') return false;
    }
    return defaultValue;
}

function parsePRMode(value: unknown): 'draft' | 'ready' {
    if (typeof value === 'string' && value.trim().toLowerCase() === 'ready') {
        return 'ready';
    }
    return 'draft';
}

/**
 * Hydrates a {@link GitHubResolvedAuth} from a decrypted `MJ: Credentials` values map.
 * Supports both `GitHub App` credentials (`appId`, `installationId`, `privateKey`) and
 * `GitHub Personal Access Token` / `API Key` credentials (`token`, `apiKey`, `accessToken`).
 */
export async function HydrateGitHubAuthFromValues(
    values: Record<string, unknown>,
    source: GitHubAuthSource,
    options?: {
        credentialId?: string;
        targetRepository?: { owner: string; repo: string };
        permissions?: GitHubInstallationPermissions;
        fetchImpl?: typeof fetch;
    },
): Promise<GitHubResolvedAuth | null> {
    const allowedRepos = ParseAllowedRepositories(
        typeof values.allowedRepositories === 'string' ? values.allowedRepositories : undefined,
    );

    if (options?.targetRepository) {
        const { owner, repo } = options.targetRepository;
        if (!IsRepositoryAllowed(owner, repo, allowedRepos)) {
            throw new GitHubRepoNotAllowedError(
                `Repository '${owner}/${repo}' is not permitted by credential allowlist (${allowedRepos.join(', ')}).`,
                owner,
                repo,
            );
        }
    }

    const defaultOwner =
        typeof values.defaultOwner === 'string' && values.defaultOwner.trim().length > 0
            ? values.defaultOwner.trim()
            : undefined;
    const allowMerge = parseBoolFlag(values.allowMerge, false);
    const defaultPRMode = parsePRMode(values.defaultPRMode);
    const apiBaseUrl =
        typeof values.apiBaseUrl === 'string' && values.apiBaseUrl.trim().length > 0
            ? TrimTrailingSlashes(values.apiBaseUrl.trim())
            : 'https://api.github.com';

    // Check for GitHub App shape first
    const appId = typeof values.appId === 'string' ? values.appId.trim() : '';
    const installationId = typeof values.installationId === 'string' ? values.installationId.trim() : '';
    const privateKey = NormalizePrivateKey(typeof values.privateKey === 'string' ? values.privateKey : undefined);

    if (appId && installationId && privateKey) {
        const repoScope = ResolveInstallationRepositoryScope(options?.targetRepository, allowedRepos);
        const token = await MintGitHubInstallationToken(
            {
                AppId: appId,
                InstallationId: installationId,
                PrivateKey: privateKey,
                ApiBaseUrl: apiBaseUrl,
            },
            {
                Repositories: repoScope,
                Permissions: options?.permissions ?? DEFAULT_GITHUB_WRITE_PERMISSIONS,
                FetchImpl: options?.fetchImpl,
            },
        );

        return {
            Token: token,
            Source: source,
            AuthKind: 'github-app',
            CredentialID: options?.credentialId,
            DefaultOwner: defaultOwner,
            AllowedRepositories: allowedRepos.length > 0 ? allowedRepos : undefined,
            AllowMerge: allowMerge,
            DefaultPRMode: defaultPRMode,
            ApiBaseUrl: apiBaseUrl,
        };
    }

    // Check for PAT / API Key / OAuth token shape
    for (const key of ['token', 'Token', 'personalAccessToken', 'apiKey', 'APIKey', 'api_key', 'accessToken']) {
        const candidate = values[key];
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return {
                Token: candidate.trim(),
                Source: source,
                AuthKind: source === 'user-delegated' ? 'oauth-3lo' : 'pat',
                CredentialID: options?.credentialId,
                DefaultOwner: defaultOwner,
                AllowedRepositories: allowedRepos.length > 0 ? allowedRepos : undefined,
                AllowMerge: allowMerge,
                DefaultPRMode: defaultPRMode,
                ApiBaseUrl: apiBaseUrl,
            };
        }
    }

    return null;
}

/**
 * Thrown when a target repository violates the credential's `allowedRepositories` policy.
 */
export class GitHubRepoNotAllowedError extends Error {
    public readonly Owner: string;
    public readonly Repo: string;
    constructor(message: string, owner: string, repo: string) {
        super(message);
        this.name = 'GitHubRepoNotAllowedError';
        this.Owner = owner;
        this.Repo = repo;
    }
}

/**
 * Resolves a {@link GitHubResolvedAuth} using the 5-step priority chain.
 * Requires an authenticated, non-anonymous, non-impersonated `ContextUser` on ALL paths
 * (including default credential and environment fallback).
 * Fails closed when an explicit `CredentialID`/`CredentialName`, `UseUserDelegatedAuth`,
 * or `CompanyID` cannot be resolved.
 * Returns `null` only when no explicit selector was supplied and no default/env credentials exist.
 */
export async function ResolveGitHubAuth(
    options: ResolveGitHubAuthOptions,
): Promise<GitHubResolvedAuth | null> {
    const authenticatedUser = assertAuthenticatedGitHubCaller(options.ContextUser);
    const hydrateOpts = {
        targetRepository: options.TargetRepository,
        permissions: options.Permissions,
        fetchImpl: options.FetchImpl,
    };

    // 1. Explicit CredentialID or CredentialName — strictly gated by caller RBAC + GitHub credential type.
    // Fails closed with GitHubAuthError when unauthorized or mismatched (never falls through to default/env).
    if (options.CredentialID || options.CredentialName) {
        return resolveByCredentialIdOrName(
            options.CredentialID,
            options.CredentialName,
            authenticatedUser,
            options.Provider,
            hydrateOpts,
        );
    }

    // 2. Per-User Delegated OAuth 2.0 (3LO) — explicit opt-in MUST fail closed if caller has no 3LO token.
    if (options.UseUserDelegatedAuth) {
        const delegated = await resolveUserDelegated3LO(authenticatedUser, hydrateOpts);
        if (!delegated) {
            throw new GitHubAuthError(
                'No active user-delegated GitHub OAuth (3LO) credential found for the current user.',
                401,
                'credential-resolver',
            );
        }
        return delegated;
    }

    // 3. CompanyIntegration lookup — explicit CompanyID MUST fail closed if missing, unauthorized, or unlinked.
    if (options.CompanyID) {
        return resolveFromCompanyIntegration(
            options.CompanyID,
            authenticatedUser,
            options.Provider,
            hydrateOpts,
        );
    }

    // 4. Default Credential in CredentialEngine ('GitHub App' or 'GitHub Personal Access Token')
    const defaultCred = await resolveDefaultGitHubCredential(authenticatedUser, options.Provider, hydrateOpts);
    if (defaultCred) return defaultCred;

    // 5. Process Environment fallback (only for authenticated, non-anonymous, non-impersonated callers)
    return resolveFromEnvironment(options.Env ?? process.env, hydrateOpts);
}

function isImpersonatedCaller(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    return Boolean(user.ImpersonationContext) || ImpersonationEntityPolicy.Instance.IsImpersonated(user);
}

function assertAuthenticatedGitHubCaller(contextUser: UserInfo | undefined): UserInfo {
    if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser) || isImpersonatedCaller(contextUser)) {
        throw new GitHubAuthError(
            'Authenticated non-impersonated user context is required to resolve GitHub credentials.',
            403,
            'credential-resolver',
        );
    }
    return contextUser;
}

function canCallerReadEntity(
    contextUser: UserInfo,
    entityName: string,
    provider?: IMetadataProvider,
): boolean | null {
    const md = provider ?? Metadata.Provider;
    const entityInfo = typeof md?.EntityByName === 'function' ? md.EntityByName(entityName) : undefined;
    if (!entityInfo || typeof entityInfo.CheckPermissions !== 'function') {
        return null;
    }
    return entityInfo.CheckPermissions(contextUser, EntityPermissionType.Read, false);
}

function assertAuthorizedForExplicitGitHubCredential(
    contextUser: UserInfo | undefined,
    provider?: IMetadataProvider,
): UserInfo {
    if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser) || isImpersonatedCaller(contextUser)) {
        throw new GitHubAuthError(
            'Authenticated non-impersonated user context is required to specify GitHub CredentialID or CredentialName.',
            403,
            'credential-resolver',
        );
    }
    if (IsOwnerOrSystemUser(contextUser)) {
        return contextUser;
    }
    const canRead = canCallerReadEntity(contextUser, 'MJ: Credentials', provider);
    if (canRead === true) {
        return contextUser;
    }
    throw new GitHubAuthError(
        'Caller is not authorized to override GitHub credentials via CredentialID or CredentialName. Use UseUserDelegatedAuth for personal GitHub access.',
        403,
        'credential-resolver',
    );
}

function resolveCredentialTypeName(credential: { CredentialTypeID?: string | null; CredentialType?: string | null }): string | null {
    const types = CredentialEngine.Instance.CredentialTypes;
    if (credential.CredentialTypeID && Array.isArray(types)) {
        const matched = types.find((t) => UUIDsEqual(t.ID, credential.CredentialTypeID));
        if (matched?.Name?.trim()) {
            return matched.Name.trim();
        }
    }
    return credential.CredentialType?.trim() || null;
}

function isAllowedGitHubCredentialType(typeName: string | null): boolean {
    if (!typeName) {
        return false;
    }
    const lower = typeName.toLowerCase();
    return GITHUB_ALLOWED_CREDENTIAL_TYPES.some((allowed) => allowed.toLowerCase() === lower);
}

async function resolveByCredentialIdOrName(
    credentialId: string | undefined,
    credentialName: string | undefined,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | undefined,
    hydrateOpts: {
        targetRepository?: { owner: string; repo: string };
        permissions?: GitHubInstallationPermissions;
        fetchImpl?: typeof fetch;
    },
): Promise<GitHubResolvedAuth> {
    const authorizedUser = assertAuthorizedForExplicitGitHubCredential(contextUser, provider);

    const trimmedId = credentialId?.trim();
    const trimmedName = credentialName?.trim();
    if (trimmedId && !IsValidUUID(trimmedId)) {
        throw new GitHubAuthError(`CredentialID '${trimmedId}' is not a valid UUID.`, 400, 'credential-resolver');
    }
    if (trimmedName && trimmedName.toLowerCase().startsWith(USER_DELEGATED_PREFIX)) {
        throw new GitHubAuthError(
            'User-delegated OAuth credentials cannot be selected by CredentialName; set UseUserDelegatedAuth instead.',
            403,
            'credential-resolver',
        );
    }

    await CredentialEngine.Instance.Config(false, authorizedUser, provider);

    const match = trimmedId
        ? CredentialEngine.Instance.Credentials.find((c) => UUIDsEqual(c.ID, trimmedId))
        : CredentialEngine.Instance.Credentials.find(
              (c) => c.Name.trim().toLowerCase() === (trimmedName ?? '').toLowerCase(),
          );

    if (!match) {
        LogError(`ResolveGitHubAuth: MJ: Credentials record '${trimmedId ?? trimmedName}' was not found.`);
        throw new GitHubAuthError(
            `GitHub credential '${trimmedId ?? trimmedName}' was not found.`,
            404,
            'credential-resolver',
        );
    }
    if (match.IsActive === false) {
        LogError(`ResolveGitHubAuth: MJ: Credentials record '${match.Name}' is inactive.`);
        throw new GitHubAuthError(
            `GitHub credential '${match.Name}' is inactive.`,
            403,
            'credential-resolver',
        );
    }

    const typeName = resolveCredentialTypeName(match);
    if (!isAllowedGitHubCredentialType(typeName)) {
        throw new GitHubAuthError(
            `Credential '${match.Name}' has type '${typeName ?? 'unknown'}' and is not permitted for GitHub.`,
            403,
            'credential-resolver',
        );
    }

    const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>(match.Name, {
        credentialId: match.ID,
        contextUser: authorizedUser,
        subsystem: 'GitHub',
        expectedCredentialTypes: GITHUB_ALLOWED_CREDENTIAL_TYPES,
        requireCallerAuthorization: true,
    });

    const ownerUserId = resolved.values?.ownerUserId;
    if (typeof ownerUserId === 'string' && ownerUserId.trim().length > 0 && !UUIDsEqual(ownerUserId, authorizedUser.ID)) {
        throw new GitHubAuthError(
            `Credential '${match.Name}' belongs to another user and cannot be used by this caller.`,
            403,
            'credential-resolver',
        );
    }

    const hydrated = await HydrateGitHubAuthFromValues(resolved.values, 'credential', {
        ...hydrateOpts,
        credentialId: resolved.credential?.ID ?? match.ID,
    });
    if (!hydrated) {
        throw new GitHubAuthError(
            `GitHub credential '${match.Name}' does not contain valid GitHub authentication values.`,
            400,
            'credential-resolver',
        );
    }
    return hydrated;
}

async function resolveUserDelegated3LO(
    contextUser: UserInfo,
    hydrateOpts: {
        targetRepository?: { owner: string; repo: string };
        permissions?: GitHubInstallationPermissions;
        fetchImpl?: typeof fetch;
    },
): Promise<GitHubResolvedAuth | null> {
    await CredentialEngine.Instance.Config(false, contextUser);
    const engineWith3LO = CredentialEngine.Instance as unknown as {
        GetUserDelegatedCredential?: (
            providerName: string,
            user: UserInfo,
        ) => Promise<{ credential?: { ID?: string } | null; values: Record<string, string> } | null>;
    };
    let delegated: { credential?: { ID?: string } | null; credentialId?: string; values: Record<string, unknown> } | null = null;
    if (typeof engineWith3LO.GetUserDelegatedCredential === 'function') {
        delegated = await engineWith3LO.GetUserDelegatedCredential('GitHub', contextUser);
    } else if (contextUser?.ID) {
        try {
            delegated = await CredentialEngine.Instance.getCredential<Record<string, string>>(
                `UserOAuth3LO:GitHub:${contextUser.ID}`,
                {
                    contextUser,
                    subsystem: 'GitHub',
                },
            );
        } catch {
            delegated = null;
        }
    }
    const accessToken =
        typeof delegated?.values?.accessToken === 'string'
            ? delegated.values.accessToken
            : typeof delegated?.values?.token === 'string'
            ? delegated.values.token
            : undefined;
    if (!accessToken) {
        return null;
    }
    const allowedReposRaw = delegated?.values?.allowedRepositories;
    const allowedRepositories = Array.isArray(allowedReposRaw)
        ? allowedReposRaw.join(',')
        : typeof allowedReposRaw === 'string'
        ? allowedReposRaw
        : undefined;
    return HydrateGitHubAuthFromValues(
        {
            token: accessToken,
            ...(allowedRepositories ? { allowedRepositories } : {}),
            // A human user's delegated 3LO token carries that user's own GitHub review/merge identity
            allowMerge: 'true',
            defaultPRMode: typeof delegated?.values?.defaultPRMode === 'string' ? delegated.values.defaultPRMode : 'draft',
        },
        'user-delegated',
        {
            ...hydrateOpts,
            credentialId: delegated?.credential?.ID ?? delegated?.credentialId,
        },
    );
}

async function resolveCompanyIntegrationQueryContext(
    companyId: string,
    authenticatedUser: UserInfo,
    provider: IMetadataProvider | undefined,
): Promise<{ queryUser: UserInfo; elevatedViaCompanyRead: boolean }> {
    const canReadCompanyIntegrations = canCallerReadEntity(authenticatedUser, 'MJ: Company Integrations', provider);
    if (canReadCompanyIntegrations !== false) {
        return { queryUser: authenticatedUser, elevatedViaCompanyRead: false };
    }

    // F-33 removed direct `MJ: Company Integrations` read from the `UI` role.
    // Permit company-scoped GitHub lookup ONLY when the caller holds `Read` permission on
    // `MJ: Companies` AND can actually read the requested `companyId` row under their own context.
    const canReadCompanies = canCallerReadEntity(authenticatedUser, 'MJ: Companies', provider);
    if (canReadCompanies !== true) {
        throw new GitHubAuthError(
            "Caller does not have read permission on 'MJ: Company Integrations'.",
            403,
            'credential-resolver',
        );
    }

    const rvCaller = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const companyLookup = await rvCaller.RunView<{ ID?: string }>(
        {
            EntityName: 'MJ: Companies',
            ExtraFilter: `ID = '${EscapeSQLString(companyId)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        authenticatedUser,
    );
    if (!companyLookup.Success || !companyLookup.Results?.some((r) => UUIDsEqual(r.ID, companyId))) {
        throw new GitHubAuthError(
            `Caller does not have read permission on 'MJ: Company Integrations' or company '${companyId}'.`,
            403,
            'credential-resolver',
        );
    }

    const md = provider ?? Metadata.Provider;
    const systemUser = md ? await WellKnownUserSource.Instance.GetSystemUser(md) : null;
    if (!systemUser) {
        throw new GitHubAuthError(
            "Unable to resolve System user context for 'MJ: Company Integrations' lookup.",
            403,
            'credential-resolver',
        );
    }
    return { queryUser: systemUser, elevatedViaCompanyRead: true };
}

async function resolveCompanyDerivedGitHubCredential(
    credentialId: string,
    authenticatedUser: UserInfo,
    configUser: UserInfo,
    requireCallerAuthorization: boolean,
    provider: IMetadataProvider | undefined,
    hydrateOpts: {
        targetRepository?: { owner: string; repo: string };
        permissions?: GitHubInstallationPermissions;
        fetchImpl?: typeof fetch;
    },
): Promise<GitHubResolvedAuth> {
    const trimmedId = credentialId.trim();
    if (!IsValidUUID(trimmedId)) {
        throw new GitHubAuthError(`CredentialID '${trimmedId}' is not a valid UUID.`, 400, 'credential-resolver');
    }

    await CredentialEngine.Instance.Config(false, configUser, provider);
    const match = CredentialEngine.Instance.Credentials.find((c) => UUIDsEqual(c.ID, trimmedId));
    if (!match) {
        throw new GitHubAuthError(`GitHub credential '${trimmedId}' was not found.`, 404, 'credential-resolver');
    }
    if (match.IsActive === false) {
        throw new GitHubAuthError(`GitHub credential '${match.Name}' is inactive.`, 403, 'credential-resolver');
    }
    const typeName = resolveCredentialTypeName(match);
    if (!isAllowedGitHubCredentialType(typeName)) {
        throw new GitHubAuthError(
            `Credential '${match.Name}' has type '${typeName ?? 'unknown'}' and is not permitted for GitHub.`,
            403,
            'credential-resolver',
        );
    }

    const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>(match.Name, {
        credentialId: match.ID,
        contextUser: authenticatedUser,
        subsystem: 'GitHub',
        expectedCredentialTypes: GITHUB_ALLOWED_CREDENTIAL_TYPES,
        requireCallerAuthorization,
    });

    const ownerUserId = resolved.values?.ownerUserId;
    if (typeof ownerUserId === 'string' && ownerUserId.trim().length > 0 && !UUIDsEqual(ownerUserId, authenticatedUser.ID)) {
        throw new GitHubAuthError(
            `Credential '${match.Name}' belongs to another user and cannot be used by this caller.`,
            403,
            'credential-resolver',
        );
    }

    const hydrated = await HydrateGitHubAuthFromValues(resolved.values, 'company-integration', {
        ...hydrateOpts,
        credentialId: resolved.credential?.ID ?? match.ID,
    });
    if (!hydrated) {
        throw new GitHubAuthError(
            `GitHub credential '${match.Name}' does not contain valid GitHub authentication values.`,
            400,
            'credential-resolver',
        );
    }
    return hydrated;
}

async function resolveFromCompanyIntegration(
    companyId: string,
    authenticatedUser: UserInfo,
    provider: IMetadataProvider | undefined,
    hydrateOpts: {
        targetRepository?: { owner: string; repo: string };
        permissions?: GitHubInstallationPermissions;
        fetchImpl?: typeof fetch;
    },
): Promise<GitHubResolvedAuth> {
    const trimmedCompanyId = companyId.trim();
    if (!IsValidUUID(trimmedCompanyId)) {
        LogError(`ResolveGitHubAuth: CompanyID '${companyId}' is not a valid UUID; refusing to build filter.`);
        throw new GitHubAuthError(`CompanyID '${companyId}' is not a valid UUID.`, 400, 'credential-resolver');
    }

    const { queryUser, elevatedViaCompanyRead } = await resolveCompanyIntegrationQueryContext(
        trimmedCompanyId,
        authenticatedUser,
        provider,
    );

    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const result = await rv.RunView<MJCompanyIntegrationEntityType>(
        {
            EntityName: 'MJ: Company Integrations',
            ExtraFilter: `CompanyID = '${EscapeSQLString(trimmedCompanyId)}' AND Integration = '${EscapeSQLString(GITHUB_INTEGRATION_NAME)}' AND (IsActive IS NULL OR IsActive = 1)`,
            ResultType: 'simple',
        },
        queryUser,
    );

    if (!result.Success) {
        throw new GitHubAuthError(
            `Failed to read 'MJ: Company Integrations': ${result.ErrorMessage ?? 'access denied'}`,
            403,
            'credential-resolver',
        );
    }
    if (!result.Results?.length) {
        throw new GitHubAuthError(
            `No active '${GITHUB_INTEGRATION_NAME}' integration found for company '${trimmedCompanyId}'.`,
            404,
            'credential-resolver',
        );
    }

    const row = result.Results[0];
    if (!UUIDsEqual(row.CompanyID, trimmedCompanyId)) {
        throw new GitHubAuthError(
            `CompanyIntegration ${row.ID} does not belong to company ${trimmedCompanyId}.`,
            403,
            'credential-resolver',
        );
    }
    if (!row.CredentialID) {
        LogError(
            `ResolveGitHubAuth: CompanyIntegration ${row.ID} has no CredentialID. Link an MJ: Credentials record.`,
        );
        throw new GitHubAuthError(
            `CompanyIntegration ${row.ID} for company '${trimmedCompanyId}' has no linked CredentialID.`,
            400,
            'credential-resolver',
        );
    }

    const canReadCreds = canCallerReadEntity(authenticatedUser, 'MJ: Credentials', provider);
    const callerExplicitlyDeniedCredentials = !IsOwnerOrSystemUser(authenticatedUser) && canReadCreds === false;
    const requireCallerAuthorization = !elevatedViaCompanyRead && !callerExplicitlyDeniedCredentials;
    return resolveCompanyDerivedGitHubCredential(
        row.CredentialID,
        authenticatedUser,
        elevatedViaCompanyRead ? queryUser : authenticatedUser,
        requireCallerAuthorization,
        provider,
        hydrateOpts,
    );
}

function isSecurityOrPolicyGitHubError(error: unknown): boolean {
    return (
        error instanceof GitHubRepoNotAllowedError ||
        error instanceof GitHubAuthError ||
        error instanceof CredentialInactiveError ||
        error instanceof CredentialExpiredError ||
        error instanceof CredentialAccessDeniedError ||
        error instanceof CredentialOwnerMismatchError ||
        error instanceof CredentialTypeMismatchError
    );
}

async function resolveDefaultGitHubCredential(
    contextUser: UserInfo,
    provider: IMetadataProvider | undefined,
    hydrateOpts: {
        targetRepository?: { owner: string; repo: string };
        permissions?: GitHubInstallationPermissions;
        fetchImpl?: typeof fetch;
    },
): Promise<GitHubResolvedAuth | null> {
    try {
        await CredentialEngine.Instance.Config(false, contextUser, provider);
    } catch (error) {
        if (isSecurityOrPolicyGitHubError(error)) {
            throw error;
        }
        // Fall through to environment ONLY if CredentialEngine is not initialized (e.g. standalone CLI / unit test)
        return null;
    }

    const defaultByTypeId = IndexByUUID(
        CredentialEngine.Instance.Credentials.filter((c) => c.IsActive !== false && c.IsDefault === true),
        (c) => c.CredentialTypeID,
    );
    for (const typeName of GITHUB_ALLOWED_CREDENTIAL_TYPES) {
        const credType = CredentialEngine.Instance.CredentialTypes.find(
            (t) => t.Name.trim().toLowerCase() === typeName.toLowerCase(),
        );
        if (!credType) continue;

        const defaultCred = defaultByTypeId.Get(credType.ID);
        if (!defaultCred) continue;

        // NEVER swallow GitHubRepoNotAllowedError or credential auth/inactive/expired errors here:
        // falling through to GITHUB_TOKEN would bypass allowedRepositories and expiry/active policies.
        const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>(defaultCred.Name, {
            credentialId: defaultCred.ID,
            contextUser,
            subsystem: 'GitHub',
            expectedCredentialTypes: GITHUB_ALLOWED_CREDENTIAL_TYPES,
        });
        const hydrated = await HydrateGitHubAuthFromValues(resolved.values, 'default-credential', {
            ...hydrateOpts,
            credentialId: defaultCred.ID,
        });
        if (hydrated) return hydrated;
    }
    return null;
}

async function resolveFromEnvironment(
    env: NodeJS.ProcessEnv,
    hydrateOpts: {
        targetRepository?: { owner: string; repo: string };
        permissions?: GitHubInstallationPermissions;
        fetchImpl?: typeof fetch;
    },
): Promise<GitHubResolvedAuth | null> {
    const allowedRepos = ParseAllowedRepositories(env.GITHUB_ALLOWED_REPOS);
    const defaultOwner = env.GITHUB_DEFAULT_OWNER?.trim() || undefined;
    const allowMerge = parseBoolFlag(env.GITHUB_ALLOW_MERGE, false);
    const defaultPRMode = parsePRMode(env.GITHUB_DEFAULT_PR_MODE);
    const apiBaseUrl = TrimTrailingSlashes((env.GITHUB_API_URL ?? 'https://api.github.com').trim());

    if (hydrateOpts.targetRepository) {
        const { owner, repo } = hydrateOpts.targetRepository;
        if (!IsRepositoryAllowed(owner, repo, allowedRepos)) {
            throw new GitHubRepoNotAllowedError(
                `Repository '${owner}/${repo}' is not permitted by GITHUB_ALLOWED_REPOS (${allowedRepos.join(', ')}).`,
                owner,
                repo,
            );
        }
    }

    // Prefer GitHub App from env when present (scoped installation token)
    const appFromEnv = ReadGitHubAppFromEnv(env);
    if (appFromEnv) {
        const repoScope = ResolveInstallationRepositoryScope(hydrateOpts.targetRepository, allowedRepos);
        const token = await MintGitHubInstallationToken(appFromEnv, {
            Repositories: repoScope,
            Permissions: hydrateOpts.permissions ?? DEFAULT_GITHUB_WRITE_PERMISSIONS,
            FetchImpl: hydrateOpts.fetchImpl,
        });
        return {
            Token: token,
            Source: 'environment',
            AuthKind: 'github-app',
            DefaultOwner: defaultOwner,
            AllowedRepositories: allowedRepos.length > 0 ? allowedRepos : undefined,
            AllowMerge: allowMerge,
            DefaultPRMode: defaultPRMode,
            ApiBaseUrl: appFromEnv.ApiBaseUrl ?? apiBaseUrl,
        };
    }

    const pat = (env.GITHUB_TOKEN ?? env.GH_TOKEN ?? '').trim();
    if (pat) {
        return {
            Token: pat,
            Source: 'environment',
            AuthKind: 'pat',
            DefaultOwner: defaultOwner,
            AllowedRepositories: allowedRepos.length > 0 ? allowedRepos : undefined,
            AllowMerge: allowMerge,
            DefaultPRMode: defaultPRMode,
            ApiBaseUrl: apiBaseUrl,
        };
    }

    return null;
}
