import { BaseSingleton, IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import type { UserInfo } from './securityInfo';
import { WellKnownUserSource } from './wellKnownUserSource';

/**
 * Rollout mode for native database Row-Level Security enforcement.
 * - `'off'` (default): no session identity stamping or native enforcement active.
 * - `'sensitive'`: enabled for sensitive entity families (Conversations, Comments, AI Runs, etc.).
 * - `'all'`: enabled framework-wide once parity verification passes for every filter.
 */
export type RLSEnforcementMode = 'off' | 'sensitive' | 'all';

/**
 * Origin of the identity stamped into a database session for native RLS evaluation.
 */
export type RLSSessionStampSource =
    | 'explicit'
    | 'ambient-request'
    | 'system-fallback'
    | 'unstamped';

/**
 * Canonical session-variable key names shared by SQL Server (`SESSION_CONTEXT`)
 * and PostgreSQL (`current_setting(..., true)`).
 */
export const RLS_SESSION_KEYS = Object.freeze({
    UserID: 'mj.user_id',
    RoleIDs: 'mj.role_ids',
    UserEmail: 'mj.user_email',
    ScopeResourceID: 'mj.scope_resource_id',
    ScopeResourceType: 'mj.scope_resource_type',
    ActingOrganizationID: 'mj.acting_organization_id',
    ActingPersonID: 'mj.acting_person_id',
    ActingScopeID: 'mj.acting_scope_id',
} as const);

export type RLSSessionKeyName = (typeof RLS_SESSION_KEYS)[keyof typeof RLS_SESSION_KEYS];

/**
 * Internal mode for provider/DDL/transaction-control bypass of normal user RLS stamping.
 * Carried via a private symbol rather than a public property on `ExecuteSQLOptions` so
 * untrusted/external callers cannot pass a JSON skip flag.
 *
 * - `'clear-only'`: wipes all 8 `mj.*` keys to fail-closed empty without firing missed-path telemetry.
 * - `'ddl-or-non-tx'`: skips stamping strictly for SQL Server batch-first DDL or PostgreSQL
 *   non-transactional DDL (`VACUUM`, `CREATE INDEX CONCURRENTLY`, etc.); on SQL Server any
 *   non-DDL statement marked with this mode STILL wipes all 8 `SESSION_CONTEXT` keys!
 * - `'tx-control'`: skips stamping strictly for savepoint/transaction control statements
 *   (`SAVEPOINT`, `RELEASE SAVEPOINT`, `ROLLBACK TO SAVEPOINT`, `SAVE TRANSACTION`, `ROLLBACK TRANSACTION`).
 */
export type InternalRLSSkipMode = 'clear-only' | 'ddl-or-non-tx' | 'tx-control';

const INTERNAL_SKIP_RLS_STAMP_SYMBOL = Symbol.for('__MJ_INTERNAL_SKIP_RLS_SESSION_STAMP__');

/**
 * Marks an options object for internal provider/DDL/transaction-control RLS-stamping bypass.
 * Uses a Symbol property rather than a public `ExecuteSQLOptions` field.
 */
export function MarkInternalRLSSessionStampSkip<T extends object>(
    options: T,
    mode: InternalRLSSkipMode = 'ddl-or-non-tx'
): T {
    (options as Record<symbol, InternalRLSSkipMode>)[INTERNAL_SKIP_RLS_STAMP_SYMBOL] = mode;
    return options;
}

/**
 * Reads the internal RLS-stamping skip mode attached via {@link MarkInternalRLSSessionStampSkip},
 * or `null` when not marked.
 */
export function GetInternalRLSSessionStampSkipMode(
    options: object | null | undefined
): InternalRLSSkipMode | null {
    if (!options || typeof options !== 'object') {
        return null;
    }
    return (options as Record<symbol, InternalRLSSkipMode | undefined>)[INTERNAL_SKIP_RLS_STAMP_SYMBOL] ?? null;
}

/**
 * Normalized, immutable per-statement identity payload stamped onto a database connection
 * prior to executing SQL under a shared service login.
 *
 * Every field is ALWAYS overwritten (set to `null`/empty when absent) so pooled connections
 * never inherit session state from a previous borrower.
 */
export interface RLSSessionStamp {
    /** Normalized user UUID (`mj.user_id`), or `null` when unstamped (fail-closed -> 0 rows). */
    readonly UserID: string | null;
    /** Deduplicated normalized role UUIDs (`mj.role_ids`), including synthesized magic-link/impersonation roles. */
    readonly RoleIDs: readonly string[];
    /** Comma-delimited normalized role UUID string stamped into `mj.role_ids`, or `null` when empty. */
    readonly RoleIDsCSV: string | null;
    /** Trimmed lowercase email (`mj.user_email`), or `null` when unavailable. */
    readonly UserEmail: string | null;
    /** Verified magic-link resource scope or anonymous visitor scope (`mj.scope_resource_id`), or `null`. */
    readonly ScopeResourceID: string | null;
    /** Verified magic-link resource type (`mj.scope_resource_type`), or `null`. */
    readonly ScopeResourceType: string | null;
    /** API-key acting organization ID (`mj.acting_organization_id`), or `null`. */
    readonly ActingOrganizationID: string | null;
    /** API-key acting person ID (`mj.acting_person_id`), or `null`. */
    readonly ActingPersonID: string | null;
    /** API-key acting scope ID (`mj.acting_scope_id`), or `null`. */
    readonly ActingScopeID: string | null;
    /** True when the stamped user is MJ's built-in system service account. */
    readonly IsSystemUser: boolean;
    /** How this stamp was resolved (for diagnostics and missed-path telemetry). */
    readonly Source: RLSSessionStampSource;
}

/**
 * Empty fail-closed stamp that explicitly clears every `mj.*` session key on a pooled connection.
 */
export const EMPTY_RLS_SESSION_STAMP: RLSSessionStamp = Object.freeze({
    UserID: null,
    RoleIDs: Object.freeze([]),
    RoleIDsCSV: null,
    UserEmail: null,
    ScopeResourceID: null,
    ScopeResourceType: null,
    ActingOrganizationID: null,
    ActingPersonID: null,
    ActingScopeID: null,
    IsSystemUser: false,
    Source: 'unstamped',
});

function nonEmptyTrimmed(value: string | null | undefined): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Constructs a deterministic {@link RLSSessionStamp} from a {@link UserInfo}.
 *
 * When `user` is nullish or lacks a valid `ID`, returns an empty fail-closed stamp
 * ({@link EMPTY_RLS_SESSION_STAMP}) so pooled connection state is wiped rather than reused.
 */
export function BuildRLSSessionStamp(
    user: UserInfo | null | undefined,
    source: RLSSessionStampSource = 'explicit'
): RLSSessionStamp {
    if (!user || !nonEmptyTrimmed(user.ID)) {
        return EMPTY_RLS_SESSION_STAMP;
    }

    const rawId = user.ID.trim();
    const userId = IsValidUUID(rawId) ? NormalizeUUID(rawId) : rawId;

    const scopeResourceId =
        nonEmptyTrimmed(user.MagicLinkScope?.ResourceID) ??
        (user.IsMagicLinkAnonymous ? nonEmptyTrimmed(user.AnonymousVisitorID) : null);
    const scopeResourceType = nonEmptyTrimmed(user.MagicLinkScope?.ResourceType);

    // Fail closed for unscoped anonymous magic-link principals: a shared anonymous user ID with
    // neither a MagicLinkScope nor an AnonymousVisitorID must never stamp a bare mj.user_id that
    // could match OwnerUserID on rows owned by the shared anonymous account.
    if (user.IsMagicLinkAnonymous && !scopeResourceId) {
        return EMPTY_RLS_SESSION_STAMP;
    }

    const seenRoles = new Set<string>();
    const roleIds: string[] = [];
    for (const ur of user.UserRoles ?? []) {
        const rawRoleId = nonEmptyTrimmed(ur?.RoleID);
        if (!rawRoleId || rawRoleId.includes(',')) {
            continue;
        }
        const normalized = IsValidUUID(rawRoleId) ? NormalizeUUID(rawRoleId) : rawRoleId.toLowerCase();
        if (!seenRoles.has(normalized)) {
            seenRoles.add(normalized);
            roleIds.push(normalized);
        }
    }

    const rawEmail = nonEmptyTrimmed(user.Email);
    const userEmail = rawEmail ? rawEmail.toLowerCase() : null;

    const actingOrgId = nonEmptyTrimmed(user.APIKeyActingContext?.ActingOrganizationID);
    const actingPersonId = nonEmptyTrimmed(user.APIKeyActingContext?.ActingPersonID);
    const actingScopeId = nonEmptyTrimmed(user.APIKeyActingContext?.ActingScopeID);

    return Object.freeze({
        UserID: userId,
        RoleIDs: Object.freeze(roleIds),
        RoleIDsCSV: roleIds.length > 0 ? roleIds.join(',') : null,
        UserEmail: userEmail,
        ScopeResourceID: scopeResourceId,
        ScopeResourceType: scopeResourceType,
        ActingOrganizationID: actingOrgId,
        ActingPersonID: actingPersonId,
        ActingScopeID: actingScopeId,
        IsSystemUser: WellKnownUserSource.Instance.IsSystemUser(user),
        Source: source,
    });
}

/**
 * Pluggable async-context tracker for request-scoped RLS identity fallback.
 * Browser bundles use the default synchronous stack tracker; Node.js servers install
 * an `AsyncLocalStorage`-backed tracker via `@memberjunction/generic-database-provider`.
 */
export interface IRLSRequestIdentityTracker {
    readonly IsAsyncSafe: boolean;
    RunWithUser<T>(user: UserInfo | null, fn: () => T): T;
    RunWithoutUser<T>(fn: () => T): T;
    GetAmbientUser(): UserInfo | null;
}

class SyncFallbackRLSIdentityTracker implements IRLSRequestIdentityTracker {
    public readonly IsAsyncSafe = false;
    private readonly _stack: Array<UserInfo | null> = [];

    public RunWithUser<T>(user: UserInfo | null, fn: () => T): T {
        this._stack.push(user);
        try {
            return fn();
        } finally {
            this._stack.pop();
        }
    }

    public RunWithoutUser<T>(fn: () => T): T {
        return this.RunWithUser(null, fn);
    }

    public GetAmbientUser(): UserInfo | null {
        if (this._stack.length === 0) {
            return null;
        }
        return this._stack[this._stack.length - 1] ?? null;
    }
}

export interface ResolveRLSStampOptions {
    /** Whether to consult the ambient AsyncLocalStorage request user when `explicitUser` is omitted. Defaults to `true`. */
    readonly allowAmbientFallback?: boolean;
    /** Diagnostic label identifying the SQL caller (logged when no user resolves). */
    readonly callerLabel?: string;
    /** Optional callback invoked when a statement resolves to `'unstamped'` (fail-closed). */
    readonly onUnstamped?: (callerLabel: string) => void;
}

/**
 * Process-global coordinator for request-scoped RLS identity fallback and per-statement
 * session-stamp resolution.
 *
 * Resolution order:
 * 1. Explicit `contextUser` argument passed to the data provider (`Source: 'explicit'`).
 * 2. Request-scoped ambient user bound via `AsyncLocalStorage` (`Source: 'ambient-request'`),
 *    covering internal server/engine calls that omit `contextUser`.
 * 3. Empty fail-closed stamp (`Source: 'unstamped'`), overwriting any prior pooled connection
 *    state and firing `onUnstamped(callerLabel)` so missed code paths are surfaced by name.
 */
export class RLSSessionContext extends BaseSingleton<RLSSessionContext> {
    private _tracker: IRLSRequestIdentityTracker = new SyncFallbackRLSIdentityTracker();

    protected constructor() {
        super();
    }

    public static get Instance(): RLSSessionContext {
        return super.getInstance<RLSSessionContext>();
    }

    /** Installs a concurrency-safe tracker (e.g., Node `AsyncLocalStorage`). */
    public SetTracker(tracker: IRLSRequestIdentityTracker): void {
        this._tracker = tracker;
    }

    /** True when an async-safe (`AsyncLocalStorage`) tracker is active. */
    public get IsAsyncSafe(): boolean {
        return this._tracker.IsAsyncSafe;
    }

    /** Runs `fn` with `user` bound as the ambient request/job identity (pass `null` to mask outer identity). */
    public RunWithUser<T>(user: UserInfo | null, fn: () => T): T {
        return this._tracker.RunWithUser(user, fn);
    }

    /** Runs `fn` with ambient identity explicitly cleared (masks any outer request identity). */
    public RunWithoutUser<T>(fn: () => T): T {
        return this._tracker.RunWithoutUser(fn);
    }

    /** Returns the currently bound ambient user, or `null` when none is bound. */
    public GetAmbientUser(): UserInfo | null {
        return this._tracker.GetAmbientUser();
    }

    /**
     * Resolves the {@link RLSSessionStamp} to apply to a SQL statement.
     * Never silently escalates to a system user — callers running background/system work
     * must bind or pass the system user explicitly.
     */
    public ResolveStampForExecution(
        explicitUser: UserInfo | null | undefined,
        options?: ResolveRLSStampOptions
    ): RLSSessionStamp {
        if (explicitUser && nonEmptyTrimmed(explicitUser.ID)) {
            return BuildRLSSessionStamp(explicitUser, 'explicit');
        }
        if (options?.allowAmbientFallback !== false) {
            const ambient = this._tracker.GetAmbientUser();
            if (ambient && nonEmptyTrimmed(ambient.ID)) {
                return BuildRLSSessionStamp(ambient, 'ambient-request');
            }
        }
        const label = options?.callerLabel?.trim() || 'unnamed-sql-statement';
        options?.onUnstamped?.(label);
        return EMPTY_RLS_SESSION_STAMP;
    }
}
