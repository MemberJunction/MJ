import { BaseSingleton, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { UserInfo } from './securityInfo';
import { WellKnownUserSource } from './wellKnownUserSource';

/**
 * Rollout mode for native database Row-Level Security enforcement.
 * - `'sensitive'` (default): enabled for sensitive entity families (Conversations, Comments, AI Runs, Artifacts, etc.).
 * - `'all'`: enabled framework-wide once parity verification passes for every filter.
 * - `'off'`: explicit opt-out — no session identity stamping or native enforcement active.
 */
export type RLSEnforcementMode = 'off' | 'sensitive' | 'all';

/**
 * Enforcement layer classification produced by the deterministic SQL parser for a
 * Row-Level Security filter on a given database platform.
 */
export type RLSEnforcementLayer = 'Native' | 'View' | 'Application';

/**
 * How a database provider attaches an {@link RLSSessionStamp} to a SQL execution:
 * - `'same-batch'`: prepended as parameterized statements in the same SQL batch (SQL Server).
 * - `'transaction-local'`: applied via transaction-local session variables inside `BEGIN ... COMMIT` (PostgreSQL).
 */
export type RLSStampAttachment = 'same-batch' | 'transaction-local';

/**
 * Classification of an outgoing SQL statement for RLS stamping:
 * - `'normal'`: standard query/DML/routine call that must be stamped normally.
 * - `'tx-control'`: strict transaction/savepoint control (`SAVE TRANSACTION`, `ROLLBACK TRANSACTION`, `SAVEPOINT`, etc.).
 * - `'non-wrappable-ddl'`: statement that cannot share a batch/transaction with a session stamp
 *   (SQL Server batch-first DDL / `SET SHOWPLAN_*`, or PostgreSQL `VACUUM` / `CONCURRENTLY` / `CREATE DATABASE` / `ALTER SYSTEM` / `DISCARD`).
 */
export type RLSStatementClassification = 'normal' | 'tx-control' | 'non-wrappable-ddl';

/**
 * Scope at which a provider builds its SQL stamp snippet.
 */
export type RLSStampScope = 'statement' | 'transaction-local';

/**
 * Named parameter binding for a same-batch RLS stamp prefix.
 */
export interface RLSStampSQLParameter {
    readonly Name: string;
    readonly Value: string | null;
}

/**
 * SQL-only stamp payload returned by a concrete database provider's `BuildRLSSessionStampSQL`.
 * Generic orchestration owns resolution, validation, skip narrowing, transaction wrapping, and rollback;
 * each concrete provider returns only its dialect SQL.
 */
export interface RLSStampSQLParts {
    /** Same-batch prefix prepended before the caller query (e.g. SQL Server `EXEC sp_set_session_context`). */
    readonly PrefixSQL?: string;
    /** Optional same-batch suffix appended after the caller query (e.g. SQL Server lightweight write-path `mj.user_id` cleanup). */
    readonly SuffixSQL?: string;
    /** Parameter bindings accompanying `PrefixSQL` (each bound at `MaxRLSSessionValueLength` when set). */
    readonly Parameters?: ReadonlyArray<RLSStampSQLParameter>;
    /** Standalone parameterized SQL to stamp an already-open transaction client (e.g. PostgreSQL `SELECT set_config(...)`). */
    readonly StandaloneSQL?: string;
    /** Positional parameters accompanying `StandaloneSQL`. */
    readonly StandaloneParams?: ReadonlyArray<string | boolean>;
    /**
     * Optional folded single-round-trip `BEGIN + optional timeout + stamp` SQL builder for
     * transaction-local providers whose client exposes `escapeLiteral` (keeps PG standalone queries at 3 RTTs).
     */
    readonly FoldedBeginAndStampSQL?: (
        escapeLiteral: (str: string) => string,
        options?: { ReadOnly?: boolean; TimeoutMs?: number }
    ) => string;
}

/**
 * Minimal client interface required by `GenericDatabaseProvider`'s transaction-local stamping template.
 */
export interface RLSTransactionLocalClient {
    query(sql: string, params?: Array<string | boolean>): Promise<unknown>;
    escapeLiteral?: (str: string) => string;
}

/**
 * Fixed `Entity.ID` of core `MJ: Employees` used by schema-bound / SECURITY INVOKER views
 * (`vwUserEffectivePrincipals`) without joining `Entity` by name.
 */
export const CORE_EMPLOYEES_ENTITY_ID = 'D5238F34-2837-EF11-86D4-6045BDEE16E6';

/**
 * Shared Anonymous service principal ID seeded by Phase-4 magic-link / guest-widget
 * infrastructure (`mj.user_id` during anonymous/guest sessions). Never holds persisted
 * `UserRole`, ownership, or team rows and is excluded across every branch of `vwUserEffectivePrincipals`.
 */
export const SHARED_ANONYMOUS_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';

/**
 * True when `userId` is the shared Anonymous principal ({@link SHARED_ANONYMOUS_USER_ID}) that every
 * anonymous magic-link visitor signs in as. Works in a browser too, where `UserInfo` does not carry
 * the server-only `IsMagicLinkAnonymous` flag: rows saved under this ID would be shared by every
 * visitor, so per-user client state for such a session is kept out of the database.
 */
export function IsSharedAnonymousUserID(userId: string | null | undefined): boolean {
    return UUIDsEqual(userId, SHARED_ANONYMOUS_USER_ID);
}

/**
 * Core bootstrap entities that `UserCache` and `DatabaseWellKnownUserSource` read during cold boot
 * before the System user's assigned roles are loaded. Neither entity may be switched into database
 * RLS enforcement unless the deployment explicitly covers the bootstrap read (dedicated bypass
 * login for bootstrap or a policy keyed on the System user ID).
 */
export const RLS_PROTECTED_BOOTSTRAP_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Users',
    'MJ: User Roles',
]);

/**
 * Rollout configuration governing which entities receive database-level RLS enforcement.
 */
export interface RLSEnforcementRolloutConfig {
    /** Rollout mode (`'sensitive'` by default at server startup; supports `'all'` and explicit `'off'` opt-out). */
    readonly Mode: RLSEnforcementMode;
    /** Optional per-entity overrides (`'on'` or `'off'`) keyed by entity name (e.g. `'MJ: Conversations'`). */
    readonly EntityOverrides?: Readonly<Record<string, 'on' | 'off'>>;
    /**
     * Must be explicitly set to `true` before `MJ: Users` or `MJ: User Roles` can be enabled for
     * database RLS enforcement, confirming the deployment's cold-boot user lookup is covered by
     * either a bypass login or a System-user-ID predicate rule.
     */
    readonly AllowBootstrapEntities?: boolean;
}

/**
 * Validates that enabling database RLS enforcement on `entityName` cannot lock the server out of
 * its own cold-boot `UserCache` / `DatabaseWellKnownUserSource` reads.
 */
export function AssertEntityEligibleForRLSEnforcement(
    entityName: string,
    config?: Pick<RLSEnforcementRolloutConfig, 'AllowBootstrapEntities'>
): void {
    const normalized = entityName.trim();
    if (RLS_PROTECTED_BOOTSTRAP_ENTITIES.has(normalized) && config?.AllowBootstrapEntities !== true) {
        throw new Error(
            `Cannot enable database RLS enforcement on bootstrap entity '${normalized}' without ` +
            `explicitly covering cold-boot user/role reads (bypass login or System-user-ID rule) ` +
            `and setting AllowBootstrapEntities: true.`
        );
    }
}

/**
 * Encodes a tri-state boolean RLS session stamp flag (`true | false | null`) into the
 * database session-context representation (`'1' | '0' | null`).
 */
export function FormatRLSBooleanSessionValue(value: boolean | null): '1' | '0' | null {
    return value === null ? null : value ? '1' : '0';
}

/**
 * Validates that every non-null string value in `stamp` fits within `maxChars` (for example,
 * SQL Server's 4,000-character `sql_variant` ceiling, ~108 UUID roles). Fails closed with an
 * error naming the exact user (`userId`, `email`) rather than silently truncating role membership.
 */
export function ValidateRLSSessionStampLengths(
    stamp: RLSSessionStamp,
    maxChars: number,
    limitDescription = 'provider'
): void {
    const entries: ReadonlyArray<[RLSSessionKeyName, string | null]> = [
        [RLS_SESSION_KEYS.UserID, stamp.UserID],
        [RLS_SESSION_KEYS.RoleIDs, stamp.RoleIDsCSV],
        [RLS_SESSION_KEYS.UserEmail, stamp.UserEmail],
        [RLS_SESSION_KEYS.ScopeResourceID, stamp.ScopeResourceID],
        [RLS_SESSION_KEYS.ScopeResourceType, stamp.ScopeResourceType],
        [RLS_SESSION_KEYS.ActingOrganizationID, stamp.ActingOrganizationID],
        [RLS_SESSION_KEYS.ActingPersonID, stamp.ActingPersonID],
        [RLS_SESSION_KEYS.ActingScopeID, stamp.ActingScopeID],
        [RLS_SESSION_KEYS.SupportScopeUserID, stamp.SupportScopeUserID],
        [RLS_SESSION_KEYS.SupportScopeConversationID, stamp.SupportScopeConversationID],
        [RLS_SESSION_KEYS.IsAnonymous, FormatRLSBooleanSessionValue(stamp.IsAnonymous)],
    ];
    for (const [key, value] of entries) {
        if (value !== null && value.length > maxChars) {
            const userDesc = `userId=${stamp.UserID ?? 'unknown'}, email=${stamp.UserEmail ?? 'unknown'}`;
            const roleHint = maxChars === 4000 ? ', ~108 UUID roles' : ''; // 4000-char SQL Server sql_variant limit fits ~108 36-char UUIDs + commas
            throw new Error(
                `RLS session context value for key '${key}' (${userDesc}) exceeds ${limitDescription} limit ` +
                `(${value.length} > ${maxChars} characters${roleHint}). Refusing to truncate.`
            );
        }
    }
}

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
    SupportScopeUserID: 'mj.support_scope_user_id',
    SupportScopeConversationID: 'mj.support_scope_conversation_id',
    IsAnonymous: 'mj.is_anonymous',
} as const);

export type RLSSessionKeyName = (typeof RLS_SESSION_KEYS)[keyof typeof RLS_SESSION_KEYS];

/**
 * Computes a deterministic identity key for an {@link RLSSessionStamp} covering every stamped
 * `mj.*` session field (`UserID`, `RoleIDsCSV`, `UserEmail`, `ScopeResource*`, `Acting*`,
 * `SupportScope*`, and `IsAnonymous`). Used by batched transaction groups across database
 * providers so items with distinct session attributes never share a session stamp.
 */
export function ComputeRLSSessionStampKey(stamp: RLSSessionStamp): string {
    return JSON.stringify([
        stamp.UserID,
        stamp.RoleIDsCSV,
        stamp.UserEmail,
        stamp.ScopeResourceID,
        stamp.ScopeResourceType,
        stamp.ActingOrganizationID,
        stamp.ActingPersonID,
        stamp.ActingScopeID,
        stamp.SupportScopeUserID,
        stamp.SupportScopeConversationID,
        stamp.IsAnonymous,
    ]);
}

/**
 * Internal mode for provider/DDL/transaction-control bypass of normal user RLS stamping.
 * Carried via a private symbol rather than a public property on `ExecuteSQLOptions` so
 * untrusted/external callers cannot pass a JSON skip flag.
 *
 * - `'clear-only'`: wipes all 11 `mj.*` keys to fail-closed empty without firing missed-path telemetry.
 * - `'ddl-or-non-tx'`: skips stamping strictly for SQL Server batch-first DDL or PostgreSQL
 *   non-transactional DDL (`VACUUM`, `CREATE INDEX CONCURRENTLY`, etc.); on SQL Server any
 *   non-DDL statement marked with this mode STILL wipes all 11 `SESSION_CONTEXT` keys!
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
    /** Audited Support & Compliance target user UUID (`mj.support_scope_user_id`), or `null` (W3). */
    readonly SupportScopeUserID: string | null;
    /** Audited Support & Compliance target conversation UUID (`mj.support_scope_conversation_id`), or `null` (W3). */
    readonly SupportScopeConversationID: string | null;
    /** Server-resolved anonymous/widget guest flag (`mj.is_anonymous`: `'1'` / `'0'`), or `null` when unstamped. */
    readonly IsAnonymous: boolean | null;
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
    SupportScopeUserID: null,
    SupportScopeConversationID: null,
    IsAnonymous: null,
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
 * Resolves the canonical `ScopeResourceID` shared by both native database RLS session stamping
 * (`mj.scope_resource_id`) and application-layer `{{ScopeResourceID}}` row-filter evaluation:
 * uses `MagicLinkScope.ResourceID` first, and falls back to `AnonymousVisitorID` ONLY when
 * `IsMagicLinkAnonymous === true` (so regular users' visitor tracking tokens never leak into scopes).
 */
export function ResolveRLSScopeResourceID(user: UserInfo | null | undefined): string | null {
    if (!user) {
        return null;
    }
    return (
        nonEmptyTrimmed(user.MagicLinkScope?.ResourceID) ??
        (user.IsMagicLinkAnonymous ? nonEmptyTrimmed(user.AnonymousVisitorID) : null)
    );
}

/**
 * Returns `true` when `user` is an anonymous magic-link principal (`IsMagicLinkAnonymous === true`)
 * carrying neither a `MagicLinkScope.ResourceID` nor an `AnonymousVisitorID`. Both native RLS
 * (`EMPTY_RLS_SESSION_STAMP`) and application-layer filters must fail closed for such callers so
 * they can never access rows owned by the shared anonymous account ID.
 */
export function IsUnscopedAnonymousMagicLinkUser(user: UserInfo | null | undefined): boolean {
    return Boolean(user?.IsMagicLinkAnonymous && !ResolveRLSScopeResourceID(user));
}

/**
 * Computes a deterministic caller/RLS-scope key for server/shared `RunQuery` cache partitioning.
 * Captures every field from {@link BuildRLSSessionStamp} (with role IDs canonically sorted so role
 * order never splits or merges cache entries), plus widget guest, tenant context, acting company
 * scope, and API-key row filters. Fails closed to `'unstamped'` when no active caller or an
 * unscoped anonymous magic-link caller is present without narrowing scopes.
 */
export function ComputeRunQueryRLSScopeKey(user: UserInfo | null | undefined): string {
    const stamp = BuildRLSSessionStamp(user);
    const widgetGuest = user?.WidgetGuestContext?.WidgetID
        ? nonEmptyTrimmed(user.WidgetGuestContext.WidgetID)
        : null;
    const tenantId = nonEmptyTrimmed(user?.TenantContext?.TenantID);
    const actingCompanyIds = user?.APIKeyActingContext?.ActingCompanyIDs?.length
        ? [...user.APIKeyActingContext.ActingCompanyIDs]
              .map(c => c.trim())
              .filter(c => c.length > 0)
              .sort()
        : null;
    const apiKeyRowFilters = user?.APIKeyRowFilters?.length
        ? [...user.APIKeyRowFilters]
              .map(f => {
                  const entityId = IsValidUUID(f.EntityID) ? NormalizeUUID(f.EntityID) : f.EntityID.trim().toLowerCase();
                  const filterId = IsValidUUID(f.FilterID) ? NormalizeUUID(f.FilterID) : f.FilterID.trim().toLowerCase();
                  return `${entityId}:${f.PermissionType}:${filterId}`;
              })
              .sort()
        : null;

    const impCtx = user?.ImpersonationContext;
    const impersonationScope: [string | null, string] | null = impCtx
        ? [
              impCtx.ActorUserID && IsValidUUID(impCtx.ActorUserID)
                  ? NormalizeUUID(impCtx.ActorUserID)
                  : impCtx.ActorUserID ?? null,
              impCtx.ScopeMode ?? 'target',
          ]
        : null;

    if (
        stamp.UserID === null &&
        !widgetGuest &&
        !tenantId &&
        !impersonationScope &&
        (!actingCompanyIds || actingCompanyIds.length === 0) &&
        (!apiKeyRowFilters || apiKeyRowFilters.length === 0)
    ) {
        return 'unstamped';
    }

    const sortedRoles = [...stamp.RoleIDs].sort();
    return JSON.stringify([
        stamp.UserID,
        sortedRoles,
        stamp.UserEmail,
        stamp.ScopeResourceID,
        stamp.ScopeResourceType,
        stamp.ActingOrganizationID,
        stamp.ActingPersonID,
        stamp.ActingScopeID,
        stamp.SupportScopeUserID,
        stamp.SupportScopeConversationID,
        stamp.IsAnonymous,
        widgetGuest,
        tenantId,
        actingCompanyIds,
        apiKeyRowFilters,
        impersonationScope,
    ]);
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

    const scopeResourceId = ResolveRLSScopeResourceID(user);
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

    const rawSupportUserId = nonEmptyTrimmed(user.SupportAccessScope?.UserID);
    const supportScopeUserId = rawSupportUserId && IsValidUUID(rawSupportUserId) ? NormalizeUUID(rawSupportUserId) : null;
    const rawSupportConvId = nonEmptyTrimmed(user.SupportAccessScope?.ConversationID);
    const supportScopeConversationId = rawSupportConvId && IsValidUUID(rawSupportConvId) ? NormalizeUUID(rawSupportConvId) : null;

    const isAnonymous = Boolean(user.IsMagicLinkAnonymous || user.WidgetGuestContext);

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
        SupportScopeUserID: supportScopeUserId,
        SupportScopeConversationID: supportScopeConversationId,
        IsAnonymous: isAnonymous,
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
 * Canonical caller identity resolved from explicit `contextUser` and optional ambient request state.
 * Shared across SQL session stamping (`ResolveStampForExecution`) and `RunQuery` cache keying so both
 * always agree on whether the execution is attributed to a user or fails closed as `'unstamped'`.
 */
export interface ResolvedRLSExecutionUser {
    readonly User: UserInfo;
    readonly Source: Extract<RLSSessionStampSource, 'explicit' | 'ambient-request'>;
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
     * Resolves the effective caller identity using the exact rule enforced at SQL execution time:
     * 1. `explicitUser` when present with a non-blank `ID` (`Source: 'explicit'`)
     * 2. Ambient `AsyncLocalStorage` request user when enabled and carrying a non-blank `ID` (`Source: 'ambient-request'`)
     * 3. `null` (unstamped — never falls back to a provider's privileged `CurrentUser`)
     */
    public ResolveExecutionUser(
        explicitUser: UserInfo | null | undefined,
        allowAmbientFallback = true
    ): ResolvedRLSExecutionUser | null {
        if (explicitUser && nonEmptyTrimmed(explicitUser.ID)) {
            return { User: explicitUser, Source: 'explicit' };
        }
        if (allowAmbientFallback) {
            const ambient = this._tracker.GetAmbientUser();
            if (ambient && nonEmptyTrimmed(ambient.ID)) {
                return { User: ambient, Source: 'ambient-request' };
            }
        }
        return null;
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
        const resolved = this.ResolveExecutionUser(explicitUser, options?.allowAmbientFallback ?? true);
        if (resolved) {
            return BuildRLSSessionStamp(resolved.User, resolved.Source);
        }
        const label = options?.callerLabel?.trim() || 'unnamed-sql-statement';
        options?.onUnstamped?.(label);
        return EMPTY_RLS_SESSION_STAMP;
    }
}

/**
 * Strips SQL comments (`--` line comments and nested `/* ... *\/` block comments), single-quoted
 * string literals (`'...'` with `''` escapes), and quoted identifiers (`[...]` / `"..."`) from
 * the full SQL batch, replacing each with a single space so write-keyword scanning across
 * multi-statement batches cannot false-positive on literal values or quoted column names.
 */
function stripSQLCommentsAndLiterals(sql: string): string {
    const out: string[] = [];
    let i = 0;
    const len = sql.length;
    while (i < len) {
        const ch = sql[i];
        // Line comment: -- ...\n
        if (ch === '-' && sql[i + 1] === '-') {
            i += 2;
            while (i < len && sql[i] !== '\n') {
                i++;
            }
            out.push(' ');
            continue;
        }
        // Block comment (supports nesting): /* ... */
        if (ch === '/' && sql[i + 1] === '*') {
            i += 2;
            let depth = 1;
            while (i < len && depth > 0) {
                if (sql[i] === '/' && sql[i + 1] === '*') {
                    depth++;
                    i += 2;
                } else if (sql[i] === '*' && sql[i + 1] === '/') {
                    depth--;
                    i += 2;
                } else {
                    i++;
                }
            }
            out.push(' ');
            continue;
        }
        // Single-quoted string literal: '...' ('' escapes)
        if (ch === '\'') {
            i++;
            while (i < len) {
                if (sql[i] === '\'') {
                    if (sql[i + 1] === '\'') {
                        i += 2;
                        continue;
                    }
                    i++;
                    break;
                }
                i++;
            }
            out.push(' ');
            continue;
        }
        // Bracket-quoted SQL Server identifier: [...] (]] escapes)
        if (ch === '[') {
            i++;
            while (i < len) {
                if (sql[i] === ']') {
                    if (sql[i + 1] === ']') {
                        i += 2;
                        continue;
                    }
                    i++;
                    break;
                }
                i++;
            }
            out.push(' ');
            continue;
        }
        // Double-quoted SQL identifier: "..." ("" escapes)
        if (ch === '"') {
            i++;
            while (i < len) {
                if (sql[i] === '"') {
                    if (sql[i + 1] === '"') {
                        i += 2;
                        continue;
                    }
                    i++;
                    break;
                }
                i++;
            }
            out.push(' ');
            continue;
        }
        out.push(ch);
        i++;
    }
    return out.join('');
}

const BATCH_WRITE_KEYWORD_REGEX = /\b(?:INSERT|UPDATE|DELETE|MERGE|EXEC|EXECUTE|CALL|TRUNCATE|CREATE|ALTER|DROP)\b/i;
const STATEMENT_LEADING_DO_REGEX = /(?:^|;)\s*DO\b/i;

/**
 * Dialect-agnostic heuristic returning `true` when any statement in `sql` is a write / DML /
 * DDL / stored-routine statement that may insert, update, or delete rows in an audited table
 * (and therefore should receive lightweight `mj.user_id` session stamping even when the caller
 * did not set `options.isMutation = true`).
 *
 * Strips SQL comments, single-quoted string literals, and quoted identifiers across the full
 * batch before scanning, so multi-statement batches such as `SET NOCOUNT ON; UPDATE ...`,
 * `IF EXISTS (...) UPDATE ...`, and `SELECT ...; INSERT ...` are classified as writes, while
 * pure reads (`SELECT ...`, `DECLARE @x ...; SELECT ...`, `WITH ... SELECT ...`, `EXPLAIN`,
 * `SHOW`) return `false` for zero stamping overhead when native RLS is `'off'`.
 */
export function IsLikelySQLWriteStatement(sql: string): boolean {
    if (!sql) {
        return false;
    }
    const cleaned = stripSQLCommentsAndLiterals(sql).trim();
    if (cleaned.length === 0) {
        return false;
    }
    return BATCH_WRITE_KEYWORD_REGEX.test(cleaned) || STATEMENT_LEADING_DO_REGEX.test(cleaned);
}
