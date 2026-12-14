/**
 * @fileoverview Scope-confined RS256 session token service for public-edge surfaces.
 * Mints short-lived tokens bound to a single `PublicEndpoint` resource and resolves
 * exclusively to the shared `Anonymous` principal with per-session scope — completely
 * eliminating any `SystemUser` fallback on unauthenticated public routes.
 *
 * @module @memberjunction/server/publicEdge
 */

import {
    createPrivateKey,
    createPublicKey,
    type KeyObject,
} from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Metadata, UserInfo, type IMetadataProvider, type RoleInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MagicLinkKeyManager } from '../auth/magicLink/MagicLinkKeys.js';
import { GenerateSessionId } from '../auth/magicLink/magicLinkCore.js';
import type { MagicLinkScopeEntry } from '../auth/magicLink/types.js';
import type { ResolvedPublicEndpoint } from './PublicEndpointResolver.js';

/** Shared Anonymous principal ID seeded by MJ migrations — never a privileged or System user. */
export const PUBLIC_ANONYMOUS_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';

/** Shared System user ID — strictly forbidden on public-edge session resolution. */
const FORBIDDEN_SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';

/** Default public session lifetime in seconds (15 minutes). */
export const DEFAULT_PUBLIC_SESSION_TTL_SECONDS = 900; // Security: 15-minute short-lived session lifetime for anonymous public surfaces

/** Hard upper ceiling for public session lifetimes in seconds (4 hours). */
export const MAX_PUBLIC_SESSION_TTL_SECONDS = 14_400; // Security: caps public anonymous session tokens to 4 hours regardless of endpoint config

/** Default JWT audience for public-edge scoped session tokens. */
export const DEFAULT_PUBLIC_SESSION_AUDIENCE = 'mj-public-edge';

/** Default anonymous attribution email attached to scoped public session claims. */
export const DEFAULT_PUBLIC_ANONYMOUS_EMAIL = 'anonymous@magic-link.local';

/** Default safe public/guest role names permitted on scope-confined public session tokens. */
export const DEFAULT_ALLOWED_PUBLIC_ROLE_NAMES: readonly string[] = Object.freeze([
    'Public Guest',
    'External Guest',
    'Magic Link Baseline',
    'Anonymous',
    'Guest',
]);

/** Hard safety floor of privileged role names that may NEVER be allowed even if listed in configuration. */
const HARD_FORBIDDEN_ROLE_NAMES = new Set<string>([
    'owner',
    'system',
    'administrator',
    'system administrator',
    'developer',
    'integration',
    'agent administrator',
]);

/** Privileged API scopes that may NEVER be embedded in a public session token. */
const FORBIDDEN_PUBLIC_SCOPES = new Set<string>(['full_access', '*', 'admin', 'system']);

/**
 * Claims carried by a scope-confined public-edge session JWT.
 */
export interface PublicSessionClaims {
    iss: string; // case-violation-ok-legacy-back-compat: standard JWT claim name
    aud: string; // case-violation-ok-legacy-back-compat: standard JWT claim name
    sub: string; // case-violation-ok-legacy-back-compat: standard JWT claim name
    iat: number; // case-violation-ok-legacy-back-compat: standard JWT claim name
    exp: number; // case-violation-ok-legacy-back-compat: standard JWT claim name
    email: string; // case-violation-ok-legacy-back-compat: standard OIDC claim name
    mj_public_session: true; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_magic_link: true; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_anon: true; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_sid: string; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_endpoint_key: string; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_resource_type: string; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_resource_entity_id: string; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_resource_id: string; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_allowed_scopes: string[]; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_role: string; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_app_id: string; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_scopes: MagicLinkScopeEntry[]; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
    mj_visitor_key?: string; // case-violation-ok-legacy-back-compat: matches MagicLink/JWT wire claim convention
}

/**
 * Options configuring {@link PublicSessionTokenService}.
 */
export interface PublicSessionTokenServiceOptions {
    /** JWT `iss` claim (defaults to `'https://public-edge.local'`). */
    Issuer?: string;
    /** JWT `aud` claim (defaults to `'mj-public-edge'`). */
    Audience?: string;
    /** Optional explicit RS256 private key PEM (when omitted, uses `MagicLinkKeyManager.Instance`). */
    PrivateKeyPem?: string;
    /** Optional explicit RS256 public key PEM (derived from `PrivateKeyPem` or `MagicLinkKeyManager.Instance` when omitted). */
    PublicKeyPem?: string;
    /** Default restricted role name bound to minted public sessions (defaults to `'Public Guest'`). */
    DefaultRoleName?: string;
    /**
     * Explicit allowlist of safe public/guest role names permitted on public session tokens.
     * Defaults to {@link DEFAULT_ALLOWED_PUBLIC_ROLE_NAMES}. Any unlisted role (including `'UI'`,
     * `'Developer'`, `'Administrator'`, and custom privileged roles) is rejected fail-closed.
     */
    AllowedPublicRoleNames?: readonly string[];
    /**
     * Optional explicit fallback role name used ONLY when `claims.mj_role` is absent from
     * metadata during {@link PublicSessionTokenService.ResolveScopedPrincipal}. Must itself be
     * present in `AllowedPublicRoleNames` AND exist in metadata; otherwise resolution fails closed.
     */
    FallbackRoleName?: string;
    /** Default fallback application ID bound into `mj_app_id` when not supplied per mint. */
    DefaultApplicationId?: string;
    /** Email address of the shared Anonymous principal (defaults to `'anonymous@magic-link.local'`). */
    AnonymousEmail?: string;
    /** Process environment used to detect `NODE_ENV=production` when initializing fallback keys (defaults to `process.env`). */
    Env?: NodeJS.ProcessEnv;
}

/**
 * Parameters for minting a scope-confined public session token.
 */
export interface MintPublicSessionInput {
    /** Active `ResolvedPublicEndpoint` governing the target resource. */
    Endpoint: ResolvedPublicEndpoint;
    /** Explicit allowed operational scopes for this session (e.g. `['public:submit']`). */
    AllowedScopes?: readonly string[];
    /** Restricted role name (defaults to service `DefaultRoleName`; privileged roles are rejected). */
    RoleName?: string;
    /** Optional application ID bound into `mj_scopes`. */
    ApplicationId?: string;
    /** Optional durable visitor anchor key carried for attribution. */
    VisitorKey?: string;
    /** Optional lifetime override in seconds (clamped to `[60, MAX_PUBLIC_SESSION_TTL_SECONDS]`). */
    TtlSeconds?: number;
    /** Optional deterministic reference timestamp (epoch seconds) for testing. */
    NowSeconds?: number;
}

/**
 * Result of minting a scope-confined public session token.
 */
export interface MintPublicSessionResult {
    Success: boolean;
    Token?: string;
    SessionId?: string;
    ExpiresAtIso?: string;
    Claims?: PublicSessionClaims;
    Error?: string;
}

/**
 * Constraints verified against a decoded public session token.
 */
export interface VerifyPublicSessionOptions {
    /** When specified, rejects tokens minted for a different `EndpointKey`. */
    ExpectedEndpointKey?: string;
    /** When specified, rejects tokens whose `mj_allowed_scopes` lacks `RequiredScope`. */
    RequiredScope?: string;
    /** When specified, rejects tokens bound to a different `ResourceRecordID`. */
    ExpectedResourceId?: string;
}

/**
 * Options for resolving a scoped `UserInfo` principal from verified {@link PublicSessionClaims}.
 */
export interface ResolveScopedPrincipalOptions {
    /** Optional user list override for isolated unit tests (defaults to `UserCache.Instance.Users`). */
    Users?: readonly UserInfo[];
    /** Optional metadata provider for resolving role IDs (falls back to global `Metadata.Provider`). */
    Provider?: IMetadataProvider;
    /** Optional explicit role catalog override for isolated unit tests. */
    Roles?: readonly RoleInfo[];
    /** Optional safe fallback role name (must be allowlisted and present in metadata; never synthesizes empty roles). */
    FallbackRoleName?: string;
}

/**
 * Verifies that a resolved `UserInfo` is never `System` or `Owner`, failing closed
 * if a privileged principal somehow enters a public-edge path.
 */
export function AssertNonSystemPublicPrincipal(user: UserInfo | null | undefined): asserts user is UserInfo {
    if (!user) {
        throw new Error('Public edge requires an explicit non-system Anonymous principal; SystemUser fallback is forbidden.');
    }
    const normalizedType = (user.Type ?? '').trim().toLowerCase();
    if (UUIDsEqual(user.ID, FORBIDDEN_SYSTEM_USER_ID) || normalizedType === 'owner' || normalizedType === 'system') {
        throw new Error(`Security invariant violation: privileged principal '${user.ID}' (${user.Type}) cannot be used on a public edge route.`);
    }
}

/**
 * Mints and verifies RS256 public-edge session tokens strictly confined to one
 * `PublicEndpoint` resource, and resolves ONLY the shared Anonymous principal —
 * eliminating any `SystemUser` fallback.
 */
export class PublicSessionTokenService {
    private readonly issuer: string;
    private readonly audience: string;
    private readonly defaultRoleName: string;
    private readonly allowedPublicRoleNames: ReadonlySet<string>;
    private readonly fallbackRoleName?: string;
    private readonly defaultApplicationId: string;
    private readonly anonymousEmail: string;
    private readonly env: NodeJS.ProcessEnv;
    private readonly explicitPrivateKeyPem?: string;
    private readonly explicitPublicKey?: KeyObject;

    constructor(options: PublicSessionTokenServiceOptions = {}) {
        this.issuer = options.Issuer?.trim() || 'https://public-edge.local';
        this.audience = options.Audience?.trim() || DEFAULT_PUBLIC_SESSION_AUDIENCE;
        this.defaultRoleName = options.DefaultRoleName?.trim() || 'Public Guest';
        const configuredAllowlist = options.AllowedPublicRoleNames ?? DEFAULT_ALLOWED_PUBLIC_ROLE_NAMES;
        this.allowedPublicRoleNames = new Set(
            configuredAllowlist
                .map((role) => role.trim().toLowerCase())
                .filter((role) => role.length > 0 && !HARD_FORBIDDEN_ROLE_NAMES.has(role)),
        );
        this.fallbackRoleName = options.FallbackRoleName?.trim() || undefined;
        this.defaultApplicationId = options.DefaultApplicationId?.trim() || '00000000-0000-0000-0000-000000000000';
        this.anonymousEmail = options.AnonymousEmail?.trim() || DEFAULT_PUBLIC_ANONYMOUS_EMAIL;
        this.env = options.Env ?? process.env;

        if (options.PrivateKeyPem?.trim()) {
            const priv = createPrivateKey(options.PrivateKeyPem.trim());
            this.explicitPrivateKeyPem = priv.export({ type: 'pkcs8', format: 'pem' }) as string;
            this.explicitPublicKey = options.PublicKeyPem?.trim()
                ? createPublicKey(options.PublicKeyPem.trim())
                : createPublicKey(priv);
        } else if (options.PublicKeyPem?.trim()) {
            this.explicitPublicKey = createPublicKey(options.PublicKeyPem.trim());
        }
    }

    /** Returns `true` only when `roleName` is explicitly listed in the safe public role allowlist. */
    public IsAllowedPublicRole(roleName: string | null | undefined): boolean {
        const normalized = roleName?.trim().toLowerCase();
        if (!normalized || HARD_FORBIDDEN_ROLE_NAMES.has(normalized)) {
            return false;
        }
        return this.allowedPublicRoleNames.has(normalized);
    }

    /**
     * Mints a scope-confined RS256 public session JWT bound to `input.Endpoint`.
     * Refuses inactive endpoints and privileged roles/scopes.
     */
    public MintPublicSession(input: MintPublicSessionInput): MintPublicSessionResult {
        const { Endpoint } = input;
        if (!Endpoint || Endpoint.Status !== 'Active') {
            return { Success: false, Error: 'Public endpoint is not Active.' };
        }
        if (!Endpoint.PublicKey?.trim() || !Endpoint.ResourceRecordID?.trim()) {
            return { Success: false, Error: 'Public endpoint is missing PublicKey or ResourceRecordID.' };
        }

        const roleName = (input.RoleName ?? this.defaultRoleName).trim();
        if (!this.IsAllowedPublicRole(roleName)) {
            return {
                Success: false,
                Error: `Role '${roleName}' is not permitted on scope-confined public session tokens.`,
            };
        }

        const requestedScopes = (input.AllowedScopes && input.AllowedScopes.length > 0)
            ? input.AllowedScopes.map((s) => s.trim()).filter((s) => s.length > 0)
            : ['public:read', 'public:submit'];
        if (requestedScopes.length === 0 || requestedScopes.some((s) => FORBIDDEN_PUBLIC_SCOPES.has(s.toLowerCase()))) {
            return {
                Success: false,
                Error: 'Requested public session scopes contain forbidden or empty scope entries.',
            };
        }

        const rawTtl = input.TtlSeconds ?? Endpoint.Configuration.SessionTokenTTLSeconds ?? DEFAULT_PUBLIC_SESSION_TTL_SECONDS;
        const clampedTtl = Math.max(1, Math.min(MAX_PUBLIC_SESSION_TTL_SECONDS, Math.floor(rawTtl)));
        const nowSeconds = Math.floor(input.NowSeconds ?? Date.now() / 1000);
        const sessionId = GenerateSessionId();
        const applicationId = input.ApplicationId?.trim() || this.defaultApplicationId;

        const scopeEntry: MagicLinkScopeEntry = {
            inviteId: Endpoint.ID,
            appId: applicationId,
            role: roleName,
            resourceType: Endpoint.ResourceType,
            resourceId: Endpoint.ResourceRecordID,
        };

        const claims: PublicSessionClaims = {
            iss: this.issuer,
            aud: this.audience,
            sub: `public-edge|${Endpoint.PublicKey}|${sessionId}`,
            iat: nowSeconds,
            exp: nowSeconds + clampedTtl,
            email: this.anonymousEmail,
            mj_public_session: true,
            mj_magic_link: true,
            mj_anon: true,
            mj_sid: sessionId,
            mj_endpoint_key: Endpoint.PublicKey,
            mj_resource_type: Endpoint.ResourceType,
            mj_resource_entity_id: Endpoint.ResourceEntityID,
            mj_resource_id: Endpoint.ResourceRecordID,
            mj_allowed_scopes: [...new Set(requestedScopes)],
            mj_role: roleName,
            mj_app_id: applicationId,
            mj_scopes: [scopeEntry],
            mj_visitor_key: input.VisitorKey?.trim() || undefined,
        };

        const token = this.signClaims(claims);
        return {
            Success: true,
            Token: token,
            SessionId: sessionId,
            ExpiresAtIso: new Date(claims.exp * 1000).toISOString(),
            Claims: claims,
        };
    }

    /**
     * Verifies a public-edge session JWT, enforcing RS256 signature, issuer, audience,
     * expiration, mandatory scope/anonymous markers, and optional endpoint/resource/scope constraints.
     */
    public VerifyPublicSession(
        token: string | null | undefined,
        options?: VerifyPublicSessionOptions,
    ): PublicSessionClaims | null {
        if (typeof token !== 'string' || !token.trim()) {
            return null;
        }
        try {
            const decoded = this.verifyJwt(token.trim());
            if (!decoded || typeof decoded !== 'object') {
                return null;
            }
            const claims = decoded as Partial<PublicSessionClaims>;
            if (
                claims.mj_public_session !== true ||
                claims.mj_magic_link !== true ||
                claims.mj_anon !== true ||
                typeof claims.mj_sid !== 'string' ||
                claims.mj_sid.trim().length === 0 ||
                typeof claims.mj_endpoint_key !== 'string' ||
                claims.mj_endpoint_key.trim().length === 0 ||
                typeof claims.mj_resource_id !== 'string' ||
                claims.mj_resource_id.trim().length === 0 ||
                typeof claims.mj_role !== 'string' ||
                !this.IsAllowedPublicRole(claims.mj_role) ||
                !Array.isArray(claims.mj_allowed_scopes) ||
                claims.mj_allowed_scopes.length === 0 ||
                claims.mj_allowed_scopes.some((s) => typeof s !== 'string' || FORBIDDEN_PUBLIC_SCOPES.has(s.trim().toLowerCase()))
            ) {
                return null;
            }

            if (options?.ExpectedEndpointKey && claims.mj_endpoint_key !== options.ExpectedEndpointKey) {
                return null;
            }
            if (options?.ExpectedResourceId && !UUIDsEqual(claims.mj_resource_id, options.ExpectedResourceId)) {
                return null;
            }
            if (options?.RequiredScope && !claims.mj_allowed_scopes.includes(options.RequiredScope)) {
                return null;
            }

            return claims as PublicSessionClaims;
        } catch {
            return null;
        }
    }

    /**
     * Resolves a fresh, scope-confined `UserInfo` backed strictly by the shared `Anonymous`
     * principal (`PUBLIC_ANONYMOUS_USER_ID`). Returns `null` if the Anonymous principal is not
     * present — NEVER falls back to `SystemUser` or any privileged account.
     */
    public ResolveScopedPrincipal(
        claims: PublicSessionClaims,
        options?: ResolveScopedPrincipalOptions,
    ): UserInfo | null {
        if (!claims.mj_public_session || !claims.mj_anon || !claims.mj_sid?.trim()) {
            return null;
        }

        const users = options?.Users ?? UserCache.Instance?.Users ?? [];
        const anonBase = users.find((u) => UUIDsEqual(u.ID, PUBLIC_ANONYMOUS_USER_ID));
        if (!anonBase) {
            // Fail closed: never substitute SystemUser or any Owner when Anonymous is missing
            return null;
        }

        AssertNonSystemPublicPrincipal(anonBase);

        const roleName = claims.mj_role?.trim();
        if (!roleName || !this.IsAllowedPublicRole(roleName)) {
            return null;
        }

        const md = options?.Provider ?? Metadata.Provider; // global-provider-ok: pre-auth fallback when caller supplies no per-request provider
        const roles = options?.Roles ?? md?.Roles ?? [];
        const matchedRole = this.resolveAllowedRoleRecord(roleName, roles, options?.FallbackRoleName ?? this.fallbackRoleName);
        if (!matchedRole) {
            // Fail closed when the requested role (and optional safe fallback role) cannot be resolved in metadata
            return null;
        }

        const synthesizedRoles = [{ UserID: anonBase.ID, RoleID: matchedRole.ID, Role: matchedRole.Name }];

        const scopedUser = new UserInfo(md, {
            ...anonBase,
            _UserRoles: undefined,
            UserRoles: synthesizedRoles,
        });
        scopedUser.IsMagicLinkAnonymous = true;
        scopedUser.AnonymousVisitorID = claims.mj_sid;
        scopedUser.MagicLinkScope = {
            ResourceID: claims.mj_resource_id,
            ResourceType: claims.mj_resource_type,
        };

        AssertNonSystemPublicPrincipal(scopedUser);
        return scopedUser;
    }

    private resolveAllowedRoleRecord(
        requestedRoleName: string,
        roles: readonly RoleInfo[],
        fallbackRoleName?: string,
    ): RoleInfo | undefined {
        const direct = roles.find((r) => r.Name?.trim().toLowerCase() === requestedRoleName.toLowerCase());
        if (direct) {
            return direct;
        }
        const trimmedFallback = fallbackRoleName?.trim();
        if (!trimmedFallback || !this.IsAllowedPublicRole(trimmedFallback)) {
            return undefined;
        }
        return roles.find((r) => r.Name?.trim().toLowerCase() === trimmedFallback.toLowerCase());
    }

    private isProductionEnvironment(): boolean {
        return this.env.NODE_ENV?.trim().toLowerCase() === 'production';
    }

    private signClaims(claims: PublicSessionClaims): string {
        if (this.explicitPrivateKeyPem) {
            return jwt.sign(claims, this.explicitPrivateKeyPem, { algorithm: 'RS256' });
        }
        MagicLinkKeyManager.Instance.Initialize(undefined, this.env, {
            requireExplicitKeyInProduction: this.isProductionEnvironment(),
        });
        return MagicLinkKeyManager.Instance.Sign(claims);
    }

    private verifyJwt(token: string): string | jwt.JwtPayload {
        if (this.explicitPublicKey) {
            const publicPem = this.explicitPublicKey.export({ type: 'spki', format: 'pem' }) as string;
            return jwt.verify(token, publicPem, {
                algorithms: ['RS256'],
                issuer: this.issuer,
                audience: this.audience,
            });
        }
        if (!MagicLinkKeyManager.Instance.IsInitialized) {
            throw new Error('MagicLinkKeyManager not initialized');
        }
        if (this.isProductionEnvironment() && MagicLinkKeyManager.Instance.IsEphemeral) {
            throw new Error('Refusing to verify public session token against an ephemeral RSA key in production.');
        }
        const jwks = MagicLinkKeyManager.Instance.GetJWKS();
        if (!jwks.keys.length) {
            throw new Error('No JWKS key available');
        }
        // Delegate signature + standard claim verification through MagicLinkKeyManager
        const verified = MagicLinkKeyManager.Instance.VerifySessionToken(token, {
            issuer: this.issuer,
            audience: this.audience,
        });
        if (!verified) {
            throw new Error('Invalid token');
        }
        return verified as object as jwt.JwtPayload;
    }
}
