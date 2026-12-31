/**
 * @fileoverview Central Remote Operation governance policy evaluation, error redaction, input
 * sanitization, concurrency/rate-limit enforcement, and pluggable governance hook registry.
 *
 * Implements the `EffectivePolicy = Code Floor ∩ Release Metadata ∩ Operator Override` model so
 * metadata syncs can never widen beyond code declarations and operator emergency overrides
 * (kill-switch, exposure demotion, rate-limit tightening) always take precedence.
 *
 * @module @memberjunction/core
 */

import { BaseSingleton } from '@memberjunction/global';
import { ContainsExecutedSQL, StripExecutedSQL, UnwrapSQLExecutionError } from './constraintErrorRedaction';
import { LogError } from './logging';
import type {
    IMetadataProvider,
    RemoteOpAuditLevel,
    RemoteOpChannel,
    RemoteOpExposureTier,
    RemoteOpInvokeMode,
    RemoteOpInvokeOptions,
    RemoteOpPrincipalClass,
    RemoteOpScopeAuthorizer,
    RemoteOpSideEffectClass,
} from './interfaces';
import type { UserInfo } from './securityInfo';

/** Default request payload byte ceiling for external channels when an operation omits `MaxInputBytes`. */
export const DEFAULT_EXTERNAL_MAX_INPUT_BYTES = 65_536; // ResourceGuard: 64 KiB safe payload cap for external surfaces

/** Fail-closed default API-key scope required when an operation does not declare `RequiredScope`. */
export const DEFAULT_FALLBACK_API_KEY_SCOPE = 'remoteop:execute';

/** Sliding rate-limit window duration in milliseconds for `MaxCallsPerMinute` enforcement. */
export const REMOTE_OP_RATE_LIMIT_WINDOW_MS = 60_000; // ProtocolLimit: 60-second window matching MaxCallsPerMinute

/** Maximum in-memory rate-limit buckets tracked by the fallback in-process limiter. */
const FALLBACK_RATE_LIMIT_MAX_BUCKETS = 10_000; // ResourceGuard: bounds fallback in-memory rate-limit table under key rotation

/** Maximum nesting depth allowed when sanitizing parsed JSON input payloads. */
const MAX_INPUT_SANITIZE_DEPTH = 64; // ProtocolLimit: bounds recursive JSON object traversal against stack exhaustion

/**
 * Canonical machine-readable result codes returned by Remote Operation governance and dispatch.
 * Shared across the central dispatcher and transport layers (GraphQL, REST) to guarantee
 * consistent status mapping.
 */
export const REMOTE_OP_RESULT_CODES = {
    OK: 'OK',
    UNAUTHENTICATED: 'UNAUTHENTICATED',
    NO_USER: 'NO_USER',
    FORBIDDEN: 'FORBIDDEN',
    FORBIDDEN_EXTERNAL_SURFACE: 'FORBIDDEN_EXTERNAL_SURFACE',
    FORBIDDEN_PRINCIPAL_CLASS: 'FORBIDDEN_PRINCIPAL_CLASS',
    SCOPE_DENIED: 'SCOPE_DENIED',
    AUTHORIZATION_DENIED: 'AUTHORIZATION_DENIED',
    UNKNOWN_OPERATION: 'UNKNOWN_OPERATION',
    NOT_FOUND: 'NOT_FOUND',
    METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
    CONTRACT_MISMATCH: 'CONTRACT_MISMATCH',
    INPUT_TOO_LARGE: 'INPUT_TOO_LARGE',
    RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
    MAX_CONCURRENCY_EXCEEDED: 'MAX_CONCURRENCY_EXCEEDED',
    OPERATION_DISABLED: 'OPERATION_DISABLED',
    OPERATION_NOT_APPROVED: 'OPERATION_NOT_APPROVED',
    OPERATION_UNAVAILABLE: 'OPERATION_UNAVAILABLE',
    SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
    TIMEOUT: 'TIMEOUT',
    INVALID_INPUT: 'INVALID_INPUT',
    INVALID_INPUT_JSON: 'INVALID_INPUT_JSON',
    INVALID_INVOKE_MODE: 'INVALID_INVOKE_MODE',
    INVALID_OPERATION_KEY: 'INVALID_OPERATION_KEY',
    EXECUTION_ERROR: 'EXECUTION_ERROR',
    INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

/**
 * Valid wire values accepted for `invokeMode`.
 * Includes legacy synchronous aliases (`'sync'` / `'Sync'`) sent by existing GraphQL callers,
 * which normalize to `'attached'` inside {@link NormalizeRemoteOpInvokeMode}.
 */
const VALID_INVOKE_MODES: ReadonlySet<string> = new Set([
    'attached',
    'detached',
    'sync',
    'Sync',
]);

/** Per-provider opaque token map so providers without stable deployment connection metadata never collide across workers. */
const PROVIDER_INSTANCE_TOKENS = new WeakMap<object, string>();

/** Optional connection-info shape exposed by database providers. */
interface ProviderConnectionShape {
    InstanceConnectionString?: string;
    ConfigData?: {
        ConnectionString?: string;
        ProviderKey?: string;
        TenantID?: string;
        Server?: string;
        Host?: string;
        Port?: number | string;
        DatabaseName?: string;
        Database?: string;
    };
}

/** Optional host hook returning a stable deployment-wide provider key across multi-worker Redis nodes. */
export type RemoteOpProviderIdentityResolver = (provider: IMetadataProvider) => string | null | undefined;

/** Pure-JS deterministic 64-bit hex digest (browser-safe, avoids exposing raw connection credentials in keys). */
function hashNonSensitiveKey(value: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < value.length; i++) {
        const ch = value.charCodeAt(i);
        h1 ^= ch;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= ch + i;
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** Generates a random opaque token safe in both Node and browser runtimes (avoids cross-worker counter collisions in Redis). */
function generateOpaqueInstanceToken(): string {
    const webCrypto = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto : undefined;
    if (webCrypto && typeof webCrypto.randomUUID === 'function') {
        return `inst-${webCrypto.randomUUID()}`;
    }
    const rand = Math.random().toString(36).slice(2, 12);
    return `inst-${Date.now().toString(36)}-${rand}`;
}

/**
 * Returns a stable, non-sensitive provider isolation key for rate-limit and concurrency buckets.
 * - Prefers an exact (case-preserving) digest of the full connection string so case-sensitive
 *   PostgreSQL database names stay distinct across all workers sharing Redis.
 * - Next uses an explicit `(host/server, port, database)` tuple when both host and database are supplied.
 * - Otherwise assigns a random per-instance opaque token via `WeakMap` (never bare `DatabaseName` alone
 *   and never a predictable `inst-1` counter that would collide across independent worker processes).
 */
export function GetProviderIsolationKey(provider: IMetadataProvider | undefined): string {
    if (!provider) {
        return 'default';
    }
    const shaped = provider as unknown as ProviderConnectionShape;
    const rawConn =
        (typeof shaped.InstanceConnectionString === 'string' && shaped.InstanceConnectionString.trim()) ||
        (typeof shaped.ConfigData?.ConnectionString === 'string' && shaped.ConfigData.ConnectionString.trim()) ||
        '';
    if (rawConn.length > 0) {
        // Preserve exact casing: PostgreSQL database names and credentials/params can be case-significant.
        return `conn-${hashNonSensitiveKey(rawConn)}`;
    }
    const cfg = shaped.ConfigData;
    const rawHost =
        (typeof cfg?.Server === 'string' && cfg.Server.trim()) ||
        (typeof cfg?.Host === 'string' && cfg.Host.trim()) ||
        '';
    const rawDb =
        (typeof cfg?.DatabaseName === 'string' && cfg.DatabaseName.trim()) ||
        (typeof cfg?.Database === 'string' && cfg.Database.trim()) ||
        '';
    if (rawHost.length > 0 && rawDb.length > 0) {
        const portPart = cfg?.Port !== undefined && cfg?.Port !== null ? String(cfg.Port).trim() : '';
        return `hostdb-${hashNonSensitiveKey(`${rawHost.toLowerCase()}:${portPart}/${rawDb}`)}`;
    }
    const explicitKey =
        (typeof cfg?.ProviderKey === 'string' && cfg.ProviderKey.trim()) ||
        (typeof cfg?.TenantID === 'string' && cfg.TenantID.trim()) ||
        '';
    if (explicitKey.length > 0) {
        return `prov-${hashNonSensitiveKey(explicitKey)}`;
    }
    const hostResolver = RemoteOperationGovernanceRegistry.Instance.GetProviderIdentityResolver();
    const resolvedHostKey = hostResolver ? hostResolver(provider)?.trim() : '';
    if (resolvedHostKey) {
        return `host-${hashNonSensitiveKey(resolvedHostKey)}`;
    }
    const obj = provider as unknown as object;
    let token = PROVIDER_INSTANCE_TOKENS.get(obj);
    if (!token) {
        token = generateOpaqueInstanceToken();
        PROVIDER_INSTANCE_TOKENS.set(obj, token);
    }
    return token;
}

/** Valid principal class tokens recognized in `AllowedPrincipalClasses`. */
const VALID_PRINCIPAL_CLASSES: ReadonlySet<RemoteOpPrincipalClass> = new Set([
    'UserJWT',
    'APIKey',
    'MagicLink',
    'PublicAnonymous',
    'System',
]);

/** Prototype-pollution property names stripped from deserialized JSON inputs. */
const FORBIDDEN_INPUT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Numeric rank for ExposureTier ordering (lower = stricter / more restricted). */
const EXPOSURE_TIER_RANK: Record<RemoteOpExposureTier, number> = {
    Internal: 0,
    AuthenticatedExternal: 1,
    PublicAnonymous: 2,
};

/** Reverse rank lookup for ExposureTier. */
const EXPOSURE_TIER_BY_RANK: ReadonlyArray<RemoteOpExposureTier> = [
    'Internal',
    'AuthenticatedExternal',
    'PublicAnonymous',
];

/** Numeric rank for SideEffectClass ordering (higher = stricter / higher impact). */
const SIDE_EFFECT_RANK: Record<RemoteOpSideEffectClass, number> = {
    Read: 0,
    Write: 1,
    Admin: 2,
};

/** Reverse rank lookup for SideEffectClass. */
const SIDE_EFFECT_BY_RANK: ReadonlyArray<RemoteOpSideEffectClass> = ['Read', 'Write', 'Admin'];

/** Numeric rank for DefaultAuditLevel ordering (higher = more auditing). */
const AUDIT_LEVEL_RANK: Record<RemoteOpAuditLevel, number> = {
    None: 0,
    Errors: 1,
    Always: 2,
};

/** Reverse rank lookup for DefaultAuditLevel. */
const AUDIT_LEVEL_BY_RANK: ReadonlyArray<RemoteOpAuditLevel> = ['None', 'Errors', 'Always'];

/**
 * Runtime snapshot of a `MJ: Remote Operations` metadata row (decoupled from `@memberjunction/core-entities`
 * so `@memberjunction/core` stays at the base of the package graph).
 */
export interface RemoteOpMetadataSnapshot {
    OperationKey: string;
    Status: 'Active' | 'Disabled' | 'Pending' | string;
    GenerationType: 'AI' | 'Default' | 'Manual' | string;
    CodeApprovalStatus: 'Approved' | 'Pending' | 'Rejected' | string;
    RequiredScope?: string | null;
    RequiresSystemUser?: boolean | null;
    ContractFingerprint?: string | null;
    ExposureTier?: RemoteOpExposureTier | string | null;
    ApplicationID?: string | null;
    AuthorizationID?: string | null;
    AllowedPrincipalClasses?: string | null;
    SideEffectClass?: RemoteOpSideEffectClass | string | null;
    MaxCallsPerMinute?: number | null;
    MaxInputBytes?: number | null;
    DefaultAuditLevel?: RemoteOpAuditLevel | string | null;
    TimeoutMS?: number | null;
    MaxConcurrency?: number | null;
    CacheTTLSeconds?: number | null;
    OperatorExposureOverride?: RemoteOpExposureTier | string | null;
    OperatorIsInvokableOverride?: boolean | null;
    OperatorMaxCallsPerMinuteOverride?: number | null;
}

/**
 * Code-level governance floor declared by a `BaseRemotableOperation` class.
 */
export interface RemoteOpCodeDeclaration {
    OperationKey: string;
    ExposureTier?: RemoteOpExposureTier;
    SideEffectClass?: RemoteOpSideEffectClass;
    RequiredScope?: string;
    RequiresSystemUser?: boolean;
    ApplicationID?: string;
    AuthorizationID?: string;
    AllowedPrincipalClasses?: ReadonlyArray<RemoteOpPrincipalClass>;
    MaxCallsPerMinute?: number;
    MaxInputBytes?: number;
    TimeoutMS?: number;
    MaxConcurrency?: number;
    DefaultAuditLevel?: RemoteOpAuditLevel;
    ContractFingerprint?: string;
}

/**
 * Resolved effective governance policy after intersecting `Code Floor ∩ Release Metadata ∩ Operator Override`.
 */
export interface EffectiveRemoteOpPolicy {
    Invokable: boolean;
    UnavailableResultCode?: string;
    UnavailableReason?: string;
    ExposureTier: RemoteOpExposureTier;
    SideEffectClass: RemoteOpSideEffectClass;
    RequiresSystemUser: boolean;
    RequiredScopes: string[];
    ApplicationID?: string;
    AuthorizationID?: string;
    AllowedPrincipalClasses?: RemoteOpPrincipalClass[];
    MaxCallsPerMinute?: number;
    MaxInputBytes?: number;
    TimeoutMS?: number;
    MaxConcurrency?: number;
    CacheTTLSeconds?: number;
    DefaultAuditLevel: RemoteOpAuditLevel;
    ContractFingerprint?: string;
    HasMetadataRow: boolean;
}

/**
 * Pluggable metadata resolver wired by `RemoteOperationEngineBase` (per-provider).
 */
export interface IRemoteOperationMetadataResolver {
    ResolveMetadata(
        operationKey: string,
        provider: IMetadataProvider,
        user?: UserInfo,
    ): Promise<RemoteOpMetadataSnapshot | undefined>;

    ListMetadata?(
        provider: IMetadataProvider,
        user?: UserInfo,
    ): Promise<RemoteOpMetadataSnapshot[]>;
}

/**
 * Decision returned by a rate limiter check.
 */
export interface RemoteOpRateLimitDecision {
    Allowed: boolean;
    RetryAfterSeconds?: number;
}

/**
 * Pluggable rate limiter wired by server hosts (e.g. Redis-backed sliding window limiter).
 */
export interface IRemoteOperationRateLimiter {
    CheckAndConsume(
        key: string,
        maxCallsPerMinute: number,
        windowMs: number,
    ): Promise<RemoteOpRateLimitDecision>;
}

/**
 * Structured audit event emitted after a governed Remote Operation invocation settles.
 */
export interface RemoteOpAuditEvent {
    OperationKey: string;
    Channel: RemoteOpChannel;
    PrincipalClass: RemoteOpPrincipalClass;
    UserID?: string;
    Success: boolean;
    ResultCode: string;
    ErrorMessage?: string;
    DurationMs: number;
    ClientIp?: string;
    SessionId?: string;
    ApiKeyHash?: string;
    Endpoint?: string;
    HttpMethod?: string;
}

/**
 * Pluggable audit sink wired by server hosts to persist `MJ: Audit Logs` rows.
 */
export interface IRemoteOperationAuditSink {
    RecordAuditEvent(event: RemoteOpAuditEvent, provider: IMetadataProvider): Promise<void>;
}

/**
 * Structured error whose message is explicitly safe to return to callers on external channels.
 * Subclasses `Error` directly so `@memberjunction/core` has no circular dependency between
 * `baseRemotableOperation.ts` and `remoteOperationGovernance.ts`.
 */
export class PublicRemoteOperationError extends Error {
    public readonly ResultCode: string;
    public readonly HttpStatus?: number;
    public readonly IsPublicSafe = true as const;

    constructor(resultCode: string, message: string, httpStatus?: number) {
        super(message);
        this.name = 'PublicRemoteOperationError';
        this.ResultCode = resultCode;
        this.HttpStatus = httpStatus;
    }
}

/** Returns true when `channel` is an external-facing wire channel. */
export function IsExternalRemoteOpChannel(channel: RemoteOpChannel | undefined): boolean {
    return channel === 'ExternalGraphQL' || channel === 'ExternalREST';
}

/**
 * Returns true when `mode` is omitted (`undefined`) or a recognized wire invokeMode
 * (`'attached' | 'detached'` or legacy synchronous alias `'sync' | 'Sync'`).
 */
export function IsValidRemoteOpInvokeMode(mode: string | undefined): boolean {
    if (mode === undefined) {
        return true;
    }
    return VALID_INVOKE_MODES.has(mode);
}

/**
 * Normalizes a validated wire `invokeMode` into canonical `RemoteOpInvokeMode`
 * (`'sync'` / `'Sync'` -> `'attached'`). Returns `undefined` when omitted.
 */
export function NormalizeRemoteOpInvokeMode(mode: string | undefined): RemoteOpInvokeMode | undefined {
    if (mode === undefined) {
        return undefined;
    }
    if (mode === 'sync' || mode === 'Sync') {
        return 'attached';
    }
    return mode as RemoteOpInvokeMode;
}

/** Parses a comma-delimited `AllowedPrincipalClasses` string into validated principal classes. */
export function ParseAllowedPrincipalClasses(raw: string | null | undefined): RemoteOpPrincipalClass[] | undefined {
    if (!raw || raw.trim().length === 0) {
        return undefined;
    }
    const parsed: RemoteOpPrincipalClass[] = [];
    for (const token of raw.split(',')) {
        const trimmed = token.trim() as RemoteOpPrincipalClass;
        if (VALID_PRINCIPAL_CLASSES.has(trimmed) && !parsed.includes(trimmed)) {
            parsed.push(trimmed);
        }
    }
    return parsed;
}

/** Normalizes a candidate ExposureTier string, failing closed to `'Internal'`. */
function normalizeExposureTier(value: string | null | undefined): RemoteOpExposureTier {
    if (value === 'PublicAnonymous' || value === 'AuthenticatedExternal' || value === 'Internal') {
        return value;
    }
    return 'Internal';
}

/** Normalizes a candidate SideEffectClass string, failing closed to `'Write'`. */
function normalizeSideEffectClass(value: string | null | undefined): RemoteOpSideEffectClass {
    if (value === 'Read' || value === 'Write' || value === 'Admin') {
        return value;
    }
    return 'Write';
}

/** Normalizes a candidate DefaultAuditLevel string, defaulting to `'Errors'`. */
function normalizeAuditLevel(value: string | null | undefined): RemoteOpAuditLevel {
    if (value === 'None' || value === 'Errors' || value === 'Always') {
        return value;
    }
    return 'Errors';
}

/** Returns the smallest positive integer among candidates, or undefined if none are positive. */
function minPositiveInt(values: ReadonlyArray<number | null | undefined>): number | undefined {
    let min: number | undefined;
    for (const v of values) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
            const floored = Math.floor(v);
            if (floored > 0 && (min === undefined || floored < min)) {
                min = floored;
            }
        }
    }
    return min;
}

/** Intersects two optional principal class lists (narrowest set wins). */
function intersectPrincipalClasses(
    codeClasses: ReadonlyArray<RemoteOpPrincipalClass> | undefined,
    metaClasses: ReadonlyArray<RemoteOpPrincipalClass> | undefined,
): RemoteOpPrincipalClass[] | undefined {
    if (codeClasses && metaClasses) {
        const metaSet = new Set(metaClasses);
        return codeClasses.filter((c) => metaSet.has(c));
    }
    if (codeClasses) {
        return [...codeClasses];
    }
    if (metaClasses) {
        return [...metaClasses];
    }
    return undefined;
}

/**
 * Single shared invokability predicate evaluated from metadata + operator kill-switch.
 * Used identically by both `ComputeEffectiveRemoteOpPolicy` and `RemoteOperationEngineBase` so
 * discovery and dispatch can never disagree on disabled or unapproved `AI`/`Default` operations.
 * Operator kill-switch (`OperatorIsInvokableOverride === false`) always denies, and can never
 * re-enable a non-Active or unapproved generated operation.
 */
export function EvaluateRemoteOpInvokability(
    operationKey: string,
    metadataRow: RemoteOpMetadataSnapshot | undefined,
): Pick<EffectiveRemoteOpPolicy, 'Invokable' | 'UnavailableResultCode' | 'UnavailableReason'> {
    if (!metadataRow) {
        return { Invokable: true };
    }
    if (metadataRow.OperatorIsInvokableOverride === false) {
        return {
            Invokable: false,
            UnavailableResultCode: REMOTE_OP_RESULT_CODES.OPERATION_DISABLED,
            UnavailableReason: `Remote operation '${operationKey}' is disabled by operator override`,
        };
    }
    if (metadataRow.Status !== 'Active') {
        return {
            Invokable: false,
            UnavailableResultCode: REMOTE_OP_RESULT_CODES.OPERATION_DISABLED,
            UnavailableReason: `Remote operation '${operationKey}' is not active (Status='${metadataRow.Status}')`,
        };
    }
    if (
        (metadataRow.GenerationType === 'AI' || metadataRow.GenerationType === 'Default') &&
        metadataRow.CodeApprovalStatus !== 'Approved'
    ) {
        return {
            Invokable: false,
            UnavailableResultCode: REMOTE_OP_RESULT_CODES.OPERATION_NOT_APPROVED,
            UnavailableReason: `Remote operation '${operationKey}' has unapproved generated code (CodeApprovalStatus='${metadataRow.CodeApprovalStatus}')`,
        };
    }
    return { Invokable: true };
}

/**
 * Computes `EffectivePolicy = Code Floor ∩ Release Metadata ∩ Operator Override`.
 *
 * Security invariants guaranteed by construction:
 * - Neither release metadata nor operator overrides can ever widen `ExposureTier` beyond the Code Floor.
 * - Uncataloged operations (no metadata row) fail closed to `ExposureTier = 'Internal'`.
 * - `OperatorExposureOverride` can only demote (narrow) `ExposureTier`.
 * - `OperatorIsInvokableOverride = false` always disables invocation regardless of `Status`.
 * - `OperatorMaxCallsPerMinuteOverride` can only tighten (lower) `MaxCallsPerMinute`.
 * - `RequiresSystemUser` forces `ExposureTier = 'Internal'`.
 * - `SideEffectClass = 'Admin'` is never permitted on `PublicAnonymous`.
 */
export function ComputeEffectiveRemoteOpPolicy(
    codeDecl: RemoteOpCodeDeclaration,
    metadataRow: RemoteOpMetadataSnapshot | undefined,
): EffectiveRemoteOpPolicy {
    const invokability = EvaluateRemoteOpInvokability(codeDecl.OperationKey, metadataRow);
    const requiresSystemUser = Boolean(codeDecl.RequiresSystemUser || metadataRow?.RequiresSystemUser);

    const codeSideEffect = normalizeSideEffectClass(codeDecl.SideEffectClass);
    const metaSideEffect = metadataRow?.SideEffectClass ? normalizeSideEffectClass(metadataRow.SideEffectClass) : codeSideEffect;
    const effectiveSideEffect = SIDE_EFFECT_BY_RANK[Math.max(SIDE_EFFECT_RANK[codeSideEffect], SIDE_EFFECT_RANK[metaSideEffect])];

    const codeTier = normalizeExposureTier(codeDecl.ExposureTier);
    // Uncataloged (code-only) ops fail closed to 'Internal' at the metadata layer so they can never be exposed externally.
    const metaTier = metadataRow ? normalizeExposureTier(metadataRow.ExposureTier) : 'Internal';
    const operatorTier = metadataRow?.OperatorExposureOverride
        ? normalizeExposureTier(metadataRow.OperatorExposureOverride)
        : undefined;

    let effectiveTierRank = Math.min(EXPOSURE_TIER_RANK[codeTier], EXPOSURE_TIER_RANK[metaTier]);
    if (operatorTier !== undefined) {
        effectiveTierRank = Math.min(effectiveTierRank, EXPOSURE_TIER_RANK[operatorTier]);
    }
    if (requiresSystemUser) {
        effectiveTierRank = EXPOSURE_TIER_RANK.Internal;
    }
    if (effectiveSideEffect === 'Admin' && effectiveTierRank === EXPOSURE_TIER_RANK.PublicAnonymous) {
        effectiveTierRank = EXPOSURE_TIER_RANK.Internal;
    }
    const effectiveTier = EXPOSURE_TIER_BY_RANK[effectiveTierRank];

    const codeAudit = normalizeAuditLevel(codeDecl.DefaultAuditLevel);
    const metaAudit = metadataRow?.DefaultAuditLevel ? normalizeAuditLevel(metadataRow.DefaultAuditLevel) : codeAudit;
    const effectiveAudit = AUDIT_LEVEL_BY_RANK[Math.max(AUDIT_LEVEL_RANK[codeAudit], AUDIT_LEVEL_RANK[metaAudit])];

    const requiredScopes: string[] = [];
    const addScope = (s: string | null | undefined): void => {
        const trimmed = s?.trim();
        if (trimmed && !requiredScopes.includes(trimmed)) {
            requiredScopes.push(trimmed);
        }
    };
    addScope(codeDecl.RequiredScope);
    addScope(metadataRow?.RequiredScope);

    const metaPrincipals = ParseAllowedPrincipalClasses(metadataRow?.AllowedPrincipalClasses);
    const allowedPrincipals = intersectPrincipalClasses(codeDecl.AllowedPrincipalClasses, metaPrincipals);

    return {
        ...invokability,
        ExposureTier: effectiveTier,
        SideEffectClass: effectiveSideEffect,
        RequiresSystemUser: requiresSystemUser,
        RequiredScopes: requiredScopes,
        ApplicationID: metadataRow?.ApplicationID?.trim() || codeDecl.ApplicationID?.trim() || undefined,
        AuthorizationID: metadataRow?.AuthorizationID?.trim() || codeDecl.AuthorizationID?.trim() || undefined,
        AllowedPrincipalClasses: allowedPrincipals,
        MaxCallsPerMinute: minPositiveInt([
            codeDecl.MaxCallsPerMinute,
            metadataRow?.MaxCallsPerMinute,
            metadataRow?.OperatorMaxCallsPerMinuteOverride,
        ]),
        MaxInputBytes: minPositiveInt([codeDecl.MaxInputBytes, metadataRow?.MaxInputBytes]),
        TimeoutMS: minPositiveInt([codeDecl.TimeoutMS, metadataRow?.TimeoutMS]),
        MaxConcurrency: minPositiveInt([codeDecl.MaxConcurrency, metadataRow?.MaxConcurrency]),
        CacheTTLSeconds: minPositiveInt([metadataRow?.CacheTTLSeconds]),
        DefaultAuditLevel: effectiveAudit,
        ContractFingerprint: codeDecl.ContractFingerprint?.trim() || metadataRow?.ContractFingerprint?.trim() || undefined,
        HasMetadataRow: Boolean(metadataRow),
    };
}

/**
 * Resolves the caller's principal class from dispatch options and acting `UserInfo`.
 */
export function ResolveRemoteOpPrincipalClass(
    options: RemoteOpInvokeOptions | undefined,
    user: UserInfo | undefined,
): RemoteOpPrincipalClass {
    if (options?.AuthMethod) {
        return options.AuthMethod;
    }
    if (user?.AuthMethod) {
        return user.AuthMethod;
    }
    if (options?.IsSystemUser) {
        return 'System';
    }
    if (options?.apiKeyHash) {
        return 'APIKey';
    }
    if (!user || user.IsMagicLinkAnonymous) {
        return 'PublicAnonymous';
    }
    if (user.MagicLinkScope?.ResourceID || user.MagicLinkScope?.ResourceType) {
        return 'MagicLink';
    }
    return 'UserJWT';
}

/**
 * Strips prototype-pollution keys (`__proto__`, `constructor`, `prototype`) from plain JSON
 * objects/arrays while preserving primitives and Date/typed values safely.
 */
export function SanitizeRemoteOpInput<T>(value: T, depth = 0): T {
    if (depth > MAX_INPUT_SANITIZE_DEPTH) {
        throw new PublicRemoteOperationError('INVALID_INPUT', 'Input payload exceeds maximum allowed nesting depth.', 400);
    }
    if (value === null || value === undefined || typeof value !== 'object') {
        return value;
    }
    if (value instanceof Date || value instanceof RegExp) {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => SanitizeRemoteOpInput(item, depth + 1)) as unknown as T;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
        return value;
    }
    const entries: Array<[string, unknown]> = [];
    for (const key of Object.keys(value as Record<string, unknown>)) {
        if (FORBIDDEN_INPUT_KEYS.has(key)) {
            continue;
        }
        entries.push([key, SanitizeRemoteOpInput((value as Record<string, unknown>)[key], depth + 1)]);
    }
    return Object.fromEntries(entries) as T;
}

/**
 * Removes executed SQL statements, bind parameters, and stack frames from an operation error
 * message before returning it over GraphQL, REST, or in-process `RemoteOpResult.ErrorMessage`.
 */
/**
 * Strictly linear-time (disjoint character classes, zero overlapping quantifiers) pattern detecting
 * raw SQL statements or DB driver diagnostics that must never leak to callers.
 */
const RAW_SQL_OR_DRIVER_LEAK_SIMPLE_PATTERN =
    /(?:\bINSERT[ \t\r\n]+INTO\b|\bUPDATE[ \t\r\n]+[\w\[\]".]+[ \t\r\n]+SET\b|\bDELETE[ \t\r\n]+FROM\b|\bEXEC(?:UTE)?[ \t\r\n]+(?:[\w\[\]"]+\.)?[\["]?sp[A-Z]|\b(?:MSSQL|TDS|ECONNREFUSED|PG::|SQLSTATE|SqlException|Invalid column name|Invalid object name|ORA-\d+)\b)/i;

/** Linear-time stack-frame stripper (avoids polynomial regex backtracking on repeated newlines). */
function stripEmbeddedStackFrames(text: string): string {
    const lines = text.split('\n');
    const kept: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
        const trimmedStart = line.trimStart();
        if (i > 0 && trimmedStart.length < line.length && (trimmedStart.startsWith('at ') || trimmedStart.startsWith('at\t'))) {
            break;
        }
        kept.push(line);
    }
    return kept.join('\n').trim();
}

/** Linear-time detector for raw SQL statements (including multi-line SELECT ... FROM) and driver leaks. */
function containsRawSqlOrDriverLeak(text: string): boolean {
    const selectIdx = text.search(/\bSELECT[ \t\r\n]/i);
    if (selectIdx >= 0 && /[ \t\r\n]FROM\b/i.test(text.slice(selectIdx + 6))) {
        return true;
    }
    return RAW_SQL_OR_DRIVER_LEAK_SIMPLE_PATTERN.test(text);
}

export function RedactRemoteOperationErrorMessage(error: unknown, isExternalChannel = false): string {
    const rawMessage = error instanceof Error ? error.message : String(error ?? 'Operation failed');
    const isExplicitPublicError = error instanceof PublicRemoteOperationError;
    if (isExplicitPublicError) {
        return rawMessage.trim() || 'Operation failed.';
    }

    const hadExecutedSQL = ContainsExecutedSQL(rawMessage);
    let cleaned = hadExecutedSQL ? UnwrapSQLExecutionError(StripExecutedSQL(rawMessage)) : rawMessage;

    // Strip embedded stack trace lines (`\n    at ...`) in linear time so filesystem paths never leak.
    cleaned = stripEmbeddedStackFrames(cleaned);

    if (hadExecutedSQL || containsRawSqlOrDriverLeak(cleaned)) {
        return 'Operation failed due to an internal error.';
    }

    if (isExternalChannel && !(error instanceof Error && error.name === 'RemoteOperationError')) {
        if (/\b(?:ENOENT|EACCES|EPERM|TypeError|ReferenceError|RangeError|SyntaxError)\b/.test(cleaned)) {
            return 'Operation failed due to an internal error.';
        }
    }

    return cleaned.trim() || 'Operation failed.';
}

/**
 * Fallback in-memory sliding-window rate limiter used when no distributed (Redis) rate limiter
 * has been registered by the host.
 */
class FallbackInMemoryRateLimiter implements IRemoteOperationRateLimiter {
    private readonly buckets = new Map<string, number[]>();

    public async CheckAndConsume(
        key: string,
        maxCallsPerMinute: number,
        windowMs: number,
    ): Promise<RemoteOpRateLimitDecision> {
        const now = Date.now();
        const cutoff = now - windowMs;
        const existing = this.buckets.get(key) ?? [];
        const active = existing.filter((ts) => ts > cutoff);

        if (active.length >= maxCallsPerMinute) {
            const oldest = active[0] ?? now;
            const retryMs = Math.max(1_000, oldest + windowMs - now);
            this.buckets.set(key, active);
            return { Allowed: false, RetryAfterSeconds: Math.ceil(retryMs / 1_000) };
        }

        active.push(now);
        if (!this.buckets.has(key) && this.buckets.size >= FALLBACK_RATE_LIMIT_MAX_BUCKETS) {
            const firstKey = this.buckets.keys().next().value;
            if (firstKey !== undefined) {
                this.buckets.delete(firstKey);
            }
        }
        this.buckets.set(key, active);
        return { Allowed: true };
    }

    public Clear(): void {
        this.buckets.clear();
    }
}

/**
 * Process-wide registry of Remote Operation governance hooks (metadata resolver, API-key scope
 * authorizer, distributed rate limiter, audit sink) and in-flight concurrency tracking.
 */
export class RemoteOperationGovernanceRegistry extends BaseSingleton<RemoteOperationGovernanceRegistry> {
    private metadataResolver: IRemoteOperationMetadataResolver | null = null;
    private scopeAuthorizer: RemoteOpScopeAuthorizer | null = null;
    private rateLimiter: IRemoteOperationRateLimiter | null = null;
    private auditSink: IRemoteOperationAuditSink | null = null;
    private providerIdentityResolver: RemoteOpProviderIdentityResolver | null = null;
    private readonly fallbackRateLimiter = new FallbackInMemoryRateLimiter();
    private readonly inFlightCounts = new Map<string, number>();

    public constructor() {
        super();
    }

    public static get Instance(): RemoteOperationGovernanceRegistry {
        return RemoteOperationGovernanceRegistry.getInstance<RemoteOperationGovernanceRegistry>();
    }

    public RegisterMetadataResolver(resolver: IRemoteOperationMetadataResolver | null): void {
        this.metadataResolver = resolver;
    }

    public GetMetadataResolver(): IRemoteOperationMetadataResolver | null {
        return this.metadataResolver;
    }

    public RegisterScopeAuthorizer(authorizer: RemoteOpScopeAuthorizer | null): void {
        this.scopeAuthorizer = authorizer;
    }

    public GetScopeAuthorizer(): RemoteOpScopeAuthorizer | null {
        return this.scopeAuthorizer;
    }

    public RegisterRateLimiter(limiter: IRemoteOperationRateLimiter | null): void {
        this.rateLimiter = limiter;
    }

    public GetRateLimiter(): IRemoteOperationRateLimiter {
        return this.rateLimiter ?? this.fallbackRateLimiter;
    }

    public RegisterAuditSink(sink: IRemoteOperationAuditSink | null): void {
        this.auditSink = sink;
    }

    public GetAuditSink(): IRemoteOperationAuditSink | null {
        return this.auditSink;
    }

    public RegisterProviderIdentityResolver(resolver: RemoteOpProviderIdentityResolver | null): void {
        this.providerIdentityResolver = resolver;
    }

    public GetProviderIdentityResolver(): RemoteOpProviderIdentityResolver | null {
        return this.providerIdentityResolver;
    }

    /**
     * Acquires a concurrency slot for `(scopeKey, operationKey)` bounded by `maxConcurrency`.
     * Returns a deterministic release callback (must be called in `finally`), or `null` if at cap.
     */
    public AcquireConcurrencySlot(
        scopeKey: string,
        operationKey: string,
        maxConcurrency: number,
    ): (() => void) | null {
        const mapKey = `${scopeKey}::${operationKey.trim().toLowerCase()}`;
        const current = this.inFlightCounts.get(mapKey) ?? 0;
        if (current >= maxConcurrency) {
            return null;
        }
        this.inFlightCounts.set(mapKey, current + 1);
        let released = false;
        return () => {
            if (released) {
                return;
            }
            released = true;
            const remaining = (this.inFlightCounts.get(mapKey) ?? 1) - 1;
            if (remaining <= 0) {
                this.inFlightCounts.delete(mapKey);
            } else {
                this.inFlightCounts.set(mapKey, remaining);
            }
        };
    }

    /** Emits an audit event via the registered sink (best-effort; never throws). */
    public async EmitAuditEvent(event: RemoteOpAuditEvent, provider: IMetadataProvider): Promise<void> {
        if (!this.auditSink) {
            return;
        }
        try {
            await this.auditSink.RecordAuditEvent(event, provider);
        } catch (err) {
            LogError(`[RemoteOperationGovernance] Failed to emit audit event for '${event.OperationKey}': ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** Resets in-memory rate-limit and concurrency counters (intended for unit tests). */
    public ResetRuntimeCounters(): void {
        this.fallbackRateLimiter.Clear();
        this.inFlightCounts.clear();
    }
}
