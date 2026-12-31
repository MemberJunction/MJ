import { ProviderBase } from "./providerBase";
import { UserInfo } from "./securityInfo";
import { EntityDependency, EntityFieldInfo, EntityFieldTSType, EntityInfo, EntityPermissionType, MarkClientSafeRefusal, RecordChange, RecordDependency, RecordMergeRequest, RecordMergeResult, RecordMergeDetailResult } from "./entityInfo";
import { BaseEntity, BaseEntityResult, CloneContext, EntityField, type EntityFieldState, RecordChangePayload, RecordChangeSource, RestoreContext, SerializeCloneChangeContext, SerializeSyncChangeContext, SyncContext } from "./baseEntity";
import { EntitySaveOptions, EntityDeleteOptions, EntityMergeOptions, PotentialDuplicateRequest, PotentialDuplicateResponse, ProviderType, RemoteOpInvokeOptions, RemoteOpResult, RunViewResult } from "./interfaces";
import { EntitySaveReturnMode, IsDatestampsOnlyReturnMode } from "./entityConfiguration";
import { DispatchRemoteOperationInProcess } from "./remoteOperationDispatch";
import { TransactionItem } from "./transactionGroup";
import { CompositeKey } from "./compositeKey";
import { EntityTransactionScope } from "./entityTransactionScope";
import { LogError } from "./logging";
import { LocalCacheManager } from "./localCacheManager";
import { AssertClientInputWritableForUser } from "./entityValueFieldSecurity";
import { ApplyCallerSafeWriteFailure } from "./constraintViolationMessages";
import { AggregateResult, EntityRecordNameInput, EntityRecordNameResult, RunQueryResult } from "./interfaces";
import { QueryExecutionSpec } from "./queryExecutionSpec";
import { CanonicalPrimaryKeyValue } from "./util";
import { FormatBinaryChangeValue, ScanSQLForScreening, SQLExpressionValidator, uuidv4, UUIDsEqual, ValidationResult, EscapeSQLString, ENCRYPTED_SENTINEL, ENCRYPTION_MARKER, IsEncryptedSentinel } from "@memberjunction/global";
import { GetDialect, SQLDialect } from "@memberjunction/sql-dialect";
import { EntityLifecyclePolicyEngine } from "./entityLifecyclePolicy";
import { DocumentNumberingEngine } from "./documentNumberingEngine";
import { CrossEntityPolicyEngine } from "./crossEntityPolicyEngine";
import { GetDataHooks, IsPostRunViewProtectedEntity, PostRunViewHook } from "./dataHooks";
import { WellKnownUserSource } from "./wellKnownUserSource";
import { RLSSessionContext } from "./rlsSessionIdentity";
import {
    EncryptedFieldNamesIncludingInherited,
    MaskEncryptedFieldsInRecordSnapshot,
} from "./recordChangeEncryptedFields";

// Re-export PlatformSQL types from their canonical location for backward compatibility
export { DatabasePlatform, PlatformSQL, IsPlatformSQL } from "./platformSQL";
import { DatabasePlatform } from "./platformSQL";

/**
 * Represents a single field change in the DiffObjects comparison result
 */
export type FieldChange = {
    field: string;
    oldValue: unknown;
    newValue: unknown;
};

type EntityFieldValue = string | number | boolean | Date | Uint8Array | object | null | undefined;

interface EntityFieldStateSnapshot {
    Name: string;
    Kind: 'primitive' | 'date' | 'bytes' | 'json' | 'uncomparable';
    PrimitiveValue?: string | number | boolean | null | undefined;
    DateMs?: number;
    BytesCopy?: Uint8Array;
    SerializedJson?: string;
    Dirty: boolean;
}

/**
 * Options controlling how {@link Metadata.GetRecordDependencies} discovers dependent records.
 */
export interface GetRecordDependenciesOptions {
    /**
     * Which category of foreign-key links to inspect:
     * - `'both'` (default): Both hard database foreign keys (`EntityField.RelatedEntityID`) and
     *   polymorphic / soft foreign keys (`EntityField.EntityIDFieldName`).
     * - `'hard'`: Only direct foreign-key relationships (`RelatedEntityID` is set and `EntityIDFieldName` is empty).
     * - `'soft'`: Only polymorphic foreign-key relationships (`EntityIDFieldName` is set).
     */
    LinkType?: 'both' | 'hard' | 'soft';
    /**
     * Whether to include high-volume system audit/telemetry entities (`MJ: Record Changes`,
     * `MJ: Audit Logs`, `MJ: User Record Logs`, `MJ: User RecordAccess`).
     * Defaults to `true` for delete/merge safety checks; UI record-link viewers pass `false`.
     */
    IncludeSystemEntities?: boolean;
    /**
     * Optional allow-list of entity names to restrict the dependency scan to.
     */
    EntityNames?: string[];
}

/**
 * Result of save SQL generation. Subclasses populate this from their dialect-specific
 * SQL generators (stored procedure calls, function calls, etc.).
 */
export interface SaveSQLResult {
    /** The complete SQL to execute (may include record-change tracking, temp tables, etc.) */
    fullSQL: string;
    /** Simpler SQL without record-change wrapping, used for logging/migration replay */
    simpleSQL?: string;
    /** Parameterized query values (e.g. [$1,$2] for PG). Null/undefined for inline SQL. */
    parameters?: unknown[] | null;
    /**
     * `fullSQL` with its parameter values written in as literals, when the provider runs it with
     * parameters and can render it. Logged instead of `fullSQL`, and shown in error messages.
     */
    literalSQL?: string;
    /** Provider-specific extra data (e.g. overlapping-change data for ISA propagation) */
    extraData?: Record<string, unknown>;
}

/**
 * Result of delete SQL generation.
 */
export interface DeleteSQLResult {
    fullSQL: string;
    simpleSQL?: string;
    parameters?: unknown[] | null;
    /** See {@link SaveSQLResult.literalSQL}. */
    literalSQL?: string;
}

/**
 * Pre-save snapshot of a single field's state.
 * Captures dirty flag and old value before the save clears them.
 * The EntityFieldInfo reference provides access to all field metadata
 * (Name, ExtendedType, TSType, etc.) without duplication.
 */
export interface SaveContextField {
    /** Reference to the field's metadata (Name, ExtendedType, TSType, etc.) */
    FieldInfo: EntityFieldInfo;
    /** Whether this field was modified before save */
    WasDirty: boolean;
    /** The value before the save (original loaded value) */
    OldValue: unknown;
}

/**
 * Context object that flows through the entire save pipeline.
 * Created once at the start of Save(), populated with pre-save field state,
 * and passed to every hook. Hooks can read field state and write to the
 * extensible State bag to pass data to downstream hooks.
 *
 * This is parallel-safe — each Save() call gets its own SaveContext instance.
 */
export interface SaveContext {
    /** Whether this is a new record (not yet saved to the database) */
    IsNew: boolean;
    /** Pre-save snapshot of all field states (dirty flags, old/new values) */
    Fields: SaveContextField[];
    /** Extensible key-value bag for hooks to pass data across the save pipeline */
    State: Record<string, unknown>;
}

/**
 * Work handed to {@link DatabaseProviderBase.RunAfterCommit}. Runs at most once.
 */
export type PostCommitTask = () => Promise<void>;

/**
 * Deduplication strategy used by {@link DatabaseProviderBase.ScheduleAfterCommit} when multiple
 * tasks share the same `coalesceKey` within one commit batch (or detached microtask turn).
 */
export type PostCommitCoalesceMode = 'last-wins' | 'first-wins';

/**
 * Identifies the transaction frames that were open at one moment, so work registered *later* with
 * {@link DatabaseProviderBase.RunAfterCommit} is tied to the transaction it came from rather than to
 * whatever transaction happens to be open when it registers.
 *
 * Capture it synchronously with {@link DatabaseProviderBase.CapturePostCommitToken} at the point the
 * work is caused (e.g. in a save hook, before the first `await`). Opaque to callers — pass it back
 * to the same provider unchanged.
 */
export interface PostCommitToken {
    /**
     * The outermost transaction the frames belong to, unique per process, or `null` when the work
     * was caused with **no transaction open**. A `null` epoch is not "unknown": it says the save is
     * already durable, so the task runs whenever it registers, rather than being attached to an
     * unrelated transaction that happens to be open by then.
     */
    readonly Epoch: number | null;
    /** Ids of the open frames, outermost first (the outermost transaction, then each savepoint). */
    readonly FrameIds: readonly number[];
}

/**
 * This class is a generic server-side provider class to abstract database operations
 * on any database system and therefore be usable by server-side components that need to
 * do database operations but do not want close coupling with a specific database provider
 * like @see @memberjunction/sqlserver-dataprovider
 *
 * It contains DB-agnostic business logic (record change tracking, favorites, ISA hierarchy,
 * record dependencies, diffing, etc.) that is shared across all database providers.
 * Subclasses implement abstract methods for DB-specific SQL dialect generation.
 */
export abstract class DatabaseProviderBase extends ProviderBase {
    private static _nextProviderInstanceId = 1;
    private readonly _providerInstanceId = DatabaseProviderBase._nextProviderInstanceId++;
    private _transactionEpoch = 0;
    private readonly _detachedCoalescedTasks = new Map<string, { Task: PostCommitTask; Description: string }>();
    private _detachedCoalesceScheduled = false;

    /**
     * Whether the calling async scope is part of this provider's ambient transaction.
     * Subclasses with async-context transaction affinity (`GenericDatabaseProvider`) override this
     * so concurrent callers on a shared provider do not share transaction-scoped caches.
     */
    protected IsCallerInAmbientTransaction(): boolean {
        return this.IsInTransaction || this.CurrentTransactionDepth > 0;
    }

    /**
     * Unique cache key identifying this provider's current active transaction epoch, or `null` when
     * no entity/physical transaction is open for the calling async scope. Used by
     * {@link CrossEntityPolicyEngine} to memoize parent-record lookups across batch/graph saves and
     * evict them cleanly on commit or rollback.
     */
    public get TransactionScopeCacheKey(): string | null {
        if (this.IsCallerInAmbientTransaction() && (this.IsInTransaction || this.CurrentTransactionDepth > 0)) {
            return `tx:${this._providerInstanceId}:${this._transactionEpoch}`;
        }
        return null;
    }

    /**
     * Advances this provider's transaction epoch and evicts any transaction-scoped
     * {@link CrossEntityPolicyEngine} caches bound to it.
     */
    protected BumpTransactionEpoch(): void {
        this._transactionEpoch++;
        CrossEntityPolicyEngine.Instance.ClearProviderScope(this);
    }

    /**
     * Server-side providers trust the local cache completely because it is
     * kept in perfect sync via BaseEntity save/delete events and cross-server
     * Redis pub/sub.  No lightweight DB validation needed on cache hits.
     */
    protected override get TrustLocalCacheCompletely(): boolean {
        return true;
    }

    private static readonly _sensitiveConnectionKeys: ReadonlySet<string> = new Set([
        'password',
        'pwd',
        'user id',
        'userid',
        'uid',
        'user',
        'username',
        'access token',
        'accesstoken',
        'access_token',
        'token',
        'secret',
        'client secret',
        'clientsecret',
        'client_secret',
        'sharedaccesskey',
        'accountkey',
        'apikey',
        'api key',
        'api_key',
    ]);

    /**
     * Returns a secret-free connection identifier derived from `InstanceConnectionString`,
     * safe to embed in shared cache keys, logs, or telemetry without exposing credentials.
     *
     * Strips:
     * - URI userinfo (`scheme://user:password@host...`) and credential query parameters
     *   (`password`, `pwd`, `user`, `uid`, `access_token`, `token`, `secret`, `api_key`, etc.)
     * - Key-value (ADO.NET / ODBC) credential pairs (`Password=...`, `Pwd=...`, `User ID=...`,
     *   `Uid=...`, `Access Token=...`, `Secret=...`, `AccountKey=...`, etc.)
     *
     * Degrades safely to `''` if `InstanceConnectionString` is empty or throws before
     * pool initialization.
     */
    public GetSafeConnectionIdentifier(): string {
        let raw = '';
        try {
            raw = this.InstanceConnectionString ?? '';
        } catch {
            // Subclasses such as SQLServerDataProvider read pool config without a null guard before Config() completes.
            raw = '';
        }
        const trimmed = raw.trim();
        if (!trimmed) {
            return '';
        }
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
            return DatabaseProviderBase.sanitizeConnectionUri(trimmed);
        }
        return DatabaseProviderBase.sanitizeConnectionKeyValues(trimmed);
    }

    /** The database without the login, so every login on one database counts as the same backend. */
    public override get BackendIdentifier(): string {
        return this.GetSafeConnectionIdentifier();
    }

    private static sanitizeConnectionUri(uri: string): string {
        const schemeSep = uri.indexOf('://');
        const scheme = uri.slice(0, schemeSep + 3);
        const rest = uri.slice(schemeSep + 3);

        const hashIdx = rest.indexOf('#');
        const beforeHash = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
        const queryIdx = beforeHash.indexOf('?');
        const authorityAndPath = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;
        const rawQuery = queryIdx >= 0 ? beforeHash.slice(queryIdx + 1) : '';

        const pathIdx = authorityAndPath.indexOf('/');
        const authority = pathIdx >= 0 ? authorityAndPath.slice(0, pathIdx) : authorityAndPath;
        const path = pathIdx >= 0 ? authorityAndPath.slice(pathIdx) : '';
        const atIdx = authority.lastIndexOf('@');
        const safeAuthority = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;

        if (!rawQuery) {
            return `${scheme}${safeAuthority}${path}`;
        }
        const safeParams = rawQuery
            .split('&')
            .filter((pair) => {
                if (!pair) return false;
                const eqIdx = pair.indexOf('=');
                const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
                let decodedKey = rawKey;
                try {
                    decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
                } catch {
                    decodedKey = rawKey;
                }
                return !DatabaseProviderBase._sensitiveConnectionKeys.has(decodedKey.trim().toLowerCase());
            });
        return safeParams.length > 0
            ? `${scheme}${safeAuthority}${path}?${safeParams.join('&')}`
            : `${scheme}${safeAuthority}${path}`;
    }

    private static sanitizeConnectionKeyValues(connStr: string): string {
        const safePairs: string[] = [];
        let start = 0;
        while (start < connStr.length) {
            let end = start;
            let quote: string | null = null;
            while (end < connStr.length) {
                const ch = connStr[end];
                if (quote) {
                    if (ch === quote) {
                        if (connStr[end + 1] === quote) {
                            end += 2;
                            continue;
                        }
                        quote = null;
                    }
                } else if (ch === '"' || ch === "'") {
                    quote = ch;
                } else if (ch === ';') {
                    break;
                }
                end += 1;
            }
            const segment = connStr.slice(start, end).trim();
            start = end + 1;
            if (!segment) continue;
            const eqIdx = segment.indexOf('=');
            if (eqIdx < 0) {
                continue;
            }
            const key = segment.slice(0, eqIdx).trim().toLowerCase().replace(/\s+/g, ' ');
            if (DatabaseProviderBase._sensitiveConnectionKeys.has(key)) {
                continue;
            }
            safePairs.push(segment);
        }
        return safePairs.join(';');
    }

    /**
     * Pure-JS isomorphic 64-bit FNV-1a-style fingerprint (two independent 32-bit lanes)
     * so `@memberjunction/core` stays free of Node built-in `crypto` imports.
     */
    private static hashConnectionIdentifier(input: string): string {
        let h1 = 0x811c9dc5;
        let h2 = 0x050c5d1f;
        for (let i = 0; i < input.length; i += 1) {
            const code = input.charCodeAt(i);
            h1 ^= code;
            h1 = Math.imul(h1, 0x01000193);
            h2 ^= code ^ (i & 0xff);
            h2 = Math.imul(h2, 0x85ebca6b);
        }
        return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
    }

    /**
     * Scopes local/shared storage keys — including all metadata snapshot keys
     * (`Timestamps`, `AllMetadata`, `Format`, `DatasetMembership`, `DatasetItems`) — by this
     * provider's secret-free database connection identity (`GetSafeConnectionIdentifier()`) plus a
     * 64-bit fingerprint so server processes connected to different databases can share one Redis
     * logical database without overwriting each other's snapshots or exposing credentials in keys.
     *
     * Mirrors `GraphQLDataProvider`'s endpoint-URL prefixing using a trailing `.` separator,
     * while preserving collision freedom via percent-encoding (with `*` escaped so the prefix
     * contains no Redis glob metacharacters). Degrades safely to `''` if empty or unavailable.
     */
    protected override get LocalStoragePrefix(): string {
        const safeId = this.GetSafeConnectionIdentifier();
        if (!safeId) {
            return '';
        }
        const encoded = encodeURIComponent(safeId).replace(/\*/g, '%2A');
        const fingerprint = DatabaseProviderBase.hashConnectionIdentifier(safeId);
        return `${encoded}.${fingerprint}.`;
    }

    /**
     * Server in-process transport for Remote Operations: resolves the registered operation by key
     * and runs it via `ExecuteServer`. Inherited by both SQL Server and PostgreSQL providers. The
     * client (GraphQL) provider overrides this to marshal over the wire instead.
     */
    protected override async InternalRouteOperation<TInput = unknown, TOutput = unknown>(operationKey: string, input: TInput, options: RemoteOpInvokeOptions): Promise<RemoteOpResult<TOutput>> {
        let fallbackUser: UserInfo | undefined;
        try {
            fallbackUser = this.CurrentUser;
        } catch {
            // CurrentUser is unavailable until the provider is configured — rely on options.user instead.
        }
        return DispatchRemoteOperationInProcess<TInput, TOutput>(operationKey, input, options, this, fallbackUser);
    }

    /**
     * Executes a SQL query with optional parameters and options.
     * @param query
     * @param parameters
     * @param options
     * @param contextUser
     * @param T - The type of the result set
     * @returns A promise that resolves to an array of results of type T
     */
    abstract ExecuteSQL<T>(query: string, parameters?: unknown[], options?: ExecuteSQLOptions, contextUser?: UserInfo): Promise<Array<T>>

    /**
     * Builds a parameter placeholder for parameterized queries.
     * Default: PG-style ($1, $2, ...). SQL Server overrides to @p0, @p1, etc.
     * @param index Zero-based parameter index
     */
    public BuildParameterPlaceholder(index: number): string {
        return `$${index + 1}`;
    }

    /**
     * Begins a transaction for the current database connection.
     */
    abstract BeginTransaction(): Promise<void>;

    /**
     * Commits the current transaction.
     */
    abstract CommitTransaction(): Promise<void>;

    /**
     * Rolls back the current transaction.
     */
    abstract RollbackTransaction(): Promise<void>;

    /**
     * Whether this provider currently has an active transaction. Subclasses
     * that track transaction state should override this. Used by callers
     * (e.g. `runMaybeSerial`) to decide whether to fan out concurrent saves
     * or run them sequentially. Defaults to `false` for providers that don't
     * expose this state.
     */
    public get IsInTransaction(): boolean {
        return false;
    }

    /**
     * The provider's current transaction nesting depth, for subclasses that track one.
     *
     * Distinct from {@link IsInTransaction}, which some providers deliberately leave `false` so
     * that `RunMaybeSerial` keeps fanning out — SQL Server most notably. This accessor exists so
     * the entity-transaction machinery can still see real nesting on those providers: it feeds
     * {@link EntityTransactionScope.IsNested} and the out-of-order settle detection in
     * {@link BeginEntityTransaction}. Defaults to 0 for providers that do not track depth.
     */
    protected get CurrentTransactionDepth(): number {
        return 0;
    }

    /**
     * Public nesting depth of the transaction open on this instance; 0 = none. Read this, not
     * `IsInTransaction` (SQL Server leaves that false), when you need to know whether a transaction
     * is open at all. The depth is instance-wide: on a shared provider `TransactionDepth > 0` does
     * NOT mean the caller's statements run in that transaction — only the async scope that began it
     * is part of it (#4786). Code that needs to be inside a transaction should simply call
     * {@link BeginTransaction} / {@link BeginEntityTransaction}: joining one the caller is already in
     * is automatic. Deprecated camelCase `transactionDepth` alias ships for one release.
     */
    public get TransactionDepth(): number {
        return this.CurrentTransactionDepth;
    }

    /**
     * True only when the calling async scope is a member of an open transaction on this provider
     * instance (`_affinity.IsCallerMember` in `GenericDatabaseProvider`). Unlike instance-wide
     * {@link TransactionDepth}, returns `false` for unrelated concurrent requests executing on a
     * shared provider while another request holds an open transaction (#4786).
     */
    public get IsCallerInTransaction(): boolean {
        return this.IsCallerInAmbientTransaction() && (this.IsInTransaction || this.CurrentTransactionDepth > 0);
    }

    /**
     * Independent instance that **shares the connection pool and metadata cache**
     * but has its own transaction stack. Same pattern MJAPI uses for per-request
     * providers. Used by an entity directory that `mj sync push` writes with isolated
     * transactions, so parallel graphs do not interleave `EntityTransactionScope`s on one provider.
     *
     * Not SQL Server-specific: each concrete provider implements this against
     * its own pool. {@link ReleaseIndependentInstance} must NOT close the pool.
     */
    public async CreateIndependentInstance(): Promise<DatabaseProviderBase> {
        throw new Error(`${this.constructor.name} does not implement CreateIndependentInstance`);
    }

    /**
     * Drop this instance's transaction handle. Must not close the shared pool.
     * Drains all nested transaction frames (falling back to a hard reset if a
     * rollback throws or fails to reduce depth) so no outer transaction leaks.
     */
    public async ReleaseIndependentInstance(): Promise<void> {
        try {
            while (this.TransactionDepth > 0) {
                const prevDepth = this.TransactionDepth;
                try {
                    await this.RollbackTransaction();
                } catch {
                    await this.ResetTransactionState();
                    break;
                }
                if (this.TransactionDepth >= prevDepth) {
                    await this.ResetTransactionState();
                    break;
                }
            }
        } finally {
            // Belt and braces: whatever route the rollback took — even a reset that threw on a dead
            // connection — this instance is going away, so it must not leave an entity-event batch or
            // invalidation-target WeakRef behind. A batch whose owner is collected is unreachable while
            // its entities keep counting as pending, which makes every cached read of them miss for the
            // life of the process. The reset's error still reaches the caller.
            try {
                await LocalCacheManager.Instance.AbandonEntityEventBatch(this);
            } finally {
                if (typeof this.DetachInvalidationListeners === 'function') {
                    this.DetachInvalidationListeners();
                }
            }
        }
    }

    /** @deprecated Use {@link TransactionDepth}. */
    public get transactionDepth(): number {
        return this.TransactionDepth;
    }

    /**
     * Drop a dead physical handle and reset depth. No-op on providers that
     * do not track nested transactions. Use after a server-side abort when
     * {@link RollbackTransaction} itself rejects.
     */
    public async ResetTransactionState(): Promise<void> {
        /* no-op */
    }

    /**
     * Run `task` once the caller's transaction on this provider (the one its async scope belongs
     * to) has committed, or now if the caller is in no transaction on this provider.
     *
     * Use it for side effects that must only happen for work that is actually durable — queueing
     * background jobs, firing deferred entity actions — and must not run *inside* the caller's
     * transaction. Providers that track transactions (see `GenericDatabaseProvider`) queue the task
     * while the caller's transaction is open, run queued tasks in registration order after the
     * **outermost** commit succeeds (once the transaction lock is released, so a task may open its
     * own transaction), and discard them — without running them — when the transaction rolls back,
     * fails to commit, or is abandoned.
     *
     * This default is for providers that do not track transactions: the task starts immediately.
     *
     * In every case the caller is never blocked by, and never sees an error from, a task that runs
     * immediately: it is started fire-and-forget and a rejection is logged with {@link LogError}.
     *
     * **Registering late.** Work that is caused inside a transaction but registers after an `await`
     * may find that transaction already settled. Capture a {@link PostCommitToken} with
     * {@link CapturePostCommitToken} when the work is caused and pass it here: the task then follows
     * the transaction the token names (run if it committed, dropped if it — or a savepoint the token
     * was captured in — rolled back), not whatever is open when it registers. A token captured
     * with no transaction open runs the task whenever it registers. Without a token at all the
     * task follows the transaction open at registration time, which is right for a caller that
     * registers synchronously inside its own transaction and wrong for a deferred one — so pass
     * a token whenever registration can outlive the save.
     *
     * @param task The work to run. Should not throw; a rejection is logged and swallowed.
     * @param description Short label used in log lines (e.g. `'Entity AI Action'`).
     * @param _token Where the work was caused, from {@link CapturePostCommitToken}. Ignored by this
     *              default, which has no transactions to follow.
     */
    public RunAfterCommit(task: PostCommitTask, description: string = 'post-commit task', _token?: PostCommitToken): void {
        void this.RunPostCommitTaskSafely(task, description);
    }

    /**
     * Snapshot of the caller's transaction frames on this provider (the transaction its async scope
     * belongs to), for a later {@link RunAfterCommit}. Synchronous by contract — call it before the
     * first `await` of the code that causes the work.
     *
     * @returns `undefined` when no transaction is open. This default never tracks transactions, so
     *          it always returns `undefined`.
     */
    public CapturePostCommitToken(): PostCommitToken | undefined {
        return undefined;
    }

    /**
     * Enqueues post-commit work coalesced by `coalesceKey`.
     *
     * Outside an open transaction (on transactional providers) or on non-transactional providers,
     * registrations sharing a `coalesceKey` within the same microtask turn collapse per `mode`
     * (`'last-wins'` by default) before flushing once on a microtask. Inside a transaction,
     * transactional providers bind each registration to the caller's ambient frame (or `token`)
     * so rolled-back savepoints drop their entries cleanly while surviving entries coalesce at commit.
     */
    public ScheduleAfterCommit(
        coalesceKey: string,
        task: PostCommitTask,
        description: string = 'post-commit task',
        token?: PostCommitToken,
        mode: PostCommitCoalesceMode = 'last-wins',
    ): void {
        if (!coalesceKey) {
            this.RunAfterCommit(task, description, token);
            return;
        }
        this.EnqueueDetachedCoalescedTask(coalesceKey, task, description, mode);
    }

    /** Runs a detached post-commit task safely; transactional subclasses detach transaction affinity here. */
    protected ExecuteDetachedPostCommitTask(task: PostCommitTask, description: string): void {
        void this.RunPostCommitTaskSafely(task, description);
    }

    /** Coalesces detached post-commit registrations onto a single microtask flush per turn. */
    protected EnqueueDetachedCoalescedTask(
        coalesceKey: string,
        task: PostCommitTask,
        description: string,
        mode: PostCommitCoalesceMode,
    ): void {
        if (mode !== 'first-wins' || !this._detachedCoalescedTasks.has(coalesceKey)) {
            this._detachedCoalescedTasks.set(coalesceKey, { Task: task, Description: description });
        }
        if (this._detachedCoalesceScheduled) {
            return;
        }
        this._detachedCoalesceScheduled = true;
        queueMicrotask(() => {
            const entries = [...this._detachedCoalescedTasks.values()];
            this._detachedCoalescedTasks.clear();
            this._detachedCoalesceScheduled = false;
            for (const entry of entries) {
                this.ExecuteDetachedPostCommitTask(entry.Task, entry.Description);
            }
        });
    }

    /**
     * Await one post-commit task, logging (never rethrowing) its failure. Shared by the immediate
     * path of {@link RunAfterCommit} and by subclasses that drain a queue after commit.
     */
    protected async RunPostCommitTaskSafely(task: PostCommitTask, description: string): Promise<void> {
        try {
            await task();
        } catch (e) {
            LogError(`Post-commit task '${description}' failed: ${e instanceof Error ? e.message : String(e)}`, undefined, e);
        }
    }

    /**
     * Database providers execute multi-record units of work atomically, in-process.
     *
     * @see ProviderBase.SupportsEntityTransactions for why the base default is `false`.
     */
    public override get SupportsEntityTransactions(): boolean {
        return true;
    }

    /**
     * Begins a transaction scope, or joins one already in flight on this provider.
     *
     * This is the single transaction primitive for all multi-record entity work — IS-A parent
     * chains, composite save graphs and hand-written application cascades. It delegates to the
     * provider's existing depth-counted {@link BeginTransaction} / {@link CommitTransaction} /
     * {@link RollbackTransaction}, which already implement the join semantics: the outermost call
     * issues a physical `BEGIN`, nested calls create savepoints, and only the outermost commit
     * commits for real.
     *
     * Routing IS-A through here is what closed the torn-write bug described in
     * {@link EntityTransactionScope} — the previous `BeginISATransaction()` opened a *second*
     * physical transaction on the same pool, blind to any transaction the caller had already
     * started.
     *
     * The transaction belongs to the async scope that calls this: that code and everything it starts
     * run on the transaction; unrelated callers on the same provider instance run on the pool
     * (GenericDatabaseProvider, #4786). Call it from the function that performs the writes — a begin
     * reached only after an `await` inside a helper does not include the helper's caller.
     *
     * The returned scope is **settle-once**: the first `Commit()` or `Rollback()` wins and later
     * calls are no-ops, so `try { ...; Commit() } catch { Rollback() }` is safe even when the work
     * already unwound its own scope.
     *
     * @returns A scope bound to this provider's ambient transaction.
     */
    public async BeginEntityTransaction(): Promise<EntityTransactionScope> {
        // Capture nesting BEFORE beginning: once BeginTransaction() returns we are, by definition,
        // in a transaction, so asking afterwards would always answer "nested". IsInTransaction is
        // not enough on its own — SQL Server deliberately leaves it false (so RunMaybeSerial keeps
        // fanning out), which made every scope on the flagship provider report IsNested === false
        // even when joining. The depth accessor sees the truth on providers that track it.
        const isNested = this.IsInTransaction || this.CurrentTransactionDepth > 0;
        await this.BeginTransaction();
        const depthAtBegin = this.CurrentTransactionDepth;
        // Cache maintenance for the saves in this scope waits for the outermost settle: one rewrite
        // per cached slot on commit instead of one per save, and nothing written for work that is
        // rolled back. Nested scopes join the same batch.
        LocalCacheManager.Instance.BeginEntityEventBatch(this);

        let settled = false;
        const settle = async (commit: boolean): Promise<void> => {
            if (settled) {
                return; // settle-once: the first outcome wins
            }
            settled = true;
            // Out-of-order settle detection. Depth pairing is strictly LIFO: a scope must settle
            // while the provider sits at the depth its own begin produced. A mismatch means two
            // units of work interleaved their scopes on ONE provider instance — concurrent
            // transactional saves on a shared provider — so this commit/rollback is about to
            // settle the WRONG savepoint, silently entangling both units' writes in one physical
            // transaction. That corruption otherwise has no witness at all, so be loud about it.
            // (Providers that do not track depth report 0/0 and never trip this.)
            const depthNow = this.CurrentTransactionDepth;
            if (depthAtBegin > 0 && depthNow !== depthAtBegin) {
                LogError(
                    `EntityTransactionScope settled out of order on ${this.constructor.name}: the scope began at ` +
                    `transaction depth ${depthAtBegin} but the provider is now at depth ${depthNow}. Two ` +
                    `transactional units of work are interleaving on one provider instance, so their writes share ` +
                    `one physical transaction and a rollback by either can silently undo the other's committed ` +
                    `work. Do not run concurrent transactional saves on a shared provider instance — use ` +
                    `per-request providers (as MJServer does) or serialize the units of work.`,
                );
            }
            let settledAsCommit = false;
            try {
                if (commit) {
                    await this.CommitTransaction();
                    settledAsCommit = true;
                } else {
                    await this.RollbackTransaction();
                }
            } finally {
                if (!isNested || !settledAsCommit) {
                    if (typeof this.BumpTransactionEpoch === 'function') {
                        this.BumpTransactionEpoch();
                    } else {
                        CrossEntityPolicyEngine.Instance.ClearProviderScope(this);
                    }
                }
                await LocalCacheManager.Instance.EndEntityEventBatch(this, settledAsCommit);
            }
        };

        return {
            IsNested: isNested,
            Commit: () => settle(true),
            Rollback: () => settle(false),
        };
    }

    /**
     * Internal implementation for spec-based query execution.
     * Subclasses must provide the concrete pipeline (composition → templates → execute).
     */
    protected abstract InternalExecuteQueryFromSpec(spec: QueryExecutionSpec, contextUser?: UserInfo): Promise<RunQueryResult>;

    /**
     * Returns the database platform key for this provider.
     * Override in subclasses. Defaults to 'sqlserver' for backward compatibility.
     * Inherited from ProviderBase; redeclared here for DatabaseProviderBase consumers.
     */
    override get PlatformKey(): DatabasePlatform {
        return 'sqlserver';
    }

    /**
     * The {@link SQLDialect} instance matching this provider's `PlatformKey`.
     *
     * Use this whenever runtime code needs to emit dialect-specific SQL
     * (boolean literals, identifier quoting, casts, …) — it spares callers
     * from doing `GetDialect(provider.PlatformKey)` every time, and keeps
     * dialect resolution in one place. Resolves lazily and is cached so
     * repeated access is free.
     *
     * Example:
     * ```typescript
     * const lit = provider.Dialect.BooleanLiteral(true); // '1' on SS, 'TRUE' on PG
     * ```
     */
    public get Dialect(): SQLDialect {
        if (!this._dialect) {
            this._dialect = GetDialect(this.PlatformKey);
        }
        return this._dialect;
    }
    private _dialect: SQLDialect | null = null;

    /**
     * Gets the MemberJunction core schema name (e.g. '__mj').
     * Subclasses should override if they have a different way to resolve this.
     * Defaults to the value from ConfigData.
     */
    public get MJCoreSchemaName(): string {
        return this.ConfigData?.MJCoreSchemaName ?? '__mj';
    }

    /**************************************************************************/
    // START ---- SQL Dialect Abstractions
    /**************************************************************************/

    /**
     * Quotes a database identifier (table, column, view name) using the provider's
     * dialect convention. SQL Server uses [brackets], PostgreSQL uses "double quotes".
     * @param name The identifier to quote
     */
    public abstract QuoteIdentifier(name: string): string;

    /**
     * Quotes a schema-qualified object name (e.g. schema.viewName) using the provider's
     * dialect convention. SQL Server uses [schema].[view], PostgreSQL uses "schema"."view".
     * @param schemaName The schema name
     * @param objectName The object name (table, view, etc.)
     */
    public abstract QuoteSchemaAndView(schemaName: string, objectName: string): string;

    /**
     * Builds a UNION ALL query that checks each child entity's base view for a record
     * with the given primary key. Used by FindISAChildEntity/FindISAChildEntities.
     * @param childEntities The child entities to search
     * @param recordPKValue The primary key value to find
     */
    protected abstract BuildChildDiscoverySQL(
        childEntities: EntityInfo[],
        recordPKValue: string
    ): string;

    /**
     * Parameterized counterpart to {@link BuildChildDiscoverySQL}. Defaults to calling
     * {@link BuildChildDiscoverySQL} with no parameters for backward compatibility with subclasses
     * and test doubles; dialect providers override to emit a bound key parameter.
     */
    protected BuildChildDiscoveryParameterizedSQL(
        childEntities: EntityInfo[],
        recordPKValue: string
    ): { sql: string; parameters?: unknown[] } {
        return { sql: this.BuildChildDiscoverySQL(childEntities, recordPKValue) };
    }

    /**
     * Builds a batched UNION ALL query probing all `childEntities`' `BaseView`s for a set
     * of parent primary-key values (`WHERE pk IN (...)`), returning `(EntityName, RecordPK, Priority)`.
     * Dialect providers override this to use platform-native string-literal and CAST syntax.
     */
    protected BuildChildDiscoveryBatchSQL(childEntities: EntityInfo[], recordPKValues: string[]): string {
        if (recordPKValues.length === 0) return '';
        const escapedKeys = recordPKValues
            .map(v => `'${EscapeSQLString(String(v))}'`)
            .join(', ');
        const unionParts = childEntities
            .filter(child => child.PrimaryKeys.length > 0)
            .map((child, idx) => {
                const schema = child.SchemaName || this.MJCoreSchemaName || '__mj';
                const sourceRef = this.QuoteSchemaAndView(schema, child.BaseView);
                const pkRef = this.QuoteIdentifier(child.FirstPrimaryKey.Name); // first-pk-ok: IS-A children share the parent's single key
                const escapedName = `'${EscapeSQLString(child.Name)}'`;
                return `SELECT ${escapedName} AS ${this.QuoteIdentifier('EntityName')}, CAST(${pkRef} AS VARCHAR(255)) AS ${this.QuoteIdentifier('RecordPK')}, ${idx + 1} AS ${this.QuoteIdentifier('Priority')} FROM ${sourceRef} WHERE ${pkRef} IN (${escapedKeys})`;
            });
        return unionParts.length > 0 ? unionParts.join(' UNION ALL ') : '';
    }

    /**
     * Builds SQL for hard-link (foreign key) dependency queries.
     * Returns a UNION ALL query across all dependent entities.
     * @param entityDependencies The entity-level dependency metadata (or entity name to resolve dependencies for)
     * @param compositeKey The primary key of the record being checked
     * @param options Optional filtering options for dependency discovery
     * @param contextUser Optional user context for permission filtering
     */
    protected abstract BuildHardLinkDependencySQL(
        entityDependencies: EntityDependency[] | string,
        compositeKey: CompositeKey,
        options?: GetRecordDependenciesOptions,
        contextUser?: UserInfo
    ): string;

    /**
     * Builds SQL for soft-link dependency queries (entities using EntityIDFieldName pattern).
     * Returns a UNION ALL query across all soft-linked entities.
     * @param entityName The entity name being checked for dependencies
     * @param compositeKey The primary key of the record
     * @param options Optional filtering options for dependency discovery
     * @param contextUser Optional user context for permission filtering
     */
    protected abstract BuildSoftLinkDependencySQL(
        entityName: string,
        compositeKey: CompositeKey,
        options?: GetRecordDependenciesOptions,
        contextUser?: UserInfo
    ): string;

    /**
     * Generates the SQL (and optional parameters) for a Save (Create or Update) operation.
     * Each provider produces its own dialect: SQL Server generates T-SQL EXEC statements,
     * PostgreSQL generates SELECT FROM function(...) calls, etc.
     *
     * @param entity The entity being saved
     * @param isNew  True for INSERT / Create, false for UPDATE
     * @param user   The acting user (needed for encryption, audit columns, etc.)
     */
    /** `options` carries per-save behavior the SQL builder must honor (e.g. SkipRecordChanges). Optional for back-compat with provider subclasses compiled against the 3-arg shape. */
    protected abstract GenerateSaveSQL(entity: BaseEntity, isNew: boolean, user: UserInfo, options?: EntitySaveOptions): Promise<SaveSQLResult>;

    /**
     * Generates the SQL (and optional parameters) for a Delete operation.
     */
    /** `options` carries per-delete behavior the SQL builder must honor (e.g. SkipRecordChanges). */
    protected abstract GenerateDeleteSQL(entity: BaseEntity, user: UserInfo, options?: EntityDeleteOptions): DeleteSQLResult;

    /**************************************************************************/
    // END ---- SQL Dialect Abstractions
    /**************************************************************************/

    /**************************************************************************/
    // START ---- ID Generation & DB Function Detection
    /**************************************************************************/

    /**
     * Regex pattern matching known database UUID/ID generation functions for this provider's platform.
     * SQL Server should match NEWID, NEWSEQUENTIALID.
     * PostgreSQL should match gen_random_uuid, uuid_generate_v4.
     * Case-insensitive, should match the full string with optional whitespace and parens.
     */
    protected abstract get UUIDFunctionPattern(): RegExp;

    /**
     * Regex pattern matching known database default-value functions (non-UUID) for this provider's platform.
     * SQL Server should match GETDATE, GETUTCDATE, SYSDATETIME, etc.
     * PostgreSQL should match NOW, CURRENT_TIMESTAMP, clock_timestamp, etc.
     * Case-insensitive, should match the full string with optional whitespace and parens.
     */
    protected abstract get DBDefaultFunctionPattern(): RegExp;

    /**
     * Combined regex covering UUID functions from ALL platforms.
     * Used by the static convenience method for code that doesn't have a provider instance.
     */
    private static readonly _allPlatformUUIDPattern: RegExp =
        /^\s*(newid|newsequentialid|gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;

    /**
     * Combined regex covering default-value functions from ALL platforms.
     * Used by the static convenience method for code that doesn't have a provider instance.
     */
    private static readonly _allPlatformDefaultPattern: RegExp =
        /^\s*(getdate|getutcdate|sysdatetime|sysdatetimeoffset|sysutcdatetime|current_timestamp|now|clock_timestamp|statement_timestamp|transaction_timestamp)\s*\(\s*\)\s*$/i;

    /**
     * Checks whether a string value looks like a database UUID generation function
     * for this provider's platform.
     *
     * @param value The string value to check
     * @returns true if the value matches a known UUID generation function pattern
     */
    public IsUUIDGenerationFunction(value: string): boolean {
        return this.UUIDFunctionPattern.test(value);
    }

    /**
     * Checks whether a string value looks like a known database default-value function
     * that is NOT a UUID generator for this provider's platform.
     *
     * @param value The string value to check
     * @returns true if the value matches a known non-UUID database function pattern
     */
    public IsNonUUIDDatabaseFunction(value: string): boolean {
        return this.DBDefaultFunctionPattern.test(value);
    }

    /**
     * Static convenience: checks all platforms' UUID generation functions.
     * Prefer the instance method when you have a provider reference.
     */
    public static IsUUIDGenerationFunctionAllPlatforms(value: string): boolean {
        return DatabaseProviderBase._allPlatformUUIDPattern.test(value);
    }

    /**
     * Static convenience: checks all platforms' default-value functions.
     * Prefer the instance method when you have a provider reference.
     */
    public static IsNonUUIDDatabaseFunctionAllPlatforms(value: string): boolean {
        return DatabaseProviderBase._allPlatformDefaultPattern.test(value);
    }

    /**
     * Generates a new UUID suitable for use as a primary key or unique identifier.
     * Uses uuidv4() from @memberjunction/global. Subclasses may override to provide
     * platform-specific ID generation if needed.
     *
     * @returns A new UUID string
     */
    public GenerateNewID(): string {
        return uuidv4();
    }

    /**************************************************************************/
    // END ---- ID Generation & DB Function Detection
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Pure Business Logic (no SQL, no external deps)
    /**************************************************************************/

    /**
     * Creates a changes object by comparing two JavaScript objects, identifying fields that have different values.
     * Each property in the returned object represents a changed field, with the field name as the key.
     *
     * @param oldData - The original data object to compare from
     * @param newData - The new data object to compare to
     * @param entityInfo - Entity metadata used to validate fields and determine comparison logic
     * @param quoteToEscape - The quote character to escape in string values (typically "'")
     * @returns A Record mapping field names to FieldChange objects, or null if either input is null/undefined.
     *          Only includes fields that have actually changed and are not read-only.
     */
    public DiffObjects(
        oldData: Record<string, unknown>,
        newData: Record<string, unknown>,
        entityInfo: EntityInfo,
        quoteToEscape: string
    ): Record<string, FieldChange> | null {
        if (!oldData || !newData) return null;

        const changes: Record<string, FieldChange> = {};
        const encryptedNames = EncryptedFieldNamesIncludingInherited(entityInfo);
        for (const key in newData) {
            const f = entityInfo.FieldByName(key);
            if (!f) continue; // skip if field not found in entity info

            const bDiff = this.isFieldDifferent(f, oldData[key], newData[key]);
            if (bDiff) {
                if (f.Encrypt || encryptedNames.has(f.Name.trim().toLowerCase())) {
                    // An encrypted field (own or IS-A inherited) is recorded as changed, never with its clear text.
                    changes[key] = { field: key, oldValue: this.maskEncryptedValue(oldData[key]), newValue: this.maskEncryptedValue(newData[key]) };
                    continue;
                }
                if (f.IsBinaryFieldType) {
                    // A binary value (base64, possibly megabytes) is recorded by size, not content:
                    // the record snapshot (FullRecordJSON) keeps the bytes for restore, so the diff
                    // does not need to carry them twice more. Readers get a readable change either way.
                    changes[key] = { field: key, oldValue: this.describeBinaryForDiff(oldData[key]), newValue: this.describeBinaryForDiff(newData[key]) };
                    continue;
                }
                const o = this.escapeValueForDiff(oldData[key], quoteToEscape);
                const n = this.escapeValueForDiff(newData[key], quoteToEscape);
                changes[key] = { field: key, oldValue: o, newValue: n };
            }
        }
        return changes;
    }

    /** The value an encrypted field carries in a Record Change: the sentinel (null and undefined pass through). */
    private maskEncryptedValue(value: unknown): unknown {
        return value === null || value === undefined ? value : ENCRYPTED_SENTINEL;
    }

    /**
     * A copy of a record snapshot in which every encrypted field holds either its stored
     * ciphertext or the sentinel, or `data` itself when the entity has no encrypted fields.
     * Ciphertext stays so that a restore from the snapshot gives the value back.
     */
    protected MaskEncryptedFieldsInSnapshot(data: Record<string, unknown> | null, entityInfo: EntityInfo): Record<string, unknown> | null {
        return MaskEncryptedFieldsInRecordSnapshot(data, entityInfo);
    }

    /** True for a value in the stored encrypted format (the sentinel is not ciphertext). */
    private isCiphertext(value: unknown): boolean {
        return typeof value === 'string' && value.startsWith(ENCRYPTION_MARKER) && !IsEncryptedSentinel(value);
    }

    /** The diff entry for a binary field: its size, never its base64 (null and undefined pass through). */
    private describeBinaryForDiff(value: unknown): unknown {
        if (value === null || value === undefined) return value;
        return FormatBinaryChangeValue(typeof value === 'string' ? value : String(value));
    }

    /**
     * Determines whether a specific field value has changed between old and new data.
     */
    private isFieldDifferent(f: { ReadOnly: boolean; TSType: string }, oldVal: unknown, newVal: unknown): boolean {
        if (f.ReadOnly) return false;
        if ((oldVal == undefined || oldVal == null) && (newVal == undefined || newVal == null)) return false;

        switch (f.TSType) {
            case EntityFieldTSType.String:
                return oldVal !== newVal;
            case EntityFieldTSType.Date:
                return new Date(oldVal as string).getTime() !== new Date(newVal as string).getTime();
            case EntityFieldTSType.Number:
            case EntityFieldTSType.Boolean:
                return oldVal !== newVal;
            default:
                return oldVal !== newVal;
        }
    }

    /**
     * Escapes a value for use in diff output, handling strings and nested objects.
     */
    private escapeValueForDiff(value: unknown, quoteToEscape: string): unknown {
        if (typeof value === 'string') {
            const r = new RegExp(quoteToEscape, 'g');
            return value.replace(r, quoteToEscape + quoteToEscape);
        } else if (typeof value === 'object' && value !== null) {
            return this.EscapeQuotesInProperties(value, quoteToEscape);
        }
        return value;
    }

    /**
     * Converts a diff/changes object into a human-readable description of what changed.
     * @param changesObject The output of DiffObjects()
     * @param maxValueLength Maximum length for displayed values before truncation
     * @param cutOffText Text to append when values are truncated
     */
    public CreateUserDescriptionOfChanges(
        changesObject: Record<string, FieldChange>,
        maxValueLength: number = 200,
        cutOffText: string = '...'
    ): string {
        let sRet = '';
        const keys = Object.keys(changesObject);
        for (let i = 0; i < keys.length; i++) {
            const change = changesObject[keys[i]];
            if (sRet.length > 0) sRet += '\n';
            if (change.oldValue && change.newValue)
                sRet += `${change.field} changed from ${this.TrimString(change.oldValue, maxValueLength, cutOffText)} to ${this.TrimString(change.newValue, maxValueLength, cutOffText)}`;
            else if (change.newValue)
                sRet += `${change.field} set to ${this.TrimString(change.newValue, maxValueLength, cutOffText)}`;
            else if (change.oldValue)
                sRet += `${change.field} cleared from ${this.TrimString(change.oldValue, maxValueLength, cutOffText)}`;
        }
        return sRet.replace(/'/g, "''");
    }

    /**
     * Truncates a string value to a maximum length, appending trailing characters if truncated.
     */
    protected TrimString(value: unknown, maxLength: number, trailingChars: string): unknown {
        if (value && typeof value === 'string' && value.length > maxLength) {
            return value.substring(0, maxLength) + trailingChars;
        }
        return value;
    }

    /**
     * Recursively escapes the specified quote character in all string properties of an object or array.
     * Essential for preparing data to be embedded in SQL strings.
     *
     * @param obj - The object, array, or primitive value to process
     * @param quoteToEscape - The quote character to escape (typically single quote "'")
     * @returns A new object/array with all string values having quotes properly escaped
     */
    protected EscapeQuotesInProperties(obj: unknown, quoteToEscape: string): unknown {
        if (obj === null || obj === undefined) return obj;

        if (Array.isArray(obj)) {
            return obj.map(item => this.EscapeQuotesInProperties(item, quoteToEscape));
        }

        if (obj instanceof Date) return obj.toISOString();

        if (typeof obj === 'object') {
            const sRet: Record<string, unknown> = {};
            for (const key in obj as Record<string, unknown>) {
                if (Object.prototype.hasOwnProperty.call(obj, key)) {
                    const element = (obj as Record<string, unknown>)[key];
                    if (typeof element === 'string') {
                        const reg = new RegExp(quoteToEscape, 'g');
                        sRet[key] = element.replace(reg, quoteToEscape + quoteToEscape);
                    } else if (typeof element === 'object') {
                        sRet[key] = this.EscapeQuotesInProperties(element, quoteToEscape);
                    } else {
                        sRet[key] = element;
                    }
                }
            }
            return sRet;
        }

        return obj;
    }

    /**
     * Transforms a transaction result row into a list of field/value pairs.
     */
    protected MapTransactionResultToNewValues(transactionResult: Record<string, unknown>): { FieldName: string; Value: unknown }[] {
        return Object.keys(transactionResult).map((k) => ({
            FieldName: k,
            Value: transactionResult[k],
        }));
    }

    /**************************************************************************/
    // END ---- Pure Business Logic
    /**************************************************************************/

    /**************************************************************************/
    // START ---- IS-A Hierarchy Support
    /**************************************************************************/

    /**
     * Discovers which IS-A child entity, if any, has a record with the given primary key.
     * Executes a single UNION ALL query across all child entity base views for maximum efficiency.
     *
     * @param entityInfo The parent entity whose children to search
     * @param recordPKValue The primary key value to find in child base views
     * @param contextUser Optional context user for audit/permission purposes
     * @returns The child entity name if found, or null if no child record exists
     */
    public async FindISAChildEntity(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string } | null> {
        const childEntities = entityInfo.ChildEntities;
        if (childEntities.length === 0) return null;

        const { sql: unionSQL, parameters } = this.BuildChildDiscoveryParameterizedSQL(childEntities, recordPKValue);
        if (!unionSQL) return null;

        const results = await this.ExecuteSQL<Record<string, string>>(unionSQL, parameters, undefined, contextUser);
        if (results && results.length > 0 && results[0].EntityName) {
            return { ChildEntityName: results[0].EntityName };
        }
        return null;
    }

    /**
     * Discovers ALL IS-A child entities that have records with the given primary key.
     * Used for overlapping subtype parents (AllowMultipleSubtypes = true) where multiple
     * children can coexist.
     *
     * @param entityInfo The parent entity whose children to search
     * @param recordPKValue The primary key value to find in child views
     * @param contextUser Optional context user for audit/permission purposes
     * @returns Array of child entity names found (empty if none)
     */
    public async FindISAChildEntities(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string }[]> {
        const childEntities = entityInfo.ChildEntities;
        if (childEntities.length === 0) return [];

        const { sql: unionSQL, parameters } = this.BuildChildDiscoveryParameterizedSQL(childEntities, recordPKValue);
        if (!unionSQL) return [];

        const results = await this.ExecuteSQL<Record<string, string>>(unionSQL, parameters, undefined, contextUser);
        if (results && results.length > 0) {
            return results
                .filter((r) => r.EntityName)
                .map((r) => ({ ChildEntityName: r.EntityName }));
        }
        return [];
    }

    private static readonly DEFAULT_ISA_DISCOVERY_BATCH_CHUNK_SIZE = 500;

    /**
     * Maximum number of parent primary keys included in a single `BuildChildDiscoveryBatchSQL`
     * `WHERE PK IN (...)` statement inside {@link FindISAChildEntitiesBatch}.
     */
    protected get ISADiscoveryBatchChunkSize(): number {
        return DatabaseProviderBase.DEFAULT_ISA_DISCOVERY_BATCH_CHUNK_SIZE;
    }

    /**
     * Batch-discovers IS-A child entity types for multiple parent primary keys in a single
     * UNION ALL SQL query (chunked at {@link ISADiscoveryBatchChunkSize} keys per statement to
     * stay well within SQL limits).
     */
    public async FindISAChildEntitiesBatch(
        entityInfo: EntityInfo,
        recordPKValues: string[],
        contextUser?: UserInfo
    ): Promise<Map<string, string[]>> {
        const resultMap = new Map<string, string[]>();
        const childEntities = entityInfo.ChildEntities;
        if (childEntities.length === 0 || recordPKValues.length === 0) {
            return resultMap;
        }

        // IS-A children share the parent's single key, so the parent's key type decides how values
        // are canonicalized (UUIDs case-insensitively, anything else by exact text).
        const pkIsUuid = Boolean(entityInfo.FirstPrimaryKey?.IsUniqueIdentifier); // first-pk-ok: IS-A children share the parent's single key
        const uniquePKs = this.deduplicateCanonicalPKs(recordPKValues, pkIsUuid);
        if (uniquePKs.length === 0) {
            return resultMap;
        }

        const priorityByChildName = new Map<string, number>();
        for (let i = 0; i < childEntities.length; i++) {
            priorityByChildName.set(childEntities[i].Name.toLowerCase(), i + 1);
        }

        const chunkSize = this.ISADiscoveryBatchChunkSize;
        const collected = new Map<string, Array<{ name: string; priority: number }>>();
        for (let start = 0; start < uniquePKs.length; start += chunkSize) {
            const chunk = uniquePKs.slice(start, start + chunkSize);
            await this.collectISAChildBatchChunk(
                childEntities,
                chunk,
                pkIsUuid,
                priorityByChildName,
                collected,
                contextUser
            );
        }

        for (const [pkKey, entries] of collected) {
            entries.sort((a, b) => a.priority - b.priority);
            const names: string[] = [];
            for (const entry of entries) {
                if (!names.includes(entry.name)) {
                    names.push(entry.name);
                }
            }
            resultMap.set(pkKey, names);
        }
        return resultMap;
    }

    private deduplicateCanonicalPKs(recordPKValues: ReadonlyArray<string>, pkIsUuid: boolean): string[] {
        const uniquePKs: string[] = [];
        const seen = new Set<string>();
        for (const rawPk of recordPKValues) {
            if (!rawPk) continue;
            const norm = CanonicalPrimaryKeyValue(String(rawPk), pkIsUuid);
            if (!seen.has(norm)) {
                seen.add(norm);
                uniquePKs.push(String(rawPk).trim());
            }
        }
        return uniquePKs;
    }

    private async collectISAChildBatchChunk(
        childEntities: EntityInfo[],
        chunk: string[],
        pkIsUuid: boolean,
        priorityByChildName: ReadonlyMap<string, number>,
        collected: Map<string, Array<{ name: string; priority: number }>>,
        contextUser?: UserInfo
    ): Promise<void> {
        const batchSQL = this.BuildChildDiscoveryBatchSQL(childEntities, chunk);
        if (!batchSQL) return;

        const rows = await this.ExecuteSQL<{ EntityName?: string; ChildEntityName?: string; RecordPK?: string; Priority?: number }>(
            batchSQL,
            undefined,
            undefined,
            contextUser
        );
        if (!rows || rows.length === 0) return;

        for (const row of rows) {
            const entityName = row.EntityName ?? row.ChildEntityName;
            if (!entityName || row.RecordPK == null) continue;
            const pkKey = CanonicalPrimaryKeyValue(String(row.RecordPK), pkIsUuid);
            const priority =
                typeof row.Priority === 'number'
                    ? row.Priority
                    : (priorityByChildName.get(entityName.toLowerCase()) ?? Number.MAX_SAFE_INTEGER);
            let bucket = collected.get(pkKey);
            if (!bucket) {
                bucket = [];
                collected.set(pkKey, bucket);
            }
            bucket.push({ name: entityName, priority });
        }
    }

    /**
     * Checks whether a given entity matches the target name, or is an ancestor
     * of the target (i.e., the target is somewhere in its descendant sub-tree).
     * Used to identify and skip the active branch during sibling propagation.
     */
    protected IsEntityOrAncestorOf(entityInfo: EntityInfo, targetName: string): boolean {
        if (entityInfo.Name === targetName) return true;
        for (const child of entityInfo.ChildEntities) {
            if (this.IsEntityOrAncestorOf(child, targetName)) return true;
        }
        return false;
    }

    /**
     * Recursively enumerates an entity's entire sub-tree from metadata.
     * No DB queries — uses EntityInfo.ChildEntities which is populated from metadata.
     */
    protected GetFullSubTree(entityInfo: EntityInfo): EntityInfo[] {
        const result: EntityInfo[] = [entityInfo];
        for (const child of entityInfo.ChildEntities) {
            result.push(...this.GetFullSubTree(child));
        }
        return result;
    }

    /**************************************************************************/
    // END ---- IS-A Hierarchy Support
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Record Changes
    /**************************************************************************/

    /**
     * Retrieves the change history for a specific record.
     * Uses the vwRecordChanges view which exists in both SQL Server and PostgreSQL.
     *
     * @param entityName The entity name
     * @param compositeKey The record's composite primary key
     * @param contextUser Optional context user
     */
    public async GetRecordChanges(entityName: string, compositeKey: CompositeKey, contextUser?: UserInfo): Promise<RecordChange[]> {
        try {
            const safeEntityName = EscapeSQLString(entityName);
            const safeRecordID = EscapeSQLString(compositeKey.ToConcatenatedString());
            const schema = this.MJCoreSchemaName;
            const sSQL = `SELECT * FROM ${this.QuoteSchemaAndView(schema, 'vwRecordChanges')} WHERE ${this.QuoteIdentifier('Entity')}='${safeEntityName}' AND ${this.QuoteIdentifier('RecordID')}='${safeRecordID}' ORDER BY ${this.QuoteIdentifier('ChangedAt')} DESC`;
            const rows = await this.ExecuteSQL<RecordChange>(sSQL, undefined, undefined, contextUser);
            if (!rows || rows.length === 0) {
                return rows;
            }
            const hooks = GetDataHooks<PostRunViewHook>('PostRunView');
            if (hooks.length === 0) {
                return rows;
            }
            const effectiveUser = contextUser ?? this.CurrentUser;
            const hookParams = {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: `Entity='${safeEntityName}' AND RecordID='${safeRecordID}'`,
                ResultType: 'simple' as const,
            };
            let hookResult: RunViewResult<RecordChange> = {
                Success: true,
                Results: rows,
                RowCount: rows.length,
                TotalRowCount: rows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            for (const hook of hooks) {
                hookResult = (await hook(hookParams, hookResult, effectiveUser, this)) as RunViewResult<RecordChange>;
                if (!hookResult.Success) {
                    LogError(
                        `DatabaseProviderBase.GetRecordChanges: PostRunView hook failed for '${entityName}' (${compositeKey.ToConcatenatedString()}): ${hookResult.ErrorMessage || 'unknown error'}`,
                    );
                    return [];
                }
            }
            return hookResult.Results ?? [];
        } catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**************************************************************************/
    // END ---- Record Changes
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Record Favorites
    /**************************************************************************/

    /**
     * Checks if a record is marked as a favorite for a given user.
     */
    public async GetRecordFavoriteStatus(userId: string, entityName: string, compositeKey: CompositeKey, contextUser?: UserInfo): Promise<boolean> {
        const id = await this.GetRecordFavoriteID(userId, entityName, compositeKey, contextUser);
        return id !== null;
    }

    /**
     * Gets the favorite record ID if the record is a favorite for the given user, null otherwise.
     */
    public async GetRecordFavoriteID(userId: string, entityName: string, compositeKey: CompositeKey, contextUser?: UserInfo): Promise<string | null> {
        try {
            const schema = this.MJCoreSchemaName;
            const safeUserId = userId.replace(/'/g, "''");
            const safeEntityName = entityName.replace(/'/g, "''");
            const safeRecordID = compositeKey.Values().replace(/'/g, "''");
            const sSQL = `SELECT ${this.QuoteIdentifier('ID')} FROM ${this.QuoteSchemaAndView(schema, 'vwUserFavorites')} WHERE ${this.QuoteIdentifier('UserID')}='${safeUserId}' AND ${this.QuoteIdentifier('Entity')}='${safeEntityName}' AND ${this.QuoteIdentifier('RecordID')}='${safeRecordID}'`;
            const result = await this.ExecuteSQL<Record<string, unknown>>(sSQL, undefined, undefined, contextUser);
            if (result && result.length > 0) return result[0].ID as string;
            return null;
        } catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**
     * Creates or deletes a user favorite record for the specified entity record.
     * Uses GetEntityObject and BaseEntity CRUD methods (no entity-specific type imports needed).
     */
    public async SetRecordFavoriteStatus(
        userId: string,
        entityName: string,
        compositeKey: CompositeKey,
        isFavorite: boolean,
        contextUser: UserInfo
    ): Promise<void> {
        try {
            const currentFavoriteId = await this.GetRecordFavoriteID(userId, entityName, compositeKey);
            if ((currentFavoriteId === null && !isFavorite) || (currentFavoriteId !== null && isFavorite)) return;

            const e = this.EntityByName(entityName);
            const ufEntity: BaseEntity = await this.GetEntityObject('MJ: User Favorites', contextUser || this.CurrentUser);
            if (currentFavoriteId !== null) {
                // delete the record since we are setting isFavorite to FALSE
                await ufEntity.InnerLoad(CompositeKey.FromID(currentFavoriteId));
                if (await ufEntity.Delete()) return;
                else throw new Error(`Error deleting user favorite`);
            } else {
                // create the record since we are setting isFavorite to TRUE
                ufEntity.NewRecord();
                ufEntity.Set('EntityID', e.ID);
                ufEntity.Set('RecordID', compositeKey.Values());
                ufEntity.Set('UserID', userId);
                if (await ufEntity.Save()) return;
                else throw new Error(`Error saving user favorite`);
            }
        } catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**************************************************************************/
    // END ---- Record Favorites
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Record Dependencies
    /**************************************************************************/

    /**
     * High-volume system audit/telemetry entities excluded when `options.IncludeSystemEntities === false`.
     */
    private static readonly _systemDependencyEntityNames: ReadonlySet<string> = new Set([
        'mj: record changes',
        'mj: audit logs',
        'mj: user record logs',
        'mj: user recordaccess',
        'mj: entity record documents',
    ]);

    /**
     * Normalizes `(contextUserOrOptions, options)` so callers can invoke `GetRecordDependencies`
     * with either `(entityName, key, options)` or `(entityName, key, contextUser, options)`.
     */
    protected resolveRecordDependencyArgs(
        contextUserOrOptions?: UserInfo | GetRecordDependenciesOptions,
        options?: GetRecordDependenciesOptions
    ): { contextUser?: UserInfo; options?: GetRecordDependenciesOptions } {
        if (options !== undefined) {
            return { contextUser: contextUserOrOptions as UserInfo | undefined, options };
        }
        if (!contextUserOrOptions) {
            return { contextUser: undefined, options: undefined };
        }
        if (
            contextUserOrOptions instanceof UserInfo ||
            'UserRoles' in contextUserOrOptions ||
            'Email' in contextUserOrOptions
        ) {
            return { contextUser: contextUserOrOptions as UserInfo, options: undefined };
        }
        return { contextUser: undefined, options: contextUserOrOptions as GetRecordDependenciesOptions };
    }

    /**
     * Determines whether `relatedEntity` should be included in a record dependency scan
     * based on `options` (`IncludeSystemEntities`, `EntityNames`) and `contextUser` read permissions.
     */
    protected shouldIncludeDependencyEntity(
        relatedEntity: EntityInfo,
        options?: GetRecordDependenciesOptions,
        contextUser?: UserInfo
    ): boolean {
        if (!this.shouldIncludeDependencyEntityName(relatedEntity.Name, options)) {
            return false;
        }
        if (contextUser && typeof relatedEntity.CheckPermissions === 'function') {
            if (!relatedEntity.CheckPermissions(contextUser, EntityPermissionType.Read, false)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Checks name-based dependency filters (`IncludeSystemEntities` and `EntityNames`)
     * when only the entity name is available.
     */
    protected shouldIncludeDependencyEntityName(
        relatedEntityName: string,
        options?: GetRecordDependenciesOptions
    ): boolean {
        const normalizedName = relatedEntityName.trim().toLowerCase();
        if (options?.IncludeSystemEntities === false) {
            if (DatabaseProviderBase._systemDependencyEntityNames.has(normalizedName)) {
                return false;
            }
        }
        if (options?.EntityNames && options.EntityNames.length > 0) {
            const allowed = options.EntityNames.some(n => n.trim().toLowerCase() === normalizedName);
            if (!allowed) {
                return false;
            }
        }
        return true;
    }

    /**
     * Resolves an `EntityDependency[] | string` argument to an `EntityDependency[]` array.
     * Supports passing either a pre-resolved `EntityDependency[]` list or an `entityName` string.
     */
    protected resolveEntityDependencies(entityDependenciesOrName: EntityDependency[] | string): EntityDependency[] {
        if (Array.isArray(entityDependenciesOrName)) {
            return entityDependenciesOrName;
        }
        const eName = entityDependenciesOrName.trim().toLowerCase();
        const result: EntityDependency[] = [];
        for (const re of this.Entities) {
            const relatedFields = re.Fields.filter(
                f => f.RelatedEntity?.trim().toLowerCase() === eName && (!f.EntityIDFieldName || f.EntityIDFieldName.trim().length === 0)
            );
            for (const f of relatedFields) {
                result.push({
                    EntityName: entityDependenciesOrName,
                    RelatedEntityName: re.Name,
                    FieldName: f.Name,
                });
            }
        }
        return result;
    }

    /**
     * Selects `relatedEntity.BaseTable` when `BaseTable` is defined, the entity is not virtual,
     * and all referenced columns (`PrimaryKeys` plus `referencedFieldNames`) are physical (`!f.IsVirtual`).
     * Falls back to `relatedEntity.BaseView` when any referenced column is virtual or `BaseTable` is absent.
     */
    protected resolveDependencySourceObject(relatedEntity: EntityInfo, referencedFieldNames: string[]): string {
        if (!relatedEntity.BaseTable || relatedEntity.BaseTable.trim().length === 0 || relatedEntity.VirtualEntity) {
            return relatedEntity.BaseView;
        }
        if (relatedEntity.PrimaryKeys?.some(pk => pk.IsVirtual === true)) {
            return relatedEntity.BaseView;
        }
        for (const fieldName of referencedFieldNames) {
            const field = relatedEntity.Fields?.find(
                f => f.Name?.trim().toLowerCase() === fieldName?.trim().toLowerCase()
            );
            if (field?.IsVirtual === true) {
                return relatedEntity.BaseView;
            }
        }
        return relatedEntity.BaseTable;
    }

    /**
     * Returns a list of record-level dependencies — records in other entities linked to
     * the specified entity/record via foreign keys (hard links) or EntityIDFieldName
     * soft links. Uses abstract SQL builders for dialect-specific query generation.
     *
     * @param entityName The entity name to check
     * @param compositeKey The primary key(s) of the record
     * @param contextUser Optional context user (or options when called with 3 args)
     * @param options Optional filtering options (`LinkType`, `IncludeSystemEntities`, `EntityNames`)
     */
    public async GetRecordDependencies(
        entityName: string,
        compositeKey: CompositeKey,
        contextUser?: UserInfo | GetRecordDependenciesOptions,
        options?: GetRecordDependenciesOptions
    ): Promise<RecordDependency[]> {
        try {
            const { contextUser: resolvedUser, options: resolvedOptions } = this.resolveRecordDependencyArgs(contextUser, options);
            const recordDependencies: RecordDependency[] = [];

            // Validate up front. Reporting "no dependencies" for an entity we cannot resolve would be
            // indistinguishable, to a caller about to delete a record, from "this record is safe to
            // delete" - the same failure mode as skipping the soft-link query altogether.
            const sourceEntity = this.EntityByName(entityName);
            if (!sourceEntity) {
                throw new Error(`Entity ${entityName} not found in metadata`);
            }

            if (resolvedUser && !WellKnownUserSource.Instance.IsSystemUser(resolvedUser)) {
                if (typeof sourceEntity.CheckPermissions === 'function' && !sourceEntity.CheckPermissions(resolvedUser, EntityPermissionType.Read, false)) {
                    throw new Error(`User does not have Read permission on entity ${entityName}`);
                }
                const sourceRecord = await this.GetEntityObject(entityName, resolvedUser);
                if (sourceRecord && typeof sourceRecord.InnerLoad === 'function') {
                    const sourceVisible = await sourceRecord.InnerLoad(compositeKey);
                    if (!sourceVisible) {
                        return recordDependencies;
                    }
                }
            }

            const linkType = resolvedOptions?.LinkType ?? 'both';

            let hardSQL = '';
            if (linkType === 'both' || linkType === 'hard') {
                const rawEntityDependencies: EntityDependency[] = await this.GetEntityDependencies(entityName);
                const entityDependencies = rawEntityDependencies.filter((dep) => {
                    const relEntity = this.EntityByName(dep.RelatedEntityName);
                    if (relEntity) {
                        return this.shouldIncludeDependencyEntity(relEntity, resolvedOptions, resolvedUser);
                    }
                    return this.shouldIncludeDependencyEntityName(dep.RelatedEntityName, resolvedOptions);
                });
                // Deliberately NO early return when there are no hard (foreign key) dependents. An entity
                // whose only dependents are polymorphic EntityID/RecordID links is precisely the case the
                // soft-link query exists to serve, and returning here skipped building it entirely.
                hardSQL = entityDependencies.length > 0
                    ? this.BuildHardLinkDependencySQL(entityDependencies, compositeKey, resolvedOptions, resolvedUser)
                    : '';
            }

            const softSQL =
                linkType === 'both' || linkType === 'soft'
                    ? this.BuildSoftLinkDependencySQL(entityName, compositeKey, resolvedOptions, resolvedUser)
                    : '';
            const sSQL = [hardSQL, softSQL].filter(s => s.length > 0).join(' UNION ALL ');

            if (!sSQL) return recordDependencies;

            const result = await this.ExecuteSQL<Record<string, unknown>>(sSQL, undefined, undefined, resolvedUser);
            if (!result || result.length === 0) return recordDependencies;

            return this.parseRecordDependencyResults(result).filter((dep) => {
                const relEntity = this.EntityByName(dep.RelatedEntityName);
                if (relEntity) {
                    return this.shouldIncludeDependencyEntity(relEntity, resolvedOptions, resolvedUser);
                }
                return this.shouldIncludeDependencyEntityName(dep.RelatedEntityName, resolvedOptions);
            });
        } catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**
     * The value to write into a dependent record's link column so it points at the surviving record
     * of a merge.
     *
     * The two kinds of link store their target differently, and writing the wrong one is silent: a
     * hard foreign key holds the bare primary key value, while a polymorphic `RecordID` column holds
     * the canonical `ID|<guid>` encoding produced by {@link CompositeKey.ToRecordID}. Writing a bare
     * value into a `RecordID` column leaves a pointer that resolves to nothing *and* re-introduces
     * the second encoding this work exists to eliminate - so it would corrupt exactly the rows the
     * merge was supposed to preserve.
     *
     * Separated from `MergeRecords` so the choice is directly testable, since nothing about the
     * resulting row makes the mistake visible after the fact.
     */
    protected ResolveMergeLinkValue(dependency: RecordDependency, survivingRecordKey: CompositeKey): unknown {
        return dependency.IsSoftLink ? survivingRecordKey.ToRecordID() : survivingRecordKey.GetValueByIndex(0);
    }

    /**
     * Parses raw SQL results from dependency queries into RecordDependency objects.
     */
    private parseRecordDependencyResults(result: Record<string, unknown>[]): RecordDependency[] {
        const recordDependencies: RecordDependency[] = [];
        for (const r of result) {
            // PrimaryKeyValue is the key of the *dependent* record - the row that holds the link - so it
            // is the RelatedEntity's key, and that is the entity whose primary key columns it must be
            // mapped onto. Consumers use it that way too (record merge loads it as RelatedEntityName).
            const relatedEntityInfo = this.EntityByName(r.RelatedEntityName as string);
            if (!relatedEntityInfo) {
                throw new Error(`Entity ${r.RelatedEntityName} not found in metadata`);
            }

            const depCompositeKey: CompositeKey = new CompositeKey();
            const pkeys: Record<string, unknown> = {};
            const keyValues = (r.PrimaryKeyValue as string).split(CompositeKey.DefaultFieldDelimiter);
            keyValues.forEach((kv) => {
                const parts = kv.split(CompositeKey.DefaultValueDelimiter);
                // Everything after the first delimiter is the value, so a key value containing the
                // delimiter survives instead of being truncated.
                pkeys[parts[0]] = parts.slice(1).join(CompositeKey.DefaultValueDelimiter);
            });
            depCompositeKey.LoadFromEntityInfoAndRecord(relatedEntityInfo, pkeys);

            const fieldName = r.FieldName as string;
            const fieldInfo = relatedEntityInfo.Fields?.find(
                (f) => f.Name?.trim().toLowerCase() === fieldName?.trim().toLowerCase()
            );
            const fieldDisplayName = fieldInfo
                ? (fieldInfo.DisplayNameOrName || fieldInfo.DisplayName || fieldInfo.Name)
                : undefined;

            recordDependencies.push({
                EntityName: r.EntityName as string,
                RelatedEntityName: r.RelatedEntityName as string,
                FieldName: fieldName,
                FieldDisplayName: fieldDisplayName,
                PrimaryKey: depCompositeKey,
                // Both dialects emit this literal on every row of the union: 1/true for the polymorphic
                // branch, 0/false for the foreign key branch.
                IsSoftLink: r.IsSoftLink === true || r.IsSoftLink === 1,
                EntityIDFieldName: (r.EntityIDFieldName as string) ?? undefined,
            });
        }
        return recordDependencies;
    }

    /**************************************************************************/
    // END ---- Record Dependencies
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Save/Delete Virtual Hooks
    // Subclasses override these to inject provider-specific behavior
    // (entity actions, AI actions, encryption, ISA propagation, etc.)
    // Default implementations are no-ops so lightweight providers work out of the box.
    /**************************************************************************/

    /**
     * Called during Save before any SQL is executed to run validation-type entity actions.
     * Return a non-empty string to abort the save with that message; return null to proceed.
     * SQL Server overrides this to delegate to HandleEntityActions('validate', ...).
     */
    protected async OnValidateBeforeSave(_entity: BaseEntity, _user: UserInfo, _context: SaveContext): Promise<string | null> {
        return null;
    }

    /**
     * Called before the save SQL is executed.
     * SQL Server overrides this to fire before-save entity actions and AI actions.
     */
    protected async OnBeforeSaveExecute(_entity: BaseEntity, _user: UserInfo, _options: EntitySaveOptions, _context: SaveContext): Promise<void> {
        /* no-op by default */
    }

    /**
     * Returns true when `Save()` must enlist {@link OnDurableAfterSaveExecute} transactionally
     * (wrapping direct saves in an {@link EntityTransactionScope}, and awaiting durable action
     * submission inside `TransactionGroup` save callbacks before group completion).
     *
     * Default: `false` (zero extra transaction overhead on ordinary entity saves).
     */
    protected async ShouldEnlistSaveInTransaction(
        _entity: BaseEntity,
        _user: UserInfo,
        _options: EntitySaveOptions,
        _isNewRecord: boolean,
    ): Promise<boolean> {
        return false;
    }

    /**
     * Returns true when an UPDATE on the direct `Save()` path should run {@link CheckUpdateConcurrency}
     * inside an {@link EntityTransactionScope} before executing the update SQL.
     *
     * Default: `false`. Overridden by `GenericDatabaseProvider` when `ConcurrencyCheck` is `'log'` or `'enforce'`.
     */
    protected ShouldCheckUpdateConcurrency(
        _entity: BaseEntity,
        _options: EntitySaveOptions,
    ): boolean {
        return false;
    }

    /**
     * Performs a locked row read and field-level concurrency check inside the save transaction scope
     * before the UPDATE statement runs.
     *
     * Returns `true` when the save should proceed, or `false` when the save is rejected (in `'enforce'`
     * mode, after populating `entityResult.Message`, `entityResult.ConcurrencyConflict`, and
     * `entityResult.Success = false`).
     */
    protected async CheckUpdateConcurrency(
        _entity: BaseEntity,
        _user: UserInfo,
        _options: EntitySaveOptions,
        _entityResult: BaseEntityResult,
    ): Promise<boolean> {
        return true;
    }

    /**
     * The `TransactionGroup` counterpart of {@link CheckUpdateConcurrency}, called when an UPDATE is
     * queued into a group. The values the check compares (each changed field's baseline and new
     * value) are captured now, when the save's SQL is generated; the returned function performs the
     * locked row read and comparison later, inside the group's transaction before any of the
     * group's statements run.
     *
     * The returned function resolves `true` when the save may proceed, or `false` when it is
     * rejected (after populating `entityResult` the same way {@link CheckUpdateConcurrency} does).
     *
     * Default: `null`, meaning no check (and no extra work at submit).
     */
    protected PrepareQueuedUpdateConcurrencyCheck(
        _entity: BaseEntity,
        _user: UserInfo,
        _options: EntitySaveOptions,
        _entityResult: BaseEntityResult,
    ): (() => Promise<boolean>) | null {
        return null;
    }

    /**
     * Awaited immediately after the save SQL succeeds (inside direct `Save()`'s
     * {@link EntityTransactionScope} before commit, or inside a `TransactionGroup` item's completion
     * callback after hydrating DB-generated PKs and before {@link OnAfterSaveExecute}) when
     * {@link ShouldEnlistSaveInTransaction} returned `true`.
     * Used by `GenericDatabaseProvider` to enlist durable after-save entity actions atomically in the
     * same SQL transaction as the entity write.
     */
    protected async OnDurableAfterSaveExecute(
        _entity: BaseEntity,
        _user: UserInfo,
        _options: EntitySaveOptions,
        _context: SaveContext,
    ): Promise<void> {
        /* no-op by default */
    }

    /**
     * Called after a successful save (both direct and transaction-callback paths).
     * Intentionally synchronous (fire-and-forget) — SQL Server overrides to dispatch
     * after-save entity actions and AI actions without awaiting.
     */
    protected OnAfterSaveExecute(_entity: BaseEntity, _user: UserInfo, _options: EntitySaveOptions, _context: SaveContext): void {
        /* no-op by default */
    }

    /**
     * Called before the delete SQL is executed.
     * SQL Server overrides to fire before-delete entity actions and AI actions.
     */
    protected async OnBeforeDeleteExecute(_entity: BaseEntity, _user: UserInfo, _options: EntityDeleteOptions): Promise<void> {
        /* no-op by default */
    }

    /**
     * Called after a successful delete.
     * Intentionally synchronous — see OnAfterSaveExecute.
     */
    protected OnAfterDeleteExecute(_entity: BaseEntity, _user: UserInfo, _options: EntityDeleteOptions): void {
        /* no-op by default */
    }

    /**
     * Post-processes rows returned by a save/load SQL operation.
     * SQL Server overrides to handle datetimeoffset conversion and field decryption.
     * Default: returns rows unchanged.
     */
    protected async PostProcessRows(rows: Record<string, unknown>[], _entityInfo: EntityInfo, _user: UserInfo): Promise<Record<string, unknown>[]> {
        return rows;
    }

    /**
     * Called after a direct (non-transaction) save succeeds, before the result is returned
     * to the caller and loaded into the entity via finalizeSave().
     *
     * ## Post-Save Patch Mechanism
     *
     * This hook can optionally return a `Record<string, unknown>` containing field values
     * that should be patched onto the SP result row before it is loaded into the entity.
     * This solves a timing problem: the SP result is captured before OnSaveCompleted runs,
     * so any data created by post-save hooks (e.g., geocoding writing to a JOINed table)
     * would be stale in the returned entity without this patch.
     *
     * ### How it works:
     * 1. The SP executes and returns `result[0]` with the current view data
     * 2. `OnSaveCompleted` runs post-save logic (geocoding, ISA propagation, etc.)
     * 3. If this method returns a non-null Record, those key/value pairs are merged
     *    onto `result[0]` via `Object.assign()`, overwriting stale values
     * 4. The patched result is then returned to BaseEntity.finalizeSave() which calls
     *    SetMany() to load the corrected data into the entity
     *
     * ### Example — Geocoding patch:
     * After geocoding updates RecordGeoCode, the new lat/lng are returned as patches
     * for the `__mj_Latitude` and `__mj_Longitude` virtual fields that come from the
     * RecordGeoCode JOIN in the entity's base view. Without this patch, those fields
     * would contain the pre-geocoding values until the next query.
     *
     * ### Guidelines for subclass implementors:
     * - Return `null` if no patches are needed (default behavior)
     * - Only include fields that were actually changed by your post-save logic
     * - Always call `await super.OnSaveCompleted(...)` and merge its patches with yours
     * - Patches are shallow-merged via Object.assign — last writer wins for each key
     *
     * @returns Patch fields to apply to the SP result, or null if no patches needed
     */
    protected async OnSaveCompleted(entity: BaseEntity, saveSQLResult: SaveSQLResult, user: UserInfo, options: EntitySaveOptions, _context: SaveContext): Promise<Record<string, unknown> | null> {
        // ISA overlapping-subtype record-change propagation is DB-agnostic: if the save SQL
        // generation populated `overlappingChangeData` in extraData and the entity tracks
        // record changes across multiple subtypes, fan the change record out to siblings.
        //
        // No explicit `connectionSource` is supplied: the sibling writes must land in the same
        // transaction as the save that triggered them, and that is exactly what happens by default
        // — every ExecuteSQL call without an explicit source runs on the provider's ambient
        // transaction, which BeginEntityTransaction() opened (or joined) for this unit of work.
        const overlappingChangeData = saveSQLResult.extraData?.overlappingChangeData as
            | { changesJSON: string; changesDescription: string }
            | undefined;
        if (
            overlappingChangeData &&
            entity.EntityInfo.AllowMultipleSubtypes &&
            entity.EntityInfo.TrackRecordChanges
        ) {
            await this.PropagateRecordChangesToSiblings(
                entity.EntityInfo,
                overlappingChangeData,
                entity.PrimaryKey.Values(),
                user?.ID ?? '',
                options.ISAActiveChildEntityName,
                undefined,
                entity.CloneContext ? 'Clone' : entity.SyncContext ? 'Sync' : 'Internal',
                entity.CloneContext
                    ? SerializeCloneChangeContext(entity.CloneContext)
                    : entity.SyncContext
                      ? SerializeSyncChangeContext(entity.SyncContext)
                      : null,
                entity.SyncContext?.IntegrationID ?? null,
            );
        }
        return null;
    }

    /**
     * Called before starting a save/delete SQL operation to pause background metadata refresh.
     * SQL Server overrides to set _bAllowRefresh = false.
     */
    protected OnSuspendRefresh(): void { /* no-op */ }

    /**
     * Called after a save/delete SQL operation completes (success or failure) to resume refresh.
     */
    protected OnResumeRefresh(): void { /* no-op */ }

    /**
     * Returns provider-specific extra data to attach to a TransactionItem.
     * SQL Server overrides to include { dataSource: this._pool }.
     */
    protected GetTransactionExtraData(_entity: BaseEntity): Record<string, unknown> {
        return {};
    }

    /**
     * Builds the ExecuteSQLOptions for a Save operation.
     * SQL Server overrides to add connectionSource for IS-A shared transactions.
     */
    protected BuildSaveExecuteOptions(entity: BaseEntity, sqlDetails: SaveSQLResult): ExecuteSQLOptions {
        const opts: ExecuteSQLOptions = {
            isMutation: true,
            stampUserAudit: entity.EntityInfo.HasUserAuditFields,
            description: `Save ${entity.EntityInfo.Name}`,
        };
        // Always offer the record-change-free form to the SQL logger, not only when the
        // entity tracks record changes: it is also the replay-safe form of a create for
        // migration recordings (MemberJunction/MJ#4503). Execution still uses fullSQL.
        if ('simpleSQL' in sqlDetails) {
            Object.defineProperty(opts, 'simpleSQLFallback', {
                enumerable: true,
                configurable: true,
                get(): string | undefined {
                    return sqlDetails.simpleSQL || undefined;
                },
            });
        }
        if ('literalSQL' in sqlDetails) {
            Object.defineProperty(opts, 'literalSQL', {
                enumerable: true,
                configurable: true,
                get(): string | undefined {
                    return sqlDetails.literalSQL || undefined;
                },
            });
        }
        return opts;
    }

    /**
     * Builds the ExecuteSQLOptions for a Delete operation.
     */
    protected BuildDeleteExecuteOptions(entity: BaseEntity, sqlDetails: DeleteSQLResult): ExecuteSQLOptions {
        const opts: ExecuteSQLOptions = {
            isMutation: true,
            // Deleting a non-audited parent with CascadeDeletes === true invokes spUpdate* on
            // child entities (to null nullable FKs) which may themselves track __mj_UpdatedByUserID.
            stampUserAudit: entity.EntityInfo.HasUserAuditFields || entity.EntityInfo.CascadeDeletes,
            description: `Delete ${entity.EntityInfo.Name}`,
        };
        if (entity.EntityInfo.TrackRecordChanges && 'simpleSQL' in sqlDetails) {
            Object.defineProperty(opts, 'simpleSQLFallback', {
                enumerable: true,
                configurable: true,
                get(): string | undefined {
                    return sqlDetails.simpleSQL || undefined;
                },
            });
        }
        if ('literalSQL' in sqlDetails) {
            Object.defineProperty(opts, 'literalSQL', {
                enumerable: true,
                configurable: true,
                get(): string | undefined {
                    return sqlDetails.literalSQL || undefined;
                },
            });
        }
        return opts;
    }

    /**
     * Validates the result of a delete SQL execution by checking that the returned
     * primary keys match the entity being deleted.
     * SQL Server overrides to handle the multi-result-set case (CASCADE deletes).
     */
    protected ValidateDeleteResult(entity: BaseEntity, rawResult: Record<string, unknown>[], entityResult: BaseEntityResult): boolean {
        if (!rawResult || rawResult.length === 0) return false;
        const deletedRecord = rawResult[0];
        for (const key of entity.PrimaryKeys) {
            if (key.Value !== deletedRecord[key.Name]) {
                entityResult.Message = `Delete failed: record with primary key ${key.Name}=${key.Value} not found`;
                return false;
            }
        }
        return true;
    }

    /**************************************************************************/
    // END ---- Save/Delete Virtual Hooks
    /**************************************************************************/

    /**************************************************************************/
    // START ---- RunView/RunQuery Shared Helpers
    /**************************************************************************/

    /**
     * Validates a user-provided SQL clause (WHERE, ORDER BY, etc.) to prevent SQL injection.
     * The clause is read with this provider's SQL dialect. It is rejected when it contains a
     * comment, text that cannot be read the way the database reads it, a forbidden keyword
     * (INSERT, UPDATE, DELETE, EXEC, DROP, UNION, etc.), a semicolon, or an `xp_` name.
     * String literals and quoted identifiers are not checked for keywords.
     *
     * @param clause The SQL clause to validate
     * @returns true if the clause is safe, false if it contains forbidden patterns
     */
    protected ValidateUserProvidedSQLClause(clause: string): boolean {
        // 🚨 SECURITY: this uses the SHARED scanner in @memberjunction/global, which reads quotes,
        // [bracket] and "double-quoted" identifiers, comments, and PostgreSQL E'…' and $$…$$ strings
        // the way this provider's database does, and refuses text it cannot classify. Do NOT inline
        // a regex here: this screen and SQLExpressionValidator must read SQL the same way.
        const scan = ScanSQLForScreening(clause, this.PlatformKey);
        if (!scan.Classified || scan.CommentCount > 0) return false;
        const lowerClause = scan.Code.toLowerCase();

        const forbiddenPatterns: RegExp[] = [
            /\binsert\b/, /\bupdate\b/, /\bdelete\b/,
            /\bexec\b/, /\bexecute\b/, /\bdrop\b/,
            /--/, /\/\*/, /\*\//, /\bunion\b/, /;/,
            // Time-based blind injection vector — no legitimate filter/order-by clause uses WAITFOR.
            /\bwaitfor\b/,
        ];

        for (const pattern of forbiddenPatterns) {
            if (pattern.test(lowerClause)) return false;
        }
        // Extended stored procedures are names, so a quoted name such as [xp_cmdshell] is checked too.
        return !/\bxp_/.test(scan.CodeWithIdentifiers.toLowerCase());
    }

    /**
     * Checks that the given user has read permissions on the specified entity.
     * Throws if the user lacks CanRead permission.
     *
     * @param entityName The entity to check permissions for
     * @param contextUser The user whose permissions to check
     * @throws Error if contextUser is null, entity is not found, or user lacks read permission. The
     * read-permission error is marked with {@link MarkClientSafeRefusal}: its message names only the
     * caller's own email and the entity they asked for.
     */
    protected CheckUserReadPermissions(entityName: string, contextUser: UserInfo): void {
        const entityInfo = this.EntityByName(entityName);
        if (!contextUser) throw new Error('contextUser is null');
        if (entityInfo) {
            const userPermissions = entityInfo.GetUserPermisions(contextUser);
            if (!userPermissions.CanRead)
                throw MarkClientSafeRefusal(new Error(
                    'User ' + contextUser.Email + ' does not have read permissions on ' + entityInfo.Name,
                ));
        } else {
            throw new Error('Entity not found in metadata');
        }
    }

    /**
     * Builds and validates an aggregate SQL query from the provided aggregate expressions.
     * Uses SQLExpressionValidator from @memberjunction/global for injection prevention.
     * Uses QuoteIdentifier/QuoteSchemaAndView for dialect-neutral SQL generation.
     *
     * @param aggregates Array of aggregate expressions to validate and build
     * @param entityInfo Entity metadata for field reference validation
     * @param schemaName Schema name for the entity
     * @param baseView Base view name for the entity
     * @param whereSQL WHERE clause to apply (without the WHERE keyword)
     * @returns Object with aggregateSQL string and any validation errors
     */
    protected BuildAggregateSQL(
        aggregates: { expression: string; alias?: string }[],
        entityInfo: EntityInfo,
        schemaName: string,
        baseView: string,
        whereSQL: string,
    ): { aggregateSQL: string | null; validationErrors: AggregateResult[] } {
        if (!aggregates || aggregates.length === 0) {
            return { aggregateSQL: null, validationErrors: [] };
        }

        const validator = SQLExpressionValidator.Instance;
        const validationErrors: AggregateResult[] = [];
        const validExpressions: string[] = [];
        const fieldNames = entityInfo.Fields.map((f) => f.Name);

        for (let i = 0; i < aggregates.length; i++) {
            const agg = aggregates[i];
            const alias = agg.alias || agg.expression;
            const result = validator.validate(agg.expression, {
                context: 'aggregate',
                entityFields: fieldNames,
                Dialect: this.PlatformKey,
            });

            if (!result.valid) {
                validationErrors.push({
                    expression: agg.expression,
                    alias: alias,
                    value: null,
                    error: result.error || 'Validation failed',
                });
            } else {
                validExpressions.push(agg.expression + ' AS ' + this.QuoteIdentifier('Agg_' + i));
            }
        }

        if (validExpressions.length === 0) {
            return { aggregateSQL: null, validationErrors };
        }

        let aggregateSQL = 'SELECT ' + validExpressions.join(', ') + ' FROM ' + this.QuoteSchemaAndView(schemaName, baseView);
        if (whereSQL && whereSQL.length > 0) {
            aggregateSQL += ' WHERE ' + whereSQL;
        }
        return { aggregateSQL, validationErrors };
    }

    /**
     * Executes an aggregate query and maps results back to the original expressions.
     *
     * @param aggregateSQL The SQL query to execute (from BuildAggregateSQL)
     * @param aggregates Original aggregate expression definitions
     * @param validationErrors Any validation errors from BuildAggregateSQL
     * @param contextUser User context for query execution
     * @returns Array of AggregateResult objects with execution time
     */
    protected async ExecuteAggregateQuery(
        aggregateSQL: string | null,
        aggregates: { expression: string; alias?: string }[],
        validationErrors: AggregateResult[],
        contextUser?: UserInfo,
    ): Promise<{ results: AggregateResult[]; executionTime: number }> {
        const startTime = Date.now();

        if (!aggregateSQL) {
            return { results: validationErrors, executionTime: 0 };
        }

        try {
            const queryResult = await this.ExecuteSQL<Record<string, unknown>>(aggregateSQL, undefined, undefined, contextUser);
            const executionTime = Date.now() - startTime;

            if (!queryResult || queryResult.length === 0) {
                const nullResults = aggregates
                    .filter((_, i) => !validationErrors.some((e) => e.expression === aggregates[i].expression))
                    .map((agg) => ({
                        expression: agg.expression,
                        alias: agg.alias || agg.expression,
                        value: null,
                        error: undefined,
                    }));
                return { results: [...validationErrors, ...nullResults], executionTime };
            }

            const row = queryResult[0];
            const results: AggregateResult[] = [];
            let validExprIndex = 0;

            for (let i = 0; i < aggregates.length; i++) {
                const agg = aggregates[i];
                const alias = agg.alias || agg.expression;
                const validationError = validationErrors.find((e) => e.expression === agg.expression);
                if (validationError) {
                    results.push(validationError);
                } else {
                    const value = row['Agg_' + validExprIndex];
                    results.push({
                        expression: agg.expression,
                        alias: alias,
                        value: (value ?? null) as number | string | Date | boolean | null,
                        error: undefined,
                    });
                    validExprIndex++;
                }
            }
            return { results, executionTime };
        } catch (error) {
            const executionTime = Date.now() - startTime;
            const errorMessage = error instanceof Error ? error.message : String(error);
            const errorResults = aggregates.map((agg) => ({
                expression: agg.expression,
                alias: agg.alias || agg.expression,
                value: null,
                error: errorMessage,
            }));
            return { results: errorResults, executionTime };
        }
    }

    /**
     * Rewrites table-qualified outer entity or IS-A parent column references inside an RLS
     * WHERE clause (for example `[Artifact].[DelegateRecordUUID]` or `"Artifact"."DelegateRecordUUID"`)
     * so they bind against the target query's outer `FROM` relation (such as `entityInfo.BaseView`).
     *
     * Base implementation returns `rlsClause` unchanged; {@link GenericDatabaseProvider} overrides
     * this with dialect-aware AST rewriting.
     */
    public RewriteRowFilterForTargetRelation(
        rlsClause: string,
        _entityInfo: EntityInfo,
        _targetRelationName: string,
        _targetSchemaName?: string,
        _user?: UserInfo,
    ): string {
        return rlsClause;
    }

    /**
     * Builds the query that reads a record's name fields by its primary key.
     *
     * Key columns are written from the entity's metadata and key values are bound as parameters,
     * so nothing the caller supplies reaches the SQL text. When a user is given, their effective
     * read row filter (role RLS and API-key row filters) is ANDed in. A caller that gives no user
     * is trusted server code, as for a single-record Load.
     *
     * @param entityName The entity name
     * @param compositeKey The record's primary key
     * @param contextUser The acting user, whose read row filter applies
     * @returns The SQL and its parameter values, or null if the entity has no name field or the
     * key does not name the entity's primary key fields
     */
    protected BuildEntityRecordNameSQL(entityName: string, compositeKey: CompositeKey, contextUser?: UserInfo): { SQL: string; Parameters: unknown[] } | null {
        const e = this.EntityByName(entityName);
        if (!e) throw new Error('Entity ' + entityName + ' not found');

        const nameFields = this.RecordNameFieldsOf(e);
        if (nameFields.length === 0) {
            LogError('Entity ' + entityName + ' does not have a NameField, returning null');
            return null;
        }

        const keyFields = this.RecordNameKeyFieldsOf(e, compositeKey);
        if (!keyFields) {
            return null;
        }

        const conditions = keyFields.map((f, i) => this.QuoteIdentifier(f.Name) + '=' + this.BuildParameterPlaceholder(i));
        const rawRowFilter = contextUser ? e.GetEffectiveRowFilterWhereClause(contextUser, EntityPermissionType.Read, '') : '';
        const rowFilter = rawRowFilter
            ? this.RewriteRowFilterForTargetRelation(rawRowFilter, e, e.BaseView, e.SchemaName, contextUser)
            : '';
        if (rowFilter) {
            conditions.push('(' + rowFilter + ')');
        }

        // SELECT all name fields so InternalGetEntityRecordName can concatenate them
        const selectFields = nameFields.map(f => this.QuoteIdentifier(f.Name)).join(', ');
        return {
            SQL: 'SELECT ' + selectFields + ' FROM ' + this.QuoteSchemaAndView(e.SchemaName, e.BaseView) + ' WHERE ' + conditions.join(' AND '),
            Parameters: compositeKey.KeyValuePairs.map(kv => kv.Value),
        };
    }

    /**
     * The primary key field each pair of a record-name key names, in key order. Names match
     * case-insensitively. Null, after logging, when the key is empty or names a field that is not
     * one of the entity's primary keys.
     */
    protected RecordNameKeyFieldsOf(entity: EntityInfo, compositeKey: CompositeKey): EntityFieldInfo[] | null {
        const pairs = compositeKey?.KeyValuePairs ?? [];
        if (pairs.length === 0) {
            LogError(`Record name lookup on ${entity.Name}: the key names no fields`);
            return null;
        }
        const keyFields: EntityFieldInfo[] = [];
        for (const pair of pairs) {
            const name = String(pair.FieldName ?? '').trim().toLowerCase();
            const field = entity.PrimaryKeys.find(pk => pk.Name.trim().toLowerCase() === name);
            if (!field) {
                LogError(`Record name lookup on ${entity.Name}: ${JSON.stringify(pair.FieldName)} is not a primary key field`);
                return null;
            }
            keyFields.push(field);
        }
        return keyFields;
    }

    /**
     * The fields a record's display name is built from, in order: every `IsNameField` field by
     * `Sequence` (so FirstName + LastName gives "Elizabeth Rodriguez"), else the entity's single
     * `NameField`. Empty when the entity has neither.
     */
    protected RecordNameFieldsOf(entity: EntityInfo): EntityFieldInfo[] {
        const nameFields = entity.Fields
            .filter(f => f.IsNameField)
            .sort((a, b) => (a.Sequence ?? 9999) - (b.Sequence ?? 9999));
        if (nameFields.length === 0 && entity.NameField) {
            nameFields.push(entity.NameField);
        }
        return nameFields;
    }

    /**
     * Whether a user may see this entity's record names: every field the name is built from must
     * be readable to them. On an entity with field-level security on, a missing user may not,
     * because there is nobody to check against.
     */
    protected CanUserReadRecordName(entity: EntityInfo, contextUser?: UserInfo): boolean {
        if (!entity.FieldLevelSecurityApplies) {
            return true;
        }
        if (!contextUser) {
            return false;
        }
        const denied = entity.GetDeniedReadFields(contextUser);
        return this.RecordNameFieldsOf(entity).every(f => !denied.has(f.Name.trim().toLowerCase()));
    }

    /**
     * Retrieves the display name for a single entity record.
     * Uses BuildEntityRecordNameSQL for dialect-neutral SQL generation, which limits the lookup to
     * rows the acting user's read row filter allows.
     *
     * Answers with an empty string, without querying, when field-level security withholds any of
     * the name fields from the acting user — the same answer as a record that does not exist, so
     * the lookup cannot be used to tell the two apart.
     */
    protected async InternalGetEntityRecordName(
        entityName: string,
        compositeKey: CompositeKey,
        contextUser?: UserInfo,
    ): Promise<string> {
        try {
            const entity = this.EntityByName(entityName);
            if (entity && !this.CanUserReadRecordName(entity, contextUser)) {
                return '';
            }
            if (entity && IsPostRunViewProtectedEntity(entity.Name)) {
                if (!contextUser) {
                    return '';
                }
                if (!WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
                    const keyFields = this.RecordNameKeyFieldsOf(entity, compositeKey);
                    if (!keyFields) {
                        return '';
                    }
                    const pkFilter = compositeKey.KeyValuePairs.map((kv, idx) => {
                        const col = this.QuoteIdentifier(keyFields[idx].Name);
                        return `${col} = '${EscapeSQLString(String(kv.Value ?? ''))}'`;
                    }).join(' AND ');
                    const visRes = await this.RunView<Record<string, unknown>>(
                        {
                            EntityName: entity.Name,
                            ExtraFilter: pkFilter,
                            Fields: keyFields.map(f => f.Name),
                            MaxRows: 1,
                            SkipTotalRowCount: true,
                            ResultType: 'simple',
                        },
                        contextUser,
                    );
                    if (!visRes.Success || !visRes.Results || visRes.Results.length === 0) {
                        return '';
                    }
                }
            }
            const query = this.BuildEntityRecordNameSQL(entityName, compositeKey, contextUser);
            if (query) {
                const data = await this.ExecuteSQL<Record<string, unknown>>(query.SQL, query.Parameters, undefined, contextUser);
                if (data && data.length === 1) {
                    // Concatenate all returned fields with spaces (supports multi-name entities)
                    const values = Object.values(data[0])
                        .filter(v => v != null && String(v).trim() !== '')
                        .map(v => String(v));
                    return values.join(' ');
                } else {
                    LogError('Entity ' + entityName + ' record ' + compositeKey.ToString() + ' not found');
                    return '';
                }
            }
            return '';
        } catch (e) {
            LogError(e);
            return '';
        }
    }

    /**
     * Retrieves display names for multiple entity records.
     */
    protected async InternalGetEntityRecordNames(
        info: EntityRecordNameInput[],
        contextUser?: UserInfo,
    ): Promise<EntityRecordNameResult[]> {
        const results: EntityRecordNameResult[] = [];
        for (const item of info) {
            const name = await this.InternalGetEntityRecordName(item.EntityName, item.CompositeKey, contextUser);
            results.push({
                EntityName: item.EntityName,
                CompositeKey: item.CompositeKey,
                RecordName: name,
                Success: name ? true : false,
                Status: name ? 'Success' : 'Error',
            });
        }
        return results;
    }

    /**************************************************************************/
    // END ---- RunView/RunQuery Shared Helpers
    /**************************************************************************/

        /**************************************************************************/
    // START ---- Save/Delete Orchestration
    // DB-agnostic orchestration that calls abstract SQL generation + virtual hooks.
    // Both SQL Server and PostgreSQL inherit this; they only override hooks/SQL gen.
    /**************************************************************************/

    /**
     * Return the constraint name when `error` is a unique or primary key violation raised by this
     * platform's driver ('' when the name cannot be read), otherwise null. The base class knows no
     * driver, so it returns null and every failure is logged in full.
     */
    protected UniqueKeyViolationConstraint(_error: unknown): string | null {
        return null;
    }

    /**
     * Log a failed save on the server. A duplicate key is logged as one line naming the entity and
     * the constraint: the driver's error carries the whole save batch, and a caller that expects
     * duplicates (insert, then load the existing row) would otherwise write that batch to the log on
     * every attempt (#7316). The line leaves out the key values, which the error can echo and the
     * user may not be allowed to read. Every other failure is logged in full.
     */
    private logSaveFailure(error: unknown, entity: BaseEntity): void {
        const constraint = this.UniqueKeyViolationConstraint(error);
        if (constraint === null) {
            LogError(error);
            return;
        }
        const verb = entity.IsSaved ? 'Update' : 'Create';
        LogError(`${verb} of a '${entity.EntityInfo.Name}' record failed: duplicate key (constraint ${constraint || 'not named'}). The save SQL is left out of this line; the caller's result has the error.`);
    }

    /**
     * Saves an entity record — the full orchestration flow shared by all DB providers.
     *
     * 1. Permission & dirty-state checks
     * 2. Validation via OnValidateBeforeSave hook
     * 3. Before-save actions via OnBeforeSaveExecute hook
     * 4. SQL generation via GenerateSaveSQL (abstract, provider-specific)
     * 5. Execute via TransactionGroup or directly
     * 6. After-save actions via OnAfterSaveExecute hook
     * 7. Post-save cleanup via OnSaveCompleted hook (ISA propagation, etc.)
     */
    public async Save(entity: BaseEntity, user: UserInfo, options: EntitySaveOptions): Promise<{}> {
        // Explicit user ALWAYS wins over ambient RLS identity (Carry-over Item 2): whether a
        // save runs outside HTTP middleware, as System inside an end-user's request, or as an
        // end-user inside a System job, bind `user` for the duration of the save so internal SQL
        // and post-commit RunAfterCommit callbacks run under `user` and restore the outer scope.
        const ambientUser = RLSSessionContext.Instance.GetAmbientUser();
        if (user && (!ambientUser || !UUIDsEqual(ambientUser.ID, user.ID))) {
            return RLSSessionContext.Instance.RunWithUser(user, () => this.saveWithBoundContext(entity, user, options));
        }
        return this.saveWithBoundContext(entity, user, options);
    }

    private async saveWithBoundContext(entity: BaseEntity, user: UserInfo, options: EntitySaveOptions): Promise<{}> {
        const entityResult = new BaseEntityResult();
        let autoNumberTxScope: EntityTransactionScope | null = null;
        let autoNumberTxCommitted = false;
        let assignedAutoNumberFields: string[] = [];
        // Each suspend is matched by exactly one resume, whichever path (success, transaction
        // callback, or catch) gets there first: providers count suspensions, so a stray resume
        // would re-enable refresh while another save is still running.
        let refreshSuspended = false;
        const suspendRefresh = (): void => {
            refreshSuspended = true;
            this.OnSuspendRefresh();
        };
        const resumeRefresh = (): void => {
            if (refreshSuspended) {
                refreshSuspended = false;
                this.OnResumeRefresh();
            }
        };
        let transactionPreprocessingRegistered = false;
        let transactionReadyRaised = false;
        try {
            entity.RegisterTransactionPreprocessing();
            transactionPreprocessingRegistered = Boolean(entity.TransactionGroup);

            // External-data-source entities are read-only — MJ is never the system of record for
            // remote data. Refuse writes at the provider layer so the guarantee holds regardless of
            // the generated base class (ReadOnlyExternalBaseEntity covers the normal path — returning
            // false per the Save contract — before ever reaching here). This provider-level backstop
            // exists only for the edge case where a custom subclass replaces ReadOnlyExternalBaseEntity;
            // it intentionally THROWS (a hard stop for a should-never-happen misconfiguration) rather
            // than returning false, since by this point the normal read-only path has been bypassed.
            // No-op for MJ-DB entities (ExternalDataSourceID null).
            if (entity.EntityInfo.ExternalDataSourceID)
                throw new Error(`Save() not allowed for ${entity.EntityInfo.Name}: it is sourced from an external data source (read-only).`);

            const bNewRecord = !entity.IsSaved;
            if (!options) options = new EntitySaveOptions();
            const bReplay = !!options.ReplayOnly;

            const isDatabaseProvider = this.ProviderType === ProviderType.Database;
            const allowInternalDbUpdate =
                !bNewRecord &&
                options.AllowServerInternalUpdate === true &&
                isDatabaseProvider &&
                !entity.EntityInfo.VirtualEntity;
            const allowInternalDbCreate =
                bNewRecord &&
                options.AllowServerInternalCreate === true &&
                isDatabaseProvider &&
                !entity.EntityInfo.VirtualEntity;

            if (!bReplay && !bNewRecord && !entity.EntityInfo.AllowUpdateAPI) {
                if (!allowInternalDbUpdate || !user || !entity.EntityInfo.GetUserRolePermissions(user).CanUpdate) {
                    throw new Error(`UPDATE not allowed for entity ${entity.EntityInfo.Name}`);
                }
            }
            if (!bReplay && bNewRecord && !entity.EntityInfo.AllowCreateAPI) {
                if (!allowInternalDbCreate || !user || !entity.EntityInfo.GetUserRolePermissions(user).CanCreate) {
                    throw new Error(`CREATE not allowed for entity ${entity.EntityInfo.Name}`);
                }
            }

            if (entity.Dirty || options.IgnoreDirtyState || options.ReplayOnly) {
                entityResult.StartedAt = new Date();
                entityResult.Type = bNewRecord ? 'create' : 'update';

                // Build SaveContext with pre-save field state snapshot
                const saveContext: SaveContext = {
                    IsNew: bNewRecord,
                    Fields: entity.Fields.map(f => ({
                        FieldInfo: f.EntityFieldInfo,
                        WasDirty: f.Dirty,
                        OldValue: f.OldValue,
                    })),
                    State: {},
                };

                // Reads f.Value directly (framework-internal capture for record-change history) —
                // EntityField.Value does not assert active status, so no suppression is needed.
                entityResult.OriginalValues = entity.Fields.map((f) => ({ FieldName: f.Name, Value: f.Value }));
                entity.RegisterResultHistoryEntry(entityResult);

                // Step 2: Validation hook (lifecycle gates, state machine, auto-number, cross-entity policies, & provider hook)
                if (!bReplay) {
                    const gateError = EntityLifecyclePolicyEngine.Instance.CheckWritePermissionGate(
                        entity,
                        bNewRecord ? 'Create' : 'Update',
                        user,
                        true,
                    );
                    if (gateError) {
                        entityResult.Success = false;
                        entityResult.EndedAt = new Date();
                        entityResult.Message = gateError;
                        return false;
                    }

                    const lifecycleValidation = new ValidationResult();
                    lifecycleValidation.Success = true;
                    EntityLifecyclePolicyEngine.Instance.ValidateLifecycleOnEntity(entity, user, lifecycleValidation);
                    DocumentNumberingEngine.Instance.ValidateAutoNumberFields(entity, lifecycleValidation);
                    if (!lifecycleValidation.Success) {
                        entityResult.Success = false;
                        entityResult.EndedAt = new Date();
                        entityResult.Errors.push(...lifecycleValidation.Errors);
                        entityResult.Message = lifecycleValidation.Errors.map((e) => e.Message).join('; ');
                        entityResult.MessageIncludesErrors = true;
                        return false;
                    }

                    const validationMessage = await this.OnValidateBeforeSave(entity, user, saveContext);
                    if (validationMessage) {
                        entityResult.Success = false;
                        entityResult.EndedAt = new Date();
                        entityResult.Message = validationMessage;
                        return false;
                    }
                }

                // Step 2b: Row-Level Security check
                if (!bReplay) {
                    if (bNewRecord) {
                        const createRLSPass = await this.CheckCreateRLS(entity, user);
                        if (!createRLSPass) {
                            entityResult.Success = false;
                            entityResult.EndedAt = new Date();
                            entityResult.Message = `Access denied for new ${entity.EntityInfo.Name} record`;
                            throw new Error(entityResult.Message);
                        }
                    } else {
                        const updateRLSPass = await this.CheckRecordRLS(entity, user, EntityPermissionType.Update);
                        if (!updateRLSPass) {
                            entityResult.Success = false;
                            entityResult.EndedAt = new Date();
                            // Use a generic message to avoid leaking whether a record exists — distinguishing
                            // "not found" from "access denied" would let an attacker enumerate valid record IDs.
                            entityResult.Message = `Record not found or access denied for ${entity.EntityInfo.Name}`;
                            throw new Error(entityResult.Message);
                        }
                    }
                }

                // Snapshot field values before Step 3 (before-save hooks / cross-entity policy / auto-numbering).
                // If no hook mutates any field value on a new record, the 2nd CheckCreateRLS check at step 3b
                // is redundant with step 2b and can be safely skipped.
                const preHookFieldSnapshot: EntityFieldStateSnapshot[] | null = (!bReplay && bNewRecord)
                    ? this.CaptureEntityFieldSnapshot(entity)
                    : null;

                // Step 3: Before-save hook (entity actions, AI actions)
                if (!bReplay) {
                    await this.OnBeforeSaveExecute(entity, user, options, saveContext);
                }

                // Step 3a: Cross-entity policy evaluation (after RLS pre-check and before-save hooks;
                // TransactionGroup items defer batch evaluation to TransactionGroupBase.Submit())
                if (!bReplay && !entity.TransactionGroup) {
                    const crossPolicyError = await CrossEntityPolicyEngine.Instance.EnforceBeforeSave(
                        entity,
                        user,
                        this,
                        saveContext,
                    );
                    if (crossPolicyError) {
                        entityResult.Success = false;
                        entityResult.EndedAt = new Date();
                        entityResult.Message = crossPolicyError;
                        return false;
                    }
                }

                // Step 3a-ii: Scoped document auto-numbering allocation (transactional & gap-free).
                // For TransactionGroup saves, allocation is deferred to TransactionItem.PrepareBeforeSubmit
                // inside BeginGroupTransaction() so sequence locks and rollback match the group transaction.
                const deferAutoNumberToGroup =
                    !bReplay &&
                    bNewRecord &&
                    Boolean(entity.TransactionGroup) &&
                    DocumentNumberingEngine.Instance.NeedsAllocation(entity);
                if (!bReplay && bNewRecord && !entity.TransactionGroup && DocumentNumberingEngine.Instance.NeedsAllocation(entity)) {
                    if (DocumentNumberingEngine.Instance.RequiresTransactionalSave(entity.EntityInfo)) {
                        autoNumberTxScope = await this.BeginEntityTransaction();
                    }
                    assignedAutoNumberFields = await DocumentNumberingEngine.Instance.AllocateAndAssignForEntity(entity, this, user);
                }

                // Step 3b: Post-image RLS check. The pre-image/pre-hook check at step 2b
                // validates values as they exist BEFORE the before-save hooks run, which cannot
                // catch a hook that mutates a filter-referenced field afterward (e.g. reassigning
                // a row's owning organization to one the caller doesn't belong to — privilege
                // escalation, not just a leak). This runs AFTER the before-save hooks by design:
                // hooks can mutate field values, including filter-referenced ones, and the
                // authorization boundary must cover the values that actually get written.
                // When before-save hooks leave field values and dirty flags completely unchanged,
                // the second CheckCreateRLS evaluation is redundant with step 2b and safely skipped.
                if (!bReplay) {
                    if (bNewRecord) {
                        const fieldsMutated = preHookFieldSnapshot === null || this.HasEntityFieldStateMutated(entity, preHookFieldSnapshot);
                        if (fieldsMutated) {
                            const postHookCreatePass = await this.CheckCreateRLS(entity, user);
                            if (!postHookCreatePass) {
                                entityResult.Success = false;
                                entityResult.EndedAt = new Date();
                                entityResult.Message = `Access denied for new ${entity.EntityInfo.Name} record: a before-save hook produced field values that no longer pass row-level security`;
                                throw new Error(entityResult.Message);
                            }
                        }
                    } else {
                        const postImagePass = await this.CheckUpdateRLSPostImage(entity, user);
                        if (!postImagePass) {
                            entityResult.Success = false;
                            entityResult.EndedAt = new Date();
                            entityResult.Message = `Access denied: the requested changes would move this ${entity.EntityInfo.Name} record outside your permitted row scope`;
                            throw new Error(entityResult.Message);
                        }
                    }
                }

                const capturePreSaveValues = (): Record<string, unknown> | undefined => {
                    const effectiveReturnMode: EntitySaveReturnMode = options?.SaveReturnMode ?? entity.EntityInfo.SaveReturnMode;
                    // Snapshot the entity's in-memory field values at the exact point SQL parameters were bound
                    // (before awaiting ExecuteSQL). If the caller mutates the entity in memory while an async
                    // save is in flight (e.g. BaseEntitySaveQueue pipelining an INSERT + UPDATE), merging
                    // post-await entity.GetAll() would falsely mark those in-flight mutations as clean/saved.
                    const snapshot: Record<string, unknown> | undefined = IsDatestampsOnlyReturnMode(effectiveReturnMode, bNewRecord)
                        ? (entity.GetAll() as Record<string, unknown>)
                        : undefined;
                    if (snapshot && bNewRecord) {
                        // On a new record saved with 'datestamps_only', the SP does not query BaseView,
                        // so virtual non-PK fields (e.g. joined name columns) that were never set stay
                        // null. Omit them from preSaveValues so finalizeSave marks them NotLoaded=true.
                        for (const f of entity.EntityInfo.Fields) {
                            if (f.IsVirtual && !f.IsPrimaryKey && (snapshot[f.Name] === null || snapshot[f.Name] === undefined)) {
                                delete snapshot[f.Name];
                            }
                        }
                        for (const field of entity.Fields) {
                            if (field.CreateSuppressed) {
                                delete snapshot[field.Name];
                            }
                        }
                    }
                    return snapshot;
                };

                if (entity.TransactionGroup && !bReplay) {
                    // ---- Transaction Group path ----
                    // Captured before GenerateSaveSQL, matching the direct path, which checks
                    // before it generates the update.
                    const entityCheck = entity.PrepareQueuedWriteCheck(entityResult);
                    const concurrencyCheck = bNewRecord
                        ? null
                        : this.PrepareQueuedUpdateConcurrencyCheck(entity, user, options, entityResult);
                    let sqlDetails = await this.GenerateSaveSQL(entity, bNewRecord, user, options);
                    const preSaveValues = capturePreSaveValues();
                    entity.RaiseReadyForTransaction();
                    transactionReadyRaised = true;
                    suspendRefresh();

                    const extraData = this.GetTransactionExtraData(entity);
                    Object.defineProperty(extraData, 'simpleSQLFallback', {
                        get: () => sqlDetails.simpleSQL,
                        enumerable: true,
                        configurable: true,
                    });
                    extraData.entityName = entity.EntityInfo.Name;

                    type TransactionRowValue = string | number | boolean | Date | Uint8Array | object | null | undefined;
                    let hydratedPkSnapshots: Array<{ field: EntityField; state: EntityFieldState }> = [];
                    let saveCallbackSucceeded = false;
                    const txItem = new TransactionItem(
                        entity,
                        entityResult.Type === 'create' ? 'Create' : 'Update',
                        sqlDetails.literalSQL ?? sqlDetails.fullSQL,
                        sqlDetails.literalSQL ? null : (sqlDetails.parameters ?? null),
                        extraData,
                        async (transactionResult: Record<string, TransactionRowValue>, success: boolean) => {
                            resumeRefresh();
                            saveCallbackSucceeded = false;
                            entityResult.EndedAt = new Date();
                            if (success && transactionResult) {
                                if (bNewRecord) {
                                    let hydratedPk = false;
                                    hydratedPkSnapshots = [];
                                    for (const pkField of entity.EntityInfo.PrimaryKeys) {
                                        const fieldObj = entity.Fields.find((f) => f.Name === pkField.Name);
                                        if (
                                            fieldObj &&
                                            (fieldObj.Value === null || fieldObj.Value === undefined) &&
                                            transactionResult[pkField.Name] != null
                                        ) {
                                            hydratedPkSnapshots.push({ field: fieldObj, state: fieldObj.GetState() });
                                            fieldObj.ResetNeverSetFlag();
                                            fieldObj.Value = transactionResult[pkField.Name];
                                            hydratedPk = true;
                                        }
                                    }
                                    if (hydratedPk) {
                                        entity.PrimaryKey.LoadFromEntityFields(entity.PrimaryKeys);
                                    }
                                }
                                if (await this.ShouldEnlistSaveInTransaction(entity, user, options, bNewRecord)) {
                                    await this.OnDurableAfterSaveExecute(entity, user, options, saveContext);
                                }
                                if (preSaveValues) {
                                    for (const [key, val] of Object.entries(preSaveValues as Record<string, TransactionRowValue>)) {
                                        if (!(key in transactionResult)) {
                                            transactionResult[key] = val;
                                        }
                                    }
                                    Object.defineProperty(transactionResult, '__mj_preMerged', {
                                        value: true,
                                        enumerable: false,
                                        configurable: true,
                                    });
                                }
                                const patches = await this.OnSaveCompleted(entity, sqlDetails, user, options, saveContext);
                                if (patches) {
                                    Object.assign(transactionResult, patches);
                                }
                                saveCallbackSucceeded = true;
                                entityResult.Success = true;
                                entityResult.NewValues = this.MapTransactionResultToNewValues(transactionResult);
                            } else {
                                entityResult.Success = false;
                                if (!entityResult.Message) {
                                    if (transactionResult instanceof Error) {
                                        this.setCallerSafeWriteFailure(entityResult, transactionResult, entity, user, 'save', true);
                                    } else {
                                        entityResult.Message = 'Transaction Failed';
                                    }
                                }
                            }
                        },
                    );
                    txItem.OnCancel = (): void => {
                        resumeRefresh();
                        entityResult.EndedAt = new Date();
                    };
                    txItem.OnAfterCommit = (): void => {
                        if (!saveCallbackSucceeded) {
                            return;
                        }
                        hydratedPkSnapshots = [];
                        CrossEntityPolicyEngine.Instance.NotifyEntityMutated(
                            this,
                            entity,
                            bNewRecord ? 'Create' : 'Update',
                        );
                        this.OnAfterSaveExecute(entity, user, options, saveContext);
                    };
                    const revertHydratedPks = (): void => {
                        if (hydratedPkSnapshots.length > 0) {
                            for (const snap of hydratedPkSnapshots) {
                                snap.field.RestoreState(snap.state);
                            }
                            hydratedPkSnapshots = [];
                            entity.PrimaryKey.LoadFromEntityFields(entity.PrimaryKeys);
                        }
                    };
                    if (deferAutoNumberToGroup) {
                        let groupAssignedFields: string[] = [];
                        txItem.PrepareBeforeSubmit = async (): Promise<void> => {
                            groupAssignedFields = await DocumentNumberingEngine.Instance.AllocateAndAssignForEntity(entity, this, user);
                            sqlDetails = await this.GenerateSaveSQL(entity, bNewRecord, user, options);
                            txItem.Instruction = sqlDetails.literalSQL ?? sqlDetails.fullSQL;
                            txItem.Vars = sqlDetails.literalSQL ? null : (sqlDetails.parameters ?? null);
                            if (preSaveValues) {
                                for (const fName of groupAssignedFields) {
                                    preSaveValues[fName] = entity.Get(fName);
                                }
                            }
                        };
                        txItem.RevertAfterRollback = (): void => {
                            revertHydratedPks();
                            if (groupAssignedFields.length > 0) {
                                DocumentNumberingEngine.Instance.RevertAssignedNumbers(entity, groupAssignedFields);
                                groupAssignedFields = [];
                            }
                        };
                    } else {
                        txItem.RevertAfterRollback = revertHydratedPks;
                    }
                    if (entityCheck) {
                        txItem.EntityCheckBeforeSubmit = entityCheck;
                    }
                    if (concurrencyCheck) {
                        txItem.CheckBeforeSubmit = concurrencyCheck;
                    }
                    entity.TransactionGroup.AddTransaction(txItem);
                    return true;
                } else {
                    // ---- Direct execution path ----
                    const enlistInTx = !bReplay && await this.ShouldEnlistSaveInTransaction(entity, user, options, bNewRecord);
                    const checkConcurrencyInTx = !bReplay && !bNewRecord && this.ShouldCheckUpdateConcurrency(entity, options);
                    const saveTxScope = (enlistInTx || checkConcurrencyInTx) && !autoNumberTxScope ? await this.BeginEntityTransaction() : null;
                    let saveTxCommitted = false;
                    suspendRefresh();

                    type SaveRowList = Awaited<ReturnType<typeof this.PostProcessRows>>;
                    let result: SaveRowList;
                    let sqlDetails: SaveSQLResult;
                    let preSaveValues: Record<string, unknown> | undefined;
                    try {
                        if (checkConcurrencyInTx) {
                            const concurrencyPassed = await this.CheckUpdateConcurrency(entity, user, options, entityResult);
                            if (!concurrencyPassed) {
                                resumeRefresh();
                                if (saveTxScope && !saveTxCommitted) {
                                    await saveTxScope.Rollback();
                                    saveTxCommitted = true;
                                }
                                if (autoNumberTxScope && !autoNumberTxCommitted) {
                                    await autoNumberTxScope.Rollback();
                                    autoNumberTxCommitted = true;
                                }
                                return false;
                            }
                        }

                        sqlDetails = await this.GenerateSaveSQL(entity, bNewRecord, user, options);
                        preSaveValues = capturePreSaveValues();

                        if (bReplay) {
                            result = [entity.GetAll()];
                        } else {
                            const execOptions = this.BuildSaveExecuteOptions(entity, sqlDetails);
                            const rawResult = await this.ExecuteSQL<SaveRowList[number]>(
                                sqlDetails.fullSQL,
                                sqlDetails.parameters ?? undefined,
                                execOptions,
                                user,
                            );
                            result = await this.PostProcessRows(rawResult, entity.EntityInfo, user);
                        }

                        resumeRefresh();
                        entityResult.EndedAt = new Date();

                        if (result && result.length > 0) {
                            if (bNewRecord) {
                                let hydratedPk = false;
                                for (const pkField of entity.EntityInfo.PrimaryKeys) {
                                    const fieldObj = entity.Fields.find(f => f.Name === pkField.Name);
                                    if (fieldObj && (fieldObj.Value === null || fieldObj.Value === undefined) && result[0][pkField.Name] != null) {
                                        fieldObj.Value = result[0][pkField.Name];
                                        hydratedPk = true;
                                    }
                                }
                                if (hydratedPk) {
                                    entity.PrimaryKey.LoadFromEntityFields(entity.PrimaryKeys);
                                }
                            }
                            if (enlistInTx) {
                                await this.OnDurableAfterSaveExecute(entity, user, options, saveContext);
                            }
                            if (saveTxScope) {
                                await saveTxScope.Commit();
                                saveTxCommitted = true;
                            }
                            if (autoNumberTxScope) {
                                await autoNumberTxScope.Commit();
                                autoNumberTxCommitted = true;
                            }
                        } else {
                            if (bNewRecord) {
                                entityResult.CreatedRowNotReturned = true;
                                throw new Error(`SQL Error: Error creating new record, no rows returned from SQL: ${sqlDetails.literalSQL ?? sqlDetails.fullSQL}`);
                            } else
                                throw new Error(`SQL Error: Error updating record, no MATCHING rows found within the database: ${sqlDetails.literalSQL ?? sqlDetails.fullSQL}`);
                        }
                    } catch (innerErr) {
                        if (saveTxScope && !saveTxCommitted) {
                            await saveTxScope.Rollback();
                        }
                        throw innerErr;
                    }

                    CrossEntityPolicyEngine.Instance.NotifyEntityMutated(
                        this,
                        entity,
                        bNewRecord ? 'Create' : 'Update',
                    );
                    this.OnAfterSaveExecute(entity, user, options, saveContext);
                    entityResult.Success = true;

                    // In 'datestamps_only' mode, the SP/query returned only the PK and
                    // __mj_CreatedAt/__mj_UpdatedAt columns. Merge those returned values
                    // onto the pre-save snapshot so caller-set fields remain intact without
                    // falsely marking concurrent in-flight mutations as clean.
                    let mergedRow: SaveRowList[number];
                    if (preSaveValues) {
                        mergedRow = { ...preSaveValues, ...result[0] };
                        Object.defineProperty(mergedRow, '__mj_preMerged', {
                            value: true,
                            enumerable: false,
                            configurable: true,
                        });
                    } else {
                        mergedRow = result[0];
                    }

                    // OnSaveCompleted may return patch fields (e.g., updated lat/lng
                    // from geocoding) that need to be merged onto the SP result before
                    // the entity loads the data via finalizeSave().
                    const patches = await this.OnSaveCompleted(entity, sqlDetails, user, options, saveContext);
                    if (patches) {
                        Object.assign(mergedRow, patches);
                    }

                    return mergedRow;
                }
            } else {
                return entity.GetAll(); // nothing to save
            }
        } catch (e) {
            if (autoNumberTxScope && !autoNumberTxCommitted) {
                try {
                    await autoNumberTxScope.Rollback();
                } catch (rbErr) {
                    LogError(rbErr);
                }
            }
            if (assignedAutoNumberFields.length > 0 && !autoNumberTxCommitted) {
                DocumentNumberingEngine.Instance.RevertAssignedNumbers(entity, assignedAutoNumberFields);
            }
            resumeRefresh();
            entityResult.EndedAt = new Date();
            this.setCallerSafeWriteFailure(entityResult, e, entity, user, 'save');
            this.logSaveFailure(e, entity);
            throw e;
        } finally {
            if (transactionPreprocessingRegistered && !transactionReadyRaised) {
                entity.RaiseReadyForTransaction();
            }
        }
    }

    /**
     * Deletes an entity record — the full orchestration flow shared by all DB providers.
     *
     * 1. Permission checks & replay handling
     * 2. SQL generation via GenerateDeleteSQL (abstract, provider-specific)
     * 3. Before-delete actions via OnBeforeDeleteExecute hook
     * 4. Execute via TransactionGroup or directly
     * 5. Validate delete result (PK match check)
     * 6. After-delete actions via OnAfterDeleteExecute hook
     */
    public async Delete(entity: BaseEntity, options: EntityDeleteOptions, user: UserInfo): Promise<boolean> {
        const ambientUser = RLSSessionContext.Instance.GetAmbientUser();
        if (user && (!ambientUser || !UUIDsEqual(ambientUser.ID, user.ID))) {
            return RLSSessionContext.Instance.RunWithUser(user, () => this.deleteWithBoundContext(entity, options, user));
        }
        return this.deleteWithBoundContext(entity, options, user);
    }

    private async deleteWithBoundContext(entity: BaseEntity, options: EntityDeleteOptions, user: UserInfo): Promise<boolean> {
        const entityResult = new BaseEntityResult();
        let transactionPreprocessingRegistered = false;
        let transactionReadyRaised = false;
        try {
            entity.RegisterTransactionPreprocessing();
            transactionPreprocessingRegistered = Boolean(entity.TransactionGroup);

            // External-data-source entities are read-only (see Save) — refuse deletes at the provider
            // layer regardless of the generated base class. The normal path (ReadOnlyExternalBaseEntity)
            // returns false before reaching here; this backstop intentionally throws only for the
            // custom-subclass edge case that bypasses it. No-op for MJ-DB entities.
            if (entity.EntityInfo.ExternalDataSourceID)
                throw new Error(`Delete() not allowed for ${entity.EntityInfo.Name}: it is sourced from an external data source (read-only).`);

            if (!options) options = new EntityDeleteOptions();
            const bReplay = options.ReplayOnly;

            if (!entity.IsSaved && !bReplay)
                throw new Error(`Delete() isn't callable for records that haven't yet been saved - ${entity.EntityInfo.Name}`);
            if (!entity.EntityInfo.AllowDeleteAPI && !bReplay)
                throw new Error(`Delete() isn't callable for ${entity.EntityInfo.Name} as AllowDeleteAPI is false`);

            entityResult.StartedAt = new Date();
            entityResult.Type = 'delete';
            entityResult.OriginalValues = entity.Fields.map((f) => ({
                FieldName: f.Name,
                Value: f.Value,
            }));
            entity.RegisterResultHistoryEntry(entityResult);

            if (!bReplay) {
                const gateError = EntityLifecyclePolicyEngine.Instance.CheckWritePermissionGate(
                    entity,
                    'Delete',
                    user,
                    true,
                );
                if (gateError) {
                    entityResult.Success = false;
                    entityResult.EndedAt = new Date();
                    entityResult.Message = gateError;
                    return false;
                }
            }

            // Generate provider-specific delete SQL
            const sqlDetails = this.GenerateDeleteSQL(entity, user, options);

            // Before-delete hooks
            await this.OnBeforeDeleteExecute(entity, user, options);

            // Row-Level Security check for Delete
            if (!bReplay) {
                const deleteRLSPass = await this.CheckRecordRLS(entity, user, EntityPermissionType.Delete);
                if (!deleteRLSPass) {
                    entityResult.Success = false;
                    entityResult.EndedAt = new Date();
                    // Use a generic message to avoid leaking whether a record exists — distinguishing
                    // "not found" from "access denied" would let an attacker enumerate valid record IDs.
                    entityResult.Message = `Record not found or access denied for ${entity.EntityInfo.Name}`;
                    throw new Error(entityResult.Message);
                }
            }

            // Cross-entity policy evaluation for Delete (after RLS and before-delete hooks;
            // TransactionGroup items defer batch evaluation to TransactionGroupBase.Submit())
            if (!bReplay && !entity.TransactionGroup) {
                const crossPolicyError = await CrossEntityPolicyEngine.Instance.EnforceBeforeDelete(
                    entity,
                    user,
                    this,
                );
                if (crossPolicyError) {
                    entityResult.Success = false;
                    entityResult.EndedAt = new Date();
                    entityResult.Message = crossPolicyError;
                    return false;
                }
            }

            if (entity.TransactionGroup && !bReplay) {
                // ---- Transaction Group path ----
                entity.RaiseReadyForTransaction();
                transactionReadyRaised = true;

                const extraData = this.GetTransactionExtraData(entity);
                if (entity.EntityInfo.TrackRecordChanges) {
                    Object.defineProperty(extraData, 'simpleSQLFallback', {
                        get: () => sqlDetails.simpleSQL,
                        enumerable: true,
                        configurable: true,
                    });
                }
                extraData.entityName = entity.EntityInfo.Name;

                let deleteCallbackSucceeded = false;
                const deleteTxItem = new TransactionItem(
                    entity,
                    'Delete',
                    sqlDetails.literalSQL ?? sqlDetails.fullSQL,
                    sqlDetails.literalSQL ? null : (sqlDetails.parameters ?? null),
                    extraData,
                    (transactionResult: Record<string, unknown>, success: boolean) => {
                        deleteCallbackSucceeded = false;
                        entityResult.EndedAt = new Date();
                        if (success && transactionResult) {
                            // Same key check as the direct path, through the provider's own override
                            // (PostgreSQL accepts its legacy `_result_id` shape there).
                            if (!this.ValidateDeleteResult(entity, [transactionResult], entityResult)) {
                                entityResult.Success = false;
                                throw new Error(
                                    entityResult.Message ||
                                        `Failed to delete ${entity.EntityInfo.Name}: record not found or primary key mismatch`,
                                );
                            }
                            deleteCallbackSucceeded = true;
                            entityResult.NewValues = this.MapTransactionResultToNewValues(transactionResult);
                            entityResult.Success = true;
                        } else {
                            entityResult.Success = false;
                            if (!entityResult.Message) {
                                // TransactionGroupBase.Submit() logs the original.
                                if (transactionResult instanceof Error) {
                                    this.setCallerSafeWriteFailure(entityResult, transactionResult, entity, user, 'delete', true);
                                } else {
                                    entityResult.Message = 'Transaction failed to commit';
                                }
                            }
                        }
                    },
                );
                const entityCheck = entity.PrepareQueuedWriteCheck(entityResult);
                if (entityCheck) {
                    deleteTxItem.EntityCheckBeforeSubmit = entityCheck;
                }
                deleteTxItem.OnAfterCommit = (): void => {
                    if (!deleteCallbackSucceeded) {
                        return;
                    }
                    CrossEntityPolicyEngine.Instance.NotifyEntityMutated(this, entity, 'Delete');
                    this.OnAfterDeleteExecute(entity, user, options);
                };
                entity.TransactionGroup.AddTransaction(deleteTxItem);
                return true;
            } else {
                // ---- Direct execution path ----
                let d: Record<string, unknown>[];
                if (bReplay) {
                    d = [entity.GetAll()];
                } else {
                    const execOptions = this.BuildDeleteExecuteOptions(entity, sqlDetails);
                    d = await this.ExecuteSQL<Record<string, unknown>>(
                        sqlDetails.fullSQL,
                        sqlDetails.parameters ?? undefined,
                        execOptions,
                        user,
                    );
                }

                if (d && d.length > 0) {
                    if (!this.ValidateDeleteResult(entity, d, entityResult)) {
                        entityResult.EndedAt = new Date();
                        entityResult.Success = false;
                        return false;
                    }

                    CrossEntityPolicyEngine.Instance.NotifyEntityMutated(this, entity, 'Delete');
                    this.OnAfterDeleteExecute(entity, user, options);
                    entityResult.EndedAt = new Date();
                    return true;
                } else {
                    entityResult.Message = 'No result returned from SQL';
                    entityResult.EndedAt = new Date();
                    return false;
                }
            }
        } catch (e) {
            LogError(e);
            this.setCallerSafeWriteFailure(entityResult, e, entity, user, 'delete');
            entityResult.Success = false;
            entityResult.EndedAt = new Date();
            return false;
        } finally {
            if (transactionPreprocessingRegistered && !transactionReadyRaised) {
                entity.RaiseReadyForTransaction();
            }
        }
    }

    /**
     * Records a failed save or delete on `entityResult` in the form its caller may see: never the
     * executed SQL, a plain sentence for a unique-key or foreign-key violation (with the key's
     * fields in `Errors`, so a form can highlight them, and the typed `ConstraintViolation` for
     * code that reacts to it), and the database's own message otherwise. `sharedFailure` marks a
     * transaction group's error, which every item of the group receives. The caller is
     * responsible for logging the original error.
     */
    private setCallerSafeWriteFailure(
        entityResult: BaseEntityResult,
        error: unknown,
        entity: BaseEntity,
        user: UserInfo,
        operation: 'save' | 'delete',
        sharedFailure = false,
    ): void {
        ApplyCallerSafeWriteFailure(entityResult, error, {
            EntityInfo: entity.EntityInfo,
            User: user,
            Operation: operation,
            Entities: this.Entities ?? [],
            SharedFailure: sharedFailure,
        });
    }

    /**************************************************************************/
    // Row-Level Security Checks for Save/Delete
    /**************************************************************************/

    /**
     * Checks whether an existing record passes RLS for a given permission type (Update or Delete).
     * Subclasses must implement the actual RLS check logic.
     */
    protected abstract CheckRecordRLS(
        entity: BaseEntity,
        user: UserInfo,
        type: EntityPermissionType
    ): Promise<boolean>;

    /**
     * Public wrapper around {@link CheckRecordRLS} for trusted server-side policy
     * checks that must evaluate application-level Update or Delete row-level security
     * on the same path used by `BaseEntity.Save()` and `BaseEntity.Delete()`.
     */
    public async VerifyRecordRLS(
        entity: BaseEntity,
        user: UserInfo,
        type: EntityPermissionType
    ): Promise<boolean> {
        return this.CheckRecordRLS(entity, user, type);
    }

    /**
     * Public wrapper around {@link CheckCreateRLS} for trusted server-side engines
     * that must evaluate application-level Create row-level security before performing
     * a controlled persistence write outside `BaseEntity.Save()`.
     */
    public async VerifyCreateRLS(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean> {
        return this.CheckCreateRLS(entity, user);
    }

    /**
     * Checks whether a new record's field values pass the Create RLS filter.
     * Subclasses must implement the actual RLS check logic.
     */
    protected abstract CheckCreateRLS(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean>;

    /**
     * Checks whether an UPDATE's pending (post-image) field values still pass the
     * Update RLS filter. The pre-image check ({@link CheckRecordRLS}) validates the
     * row as stored; this validates the row as it WILL be after the update, so a
     * caller cannot move a row they legitimately own outside their own row scope
     * (a privilege escalation the pre-image check cannot see). Runs after the
     * before-save hooks so it validates the final values. Subclasses must
     * implement; return true when no Update filter applies.
     */
    protected abstract CheckUpdateRLSPostImage(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean>;

    /**
     * Captures an immutable snapshot of an entity's fields (name, value, dirty status)
     * so we can detect whether before-save hooks mutated any field (including in-place
     * Date, Uint8Array, or JSON object mutations and case-sensitive string changes).
     */
    protected CaptureEntityFieldSnapshot(entity: BaseEntity): EntityFieldStateSnapshot[] {
        return entity.Fields.map((f) => this.snapshotSingleFieldState(f.Name, f.Value as EntityFieldValue, f.Dirty));
    }

    private snapshotSingleFieldState(name: string, val: EntityFieldValue, dirty: boolean): EntityFieldStateSnapshot {
        if (val === null) {
            return { Name: name, Kind: 'primitive', PrimitiveValue: null, Dirty: dirty };
        }
        if (val === undefined) {
            return { Name: name, Kind: 'primitive', PrimitiveValue: undefined, Dirty: dirty };
        }
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
            return { Name: name, Kind: 'primitive', PrimitiveValue: val, Dirty: dirty };
        }
        if (val instanceof Date) {
            return { Name: name, Kind: 'date', DateMs: val.getTime(), Dirty: dirty };
        }
        if (val instanceof Uint8Array) {
            return { Name: name, Kind: 'bytes', BytesCopy: val.slice(), Dirty: dirty };
        }
        if (typeof val === 'object') {
            try {
                return { Name: name, Kind: 'json', SerializedJson: JSON.stringify(val), Dirty: dirty };
            } catch {
                return { Name: name, Kind: 'uncomparable', Dirty: dirty };
            }
        }
        return { Name: name, Kind: 'uncomparable', Dirty: dirty };
    }

    /**
     * Checks whether an entity's field values or dirty flags have mutated compared to a previous snapshot.
     */
    protected HasEntityFieldStateMutated(
        entity: BaseEntity,
        snapshot: EntityFieldStateSnapshot[],
    ): boolean {
        const currentFields = entity.Fields;
        if (snapshot.length !== currentFields.length) {
            return true;
        }
        for (let i = 0; i < snapshot.length; i++) {
            const prev = snapshot[i];
            const curr = currentFields[i];
            if (prev.Name !== curr.Name || prev.Dirty !== curr.Dirty) {
                return true;
            }
            if (!this.matchesFieldSnapshot(prev, curr.Value as EntityFieldValue)) {
                return true;
            }
        }
        return false;
    }

    private matchesFieldSnapshot(prev: EntityFieldStateSnapshot, curr: EntityFieldValue): boolean {
        if (prev.Kind === 'uncomparable') {
            return false;
        }
        if (prev.Kind === 'primitive') {
            if (typeof prev.PrimitiveValue === 'number' && typeof curr === 'number' && Number.isNaN(prev.PrimitiveValue) && Number.isNaN(curr)) {
                return true;
            }
            return prev.PrimitiveValue === curr;
        }
        if (prev.Kind === 'date') {
            if (!(curr instanceof Date)) {
                return false;
            }
            const currMs = curr.getTime();
            return (Number.isNaN(prev.DateMs) && Number.isNaN(currMs)) || prev.DateMs === currMs;
        }
        if (prev.Kind === 'bytes') {
            if (!(curr instanceof Uint8Array) || !prev.BytesCopy || prev.BytesCopy.length !== curr.length) {
                return false;
            }
            for (let i = 0; i < curr.length; i++) {
                if (prev.BytesCopy[i] !== curr[i]) {
                    return false;
                }
            }
            return true;
        }
        if (prev.Kind === 'json') {
            if (curr === null || typeof curr !== 'object' || curr instanceof Date || curr instanceof Uint8Array) {
                return false;
            }
            try {
                return prev.SerializedJson === JSON.stringify(curr);
            } catch {
                return false;
            }
        }
        return false;
    }

    /**************************************************************************/
    // END ---- Save/Delete Orchestration
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Audit Logging
    /**************************************************************************/

    /**
     * Creates an audit log record in the MJ: Audit Logs entity.
     * Uses BaseEntity with .Set() calls (no typed entity subclass imports needed - can't use those from MJCore anyway).
     * Callers typically fire-and-forget.
     *
     * @param user The user performing the action
     * @param authorizationName Optional authorization name to look up
     * @param auditLogTypeName The audit log type name (must exist in metadata)
     * @param status 'Success' or 'Failed'
     * @param details Optional details (JSON string, description, etc.)
     * @param entityId The entity ID being audited
     * @param recordId Optional record ID being audited
     * @param auditLogDescription Optional description for the audit log
     * @param saveOptions Save options to pass to the entity Save() call
     * @returns The saved audit log BaseEntity, or null on error
     */
    public async CreateAuditLogRecord(
        user: UserInfo,
        authorizationName: string | null,
        auditLogTypeName: string,
        status: string,
        details: string | null,
        entityId: string,
        recordId: string | null,
        auditLogDescription: string | null,
        saveOptions: EntitySaveOptions | null
    ): Promise<BaseEntity | null> {
        try {
            const authorization = authorizationName
                ? this.Authorizations.find((a) => a?.Name?.trim().toLowerCase() === authorizationName.trim().toLowerCase())
                : null;
            const auditLogType = auditLogTypeName
                ? this.AuditLogTypes.find((a) => a?.Name?.trim().toLowerCase() === auditLogTypeName.trim().toLowerCase())
                : null;

            if (!user) throw new Error('User is a required parameter');
            if (!auditLogType) throw new Error(`Audit Log Type ${auditLogTypeName} not found in metadata`);

            const auditLog: BaseEntity = await this.GetEntityObject('MJ: Audit Logs', user);
            auditLog.NewRecord();
            auditLog.Set('UserID', user.ID);
            auditLog.Set('AuditLogTypeID', auditLogType.ID);
            auditLog.Set('Status', status?.trim().toLowerCase() === 'success' ? 'Success' : 'Failed');
            if (entityId && entityId.trim().length > 0) auditLog.Set('EntityID', entityId);
            if (recordId != null) auditLog.Set('RecordID', recordId);
            if (authorization) auditLog.Set('AuthorizationID', authorization.ID);
            if (details) auditLog.Set('Details', details);
            if (auditLogDescription) auditLog.Set('Description', auditLogDescription);

            if (await auditLog.Save(saveOptions ?? undefined)) {
                return auditLog;
            } else {
                throw new Error('Error saving audit log record');
            }
        } catch (err) {
            LogError(err);
            return null;
        }
    }

    /**************************************************************************/
    // END ---- Audit Logging
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Entity Actions & AI Actions (Virtual Hooks)
    // Subclasses that have access to @memberjunction/actions and
    // @memberjunction/aiengine override these. Lightweight providers
    // (PostgreSQL during initial development) inherit the no-ops.
    /**************************************************************************/

    /**
     * Handles entity actions (non-AI) for save, delete, or validate operations.
     * Override in subclasses that have access to EntityActionEngineServer.
     * Default: no-op, returns empty array.
     *
     * @param entity The entity being saved/deleted/validated
     * @param baseType The operation type
     * @param before True for before-hooks, false for after-hooks
     * @param user The acting user
     * @param originatingEntityActionIDs Entity Actions that caused this save/delete, from
     *        `EntitySaveOptions.OriginatingEntityActionIDs`. After-hooks skip them, so an action
     *        writing back on the record that triggered it does not re-fire itself.
     * @returns Array of action results (empty by default)
     */
    protected async HandleEntityActions(
        _entity: BaseEntity,
        _baseType: 'save' | 'delete' | 'validate',
        _before: boolean,
        _user: UserInfo,
        _originatingEntityActionIDs?: string[]
    ): Promise<{ Success: boolean; Message?: string }[]> {
        return [];
    }

    /**
     * Handles AI-specific entity actions for save or delete operations.
     * Override in subclasses that have access to AIEngine.
     * Default: no-op.
     */
    protected async HandleEntityAIActions(
        _entity: BaseEntity,
        _baseType: 'save' | 'delete',
        _before: boolean,
        _user: UserInfo
    ): Promise<void> {
        /* no-op by default */
    }

    /**
     * Returns AI actions configured for the given entity and timing.
     * Override in subclasses that have access to AIEngine.
     * Default: returns empty array.
     */
    protected GetEntityAIActions(
        _entityInfo: EntityInfo,
        _before: boolean
    ): { ID: string; EntityID: string; TriggerEvent: string; AIActionID: string; AIModelID: string }[] {
        return [];
    }

    /**************************************************************************/
    // END ---- Entity Actions & AI Actions (Virtual Hooks)
    /**************************************************************************/

    /**************************************************************************/
    // START ---- CRUD SP/Function Name Resolution
    /**************************************************************************/

    /**
     * Returns the stored procedure / function name for a Create or Update operation.
     * Pure metadata lookup — no SQL execution needed.
     * SQL Server uses spCreate/spUpdate naming, PostgreSQL uses the same pattern.
     *
     * @param entity The entity being saved
     * @param bNewRecord True for Create, false for Update
     * @returns The SP/function name
     */
    public GetCreateUpdateSPName(entity: BaseEntity, bNewRecord: boolean): string {
        const spName = bNewRecord
            ? entity.EntityInfo.spCreate?.length > 0
                ? entity.EntityInfo.spCreate
                : 'spCreate' + entity.EntityInfo.BaseTableCodeName
            : entity.EntityInfo.spUpdate?.length > 0
                ? entity.EntityInfo.spUpdate
                : 'spUpdate' + entity.EntityInfo.BaseTableCodeName;
        return spName;
    }

    /**************************************************************************/
    // END ---- CRUD SP/Function Name Resolution
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Record Change Logging
    /**************************************************************************/

    /**
     * Logs a record change entry by diffing old/new data and executing
     * provider-specific SQL to insert the record change.
     * Concrete orchestration; SQL generation is delegated to BuildRecordChangeSQL.
     *
     * @param newData The new record data (null for deletes)
     * @param oldData The old record data (null for creates)
     * @param entityName The entity name
     * @param recordID The record ID (CompositeKey string)
     * @param entityInfo The entity metadata
     * @param type The change type
     * @param user The acting user
     */
    protected async LogRecordChange(
        newData: Record<string, unknown> | null,
        oldData: Record<string, unknown> | null,
        entityName: string,
        recordID: string,
        entityInfo: EntityInfo,
        type: 'Create' | 'Update' | 'Delete',
        user: UserInfo,
        restoreContext?: RestoreContext | null,
        cloneContext?: CloneContext | null,
        syncContext?: SyncContext | null,
    ): Promise<unknown[] | undefined> {
        const sqlResult = this.BuildRecordChangeSQL(newData, oldData, entityName, recordID, entityInfo, type, user, restoreContext, cloneContext, syncContext);
        if (sqlResult) {
            return await this.ExecuteSQL(sqlResult.sql, sqlResult.parameters ?? undefined, undefined, user);
        }
        return undefined;
    }

    /**
     * Dialect-agnostic predicate: should we write a RecordChange entry for
     * this entity? Excludes the Record Changes entity itself to prevent
     * recursion. Provider implementations should call this before invoking
     * {@link BuildRecordChangePayload} or constructing dialect SQL.
     */
    protected ShouldTrackRecordChanges(entityInfo: EntityInfo): boolean {
        if (!entityInfo.TrackRecordChanges) return false;
        const lower = entityInfo.Name.trim().toLowerCase();
        return lower !== 'record changes' && lower !== 'mj: record changes';
    }

    /**
     * Builds the dialect-agnostic payload for a RecordChange row from the
     * entity's old/new data and an optional restore, clone, or sync context. Concrete
     * providers consume the returned payload to render their dialect-specific
     * SQL (SQL Server EXEC, PostgreSQL INSERT, etc.).
     *
     * Returns null when there's nothing to log — i.e., an Update where
     * {@link DiffObjects} found no field-level changes. Creates and Deletes
     * are always logged (one side of `oldData`/`newData` is null).
     *
     * The payload's `recordID` is whatever the caller passes in. PG's
     * inline CTE save/delete paths can pass an empty string and resolve
     * the actual RecordID expression in SQL (because the post-INSERT PK
     * isn't known in JS); the standalone {@link BuildRecordChangeSQL} path
     * passes a fully-resolved composite-key string.
     *
     * @param newData Post-change data (null for deletes).
     * @param oldData Pre-change data (null for creates).
     * @param recordID Composite-key serialized RecordID, or empty for CTE callers.
     * @param entityInfo Entity metadata (provides EntityID + field shapes for diff).
     * @param type Change type. `Create` and `Delete` skip the change-key short-circuit.
     * @param user Acting user (provides UserID).
     * @param restoreContext When non-null, populates `source='Restore'` plus the
     *   lineage columns; otherwise `source='Internal'`.
     * @param quoteToEscape Quote character for `EscapeQuotesInProperties` and
     *   `DiffObjects`. Defaults to single quote.
     * @param cloneContext When non-null, populates `source='Clone'` and the
     *   structured `changeContext` JSON payload.
     * @param skipFullRecordJSON When true (because the dialect builds `FullRecordJSON` in SQL
     *   from the returned row), skips `EscapeQuotesInProperties` and `JSON.stringify` for
     *   `fullRecordJSON`, returning `''`.
     * @param syncContext When non-null, populates `source='Sync'`, `integrationID`,
     *   and the structured `changeContext` JSON payload.
     */
    protected BuildRecordChangePayload(
        newData: Record<string, unknown> | null,
        oldData: Record<string, unknown> | null,
        recordID: string,
        entityInfo: EntityInfo,
        type: 'Create' | 'Update' | 'Delete',
        user: UserInfo,
        restoreContext?: RestoreContext | null,
        quoteToEscape: string = "'",
        cloneContext?: CloneContext | null,
        skipFullRecordJSON: boolean = false,
        syncContext?: SyncContext | null,
    ): RecordChangePayload | null {
        const activeContexts = [restoreContext, cloneContext, syncContext].filter(Boolean).length;
        if (activeContexts > 1) {
            throw new Error('BuildRecordChangePayload: restoreContext, cloneContext, and syncContext are mutually exclusive; at most one may be provided');
        }

        const isCreateOrDelete = oldData === null || newData === null;
        const changes = this.DiffObjects(
            oldData as Record<string, unknown>,
            newData as Record<string, unknown>,
            entityInfo,
            quoteToEscape,
        );
        const changesKeys = changes ? Object.keys(changes) : [];
        if (changesKeys.length === 0 && !isCreateOrDelete) return null;

        let fullRecordJSON = '';
        if (!skipFullRecordJSON) {
            const dataForFullJSON = this.MaskEncryptedFieldsInSnapshot(newData ?? oldData, entityInfo);
            fullRecordJSON = JSON.stringify(this.EscapeQuotesInProperties(dataForFullJSON, quoteToEscape));
        }
        const changesJSON = changes !== null ? JSON.stringify(changes) : '';
        const baseChangesDescription = (oldData && newData)
            ? this.CreateUserDescriptionOfChanges(changes!)
            : (!oldData ? 'Record Created' : 'Record Deleted');
        const impCtx = user?.ImpersonationContext;
        const changesDescription = impCtx
            ? `${baseChangesDescription} [Impersonated by ActorUserID=${impCtx.ActorUserID ?? 'unknown'}, APIKeyID=${impCtx.APIKeyID}, Mode=${impCtx.Mode}]`
            : baseChangesDescription;

        const source: RecordChangeSource = restoreContext
            ? 'Restore'
            : cloneContext
              ? 'Clone'
              : syncContext
                ? 'Sync'
                : 'Internal';
        const changeContext = cloneContext
            ? SerializeCloneChangeContext(cloneContext)
            : syncContext
              ? SerializeSyncChangeContext(syncContext)
              : null;

        return {
            entityID: entityInfo.ID,
            recordID,
            userID: user.ID,
            type,
            source,
            changesJSON,
            changesDescription,
            fullRecordJSON,
            restoredFromID: restoreContext?.SourceChangeID ?? null,
            restoreReason: restoreContext?.Reason ?? null,
            changeContext,
            integrationID: syncContext?.IntegrationID ?? null,
        };
    }

    /**
     * Builds the SQL (and optional parameters) for inserting a record change entry.
     * Each provider generates its own dialect: SQL Server uses EXEC spCreateRecordChange_Internal,
     * PostgreSQL uses INSERT INTO "RecordChange" with parameterized values.
     *
     * Returns null if there are no changes to log.
     *
     * Implementations should delegate the dialect-agnostic assembly work to
     * {@link BuildRecordChangePayload} and only handle SQL string rendering
     * locally — that's how the duplication between SQL Server and PostgreSQL
     * stays minimal.
     *
     * @param restoreContext When non-null, the resulting RecordChange row is
     *   written with `Source='Restore'`, `RestoredFromID = SourceChangeID`,
     *   and `RestoreReason = Reason`. Read by callers from
     *   `BaseEntity.RestoreContext` immediately before generating SQL.
     * @param cloneContext When non-null, the resulting RecordChange row is
     *   written with `Source='Clone'` and `ChangeContext` JSON provenance.
     * @param syncContext When non-null, the resulting RecordChange row is
     *   written with `Source='Sync'`, `IntegrationID`, and `ChangeContext` JSON provenance.
     */
    protected abstract BuildRecordChangeSQL(
        newData: Record<string, unknown> | null,
        oldData: Record<string, unknown> | null,
        entityName: string,
        recordID: string,
        entityInfo: EntityInfo,
        type: 'Create' | 'Update' | 'Delete',
        user: UserInfo,
        restoreContext?: RestoreContext | null,
        cloneContext?: CloneContext | null,
        syncContext?: SyncContext | null,
    ): { sql: string; parameters?: unknown[] } | null;

    /**
     * Propagates record change entries to sibling branches of an IS-A hierarchy.
     * Called after saving an entity with AllowMultipleSubtypes (overlapping subtypes).
     * Collects SQL from BuildSiblingRecordChangeSQL for each sibling and executes as a batch.
     *
     * @param parentInfo The parent entity info
     * @param changeData The changes JSON and description
     * @param pkValue The primary key value
     * @param userId The acting user ID
     * @param activeChildEntityName The child entity that initiated the save (to skip)
     * @param extraExecOptions Optional provider-specific execution options (e.g. connectionSource for SQL Server transactions)
     * @param source The source discriminator for the record change row ('Internal' or 'Clone')
     * @param changeContext Optional serialized JSON provenance for clone operations
     */
    protected async PropagateRecordChangesToSiblings(
        parentInfo: EntityInfo,
        changeData: { changesJSON: string; changesDescription: string },
        pkValue: string,
        userId: string,
        activeChildEntityName: string | undefined,
        extraExecOptions?: Record<string, unknown>,
        source: RecordChangeSource = 'Internal',
        changeContext: string | null = null,
        integrationID: string | null = null,
    ): Promise<void> {
        const sqlParts: string[] = [];

        const safePKValue = pkValue.replace(/'/g, "''");
        const safeUserId = userId.replace(/'/g, "''");
        const safeChangesJSON = changeData.changesJSON.replace(/'/g, "''");
        const safeChangesDesc = changeData.changesDescription.replace(/'/g, "''");

        let varIndex = 0;

        for (const childInfo of parentInfo.ChildEntities) {
            // Skip the active branch (the child that initiated the parent save).
            // When activeChildEntityName is undefined (direct save on parent), propagate to ALL children.
            if (activeChildEntityName && this.IsEntityOrAncestorOf(childInfo, activeChildEntityName)) continue;

            // Recursively enumerate this child's entire sub-tree from metadata
            const subTree = this.GetFullSubTree(childInfo);

            for (const entityInTree of subTree) {
                if (!entityInTree.TrackRecordChanges) continue;

                const varName = `@_rc_prop_${varIndex++}`;
                sqlParts.push(this.BuildSiblingRecordChangeSQL(
                    varName,
                    entityInTree,
                    safeChangesJSON,
                    safeChangesDesc,
                    safePKValue,
                    safeUserId,
                    source,
                    changeContext,
                    integrationID,
                ));
            }
        }

        // Execute as single batch
        if (sqlParts.length > 0) {
            const batch = sqlParts.join('\n');
            const execOptions = {
                description: 'IS-A overlapping subtype Record Change propagation',
                isMutation: true,
                ...(extraExecOptions ?? {}),
            } as ExecuteSQLOptions;
            await this.ExecuteSQL(batch, undefined, execOptions);
        }
    }

    /**
     * Builds the SQL for a single sibling entity's record change entry in the propagation batch.
     * SQL Server uses FOR JSON PATH + spCreateRecordChange_Internal.
     * PostgreSQL uses json_build_object + INSERT INTO "RecordChange".
     */
    protected abstract BuildSiblingRecordChangeSQL(
        varName: string,
        entityInfo: EntityInfo,
        safeChangesJSON: string,
        safeChangesDesc: string,
        safePKValue: string,
        safeUserId: string,
        source?: RecordChangeSource,
        changeContext?: string | null,
        integrationID?: string | null,
    ): string;

    /**************************************************************************/
    // END ---- Record Change Logging
    /**************************************************************************/

    /**************************************************************************/
    // START ---- Record Duplicates & Merge
    /**************************************************************************/

    /**
     * Initiates duplicate detection for a list of records.
     * Uses BaseEntity to create a Duplicate Run record.
     * Subclasses may override to provide additional functionality.
     *
     * @param params The duplicate detection request parameters
     * @param contextUser The acting user
     * @returns A response indicating the duplicate detection status
     */
    public async GetRecordDuplicates(params: PotentialDuplicateRequest, contextUser?: UserInfo): Promise<PotentialDuplicateResponse> {
        if (!contextUser) {
            throw new Error('User context is required to get record duplicates.');
        }

        const listEntity: BaseEntity = await this.GetEntityObject('MJ: Lists', contextUser);
        await listEntity.InnerLoad(CompositeKey.FromID(params.ListID));

        const duplicateRun: BaseEntity = await this.GetEntityObject('MJ: Duplicate Runs', contextUser);
        duplicateRun.NewRecord();
        duplicateRun.Set('EntityID', params.EntityID);
        duplicateRun.Set('StartedByUserID', contextUser.ID);
        duplicateRun.Set('StartedAt', new Date());
        duplicateRun.Set('ProcessingStatus', 'In Progress');
        duplicateRun.Set('ApprovalStatus', 'Pending');
        duplicateRun.Set('SourceListID', listEntity.Get('ID'));
        // Without a document, the server-side Duplicate Run entity defaults to the entity's
        // duplicate-detection document.
        if (params.EntityDocumentID) {
            duplicateRun.Set('EntityDocumentID', params.EntityDocumentID);
        }

        const saveResult = await duplicateRun.Save();
        if (!saveResult) {
            throw new Error('Failed to save Duplicate Run Entity');
        }

        const response: PotentialDuplicateResponse = {
            Status: 'Inprogress',
            PotentialDuplicateResult: [],
        };
        return response;
    }

    /**
     * Merges multiple records into a single surviving record.
     * Full orchestration: IS-A hierarchy discovery & validation, transaction, field map updates
     * (root + subtypes), subtype transfer/reconciliation, non-IS-A dependency re-pointing,
     * leaf-to-root soft deletion, and merge logging.
     *
     * @param request The merge request with surviving record and records to merge
     * @param contextUser The acting user
     * @param _options Optional merge options
     * @returns The merge result
     */
    public async MergeRecords(request: RecordMergeRequest, contextUser?: UserInfo, _options?: EntityMergeOptions): Promise<RecordMergeResult> {
        const e = this.EntityByName(request.EntityName);
        if (!e || !e.AllowRecordMerge)
            throw new Error(`Entity ${request.EntityName} does not allow record merging, check the AllowRecordMerge property in the entity metadata`);

        await this.assertMergeAuthority(e, request, contextUser);

        const isISAHierarchy = Boolean(e.ParentID || e.ChildEntities.length > 0);
        const rootEntity = isISAHierarchy ? this.resolveISARootEntity(e) : e;

        // Discover active IS-A subtypes for survivor and each loser before opening the transaction
        // or creating the merge log, so validation refusals leave no trace.
        const survivorSubtypes: EntityInfo[] = isISAHierarchy
            ? await this.discoverActiveISASubtypes(rootEntity, request.SurvivingRecordCompositeKey.Values(), contextUser)
            : [];
        const loserSubtypesMap = new Map<string, EntityInfo[]>();
        if (isISAHierarchy) {
            for (const loserKey of request.RecordsToMerge) {
                const subtypes = await this.discoverActiveISASubtypes(rootEntity, loserKey.Values(), contextUser);
                loserSubtypesMap.set(loserKey.Values(), subtypes);
            }
            this.validateISAMerge(rootEntity, request, survivorSubtypes, loserSubtypesMap);
            this.assertISASubtypeMergePermissions(survivorSubtypes, loserSubtypesMap, contextUser);
        }

        // The field map is client input applied to the surviving record: a caller with any field
        // denial may name only fields they can read, and a denied name and an unknown name get the
        // same refusal. Checked before the merge log and the transaction, so a refusal leaves no trace.
        if (request.FieldMap?.length) {
            const values = Object.fromEntries(request.FieldMap.map(f => [f.FieldName, f.Value]));
            AssertClientInputWritableForUser(e, values, contextUser);
        }
        if (request.SubtypeFieldMaps?.length) {
            for (const subMap of request.SubtypeFieldMaps) {
                const subEntity = this.EntityByName(subMap.EntityName);
                if (!subEntity) {
                    throw new Error(`Subtype entity ${subMap.EntityName} in SubtypeFieldMaps not found in metadata`);
                }
                const subRoot = this.resolveISARootEntity(subEntity);
                if (!UUIDsEqual(subRoot.ID, rootEntity.ID) || UUIDsEqual(subEntity.ID, rootEntity.ID)) {
                    throw new Error(`Entity ${subMap.EntityName} in SubtypeFieldMaps is not an IS-A subtype of ${rootEntity.Name}`);
                }
                if (subMap.FieldMap?.length) {
                    const values = Object.fromEntries(subMap.FieldMap.map(f => [f.FieldName, f.Value]));
                    AssertClientInputWritableForUser(subEntity, values, contextUser);
                }
            }
        }

        // Index optional per-subtype field overrides by lowercased entity name.
        const subtypeFieldMapLookup = new Map<string, { FieldName: string; Value: unknown }[]>();
        if (request.SubtypeFieldMaps?.length) {
            for (const subMap of request.SubtypeFieldMaps) {
                if (subMap.FieldMap?.length) {
                    subtypeFieldMapLookup.set(subMap.EntityName.toLowerCase(), subMap.FieldMap);
                }
            }
        }

        const result: RecordMergeResult = {
            Success: false,
            RecordMergeLogID: null,
            RecordStatus: [],
            Request: request,
            OverallStatus: null,
        };
        const mergeRecordLog: BaseEntity = await this.StartMergeLogging(request, result, contextUser);
        try {
            // Step 1 - begin transaction
            await this.BeginTransaction();

            // Step 2 - update the surviving record if field map provided
            if (request.FieldMap && request.FieldMap.length > 0) {
                const survivor: BaseEntity = await this.GetEntityObject(request.EntityName, contextUser);
                if (!(await survivor.InnerLoad(request.SurvivingRecordCompositeKey))) {
                    result.OverallStatus = `Error loading surviving record ${request.SurvivingRecordCompositeKey.ToString()} for entity ${request.EntityName}.`;
                    throw new Error(result.OverallStatus);
                }
                for (const fieldMap of request.FieldMap) {
                    survivor.Set(fieldMap.FieldName, fieldMap.Value);
                }
                if (!(await survivor.Save())) {
                    result.OverallStatus = 'Error saving survivor record with values from provided field map.';
                    throw new Error(result.OverallStatus);
                }
            }

            // Apply any SubtypeFieldMaps targeting subtypes already present on the survivor
            const survivorSubtypeNames = new Set(survivorSubtypes.map(s => s.Name.toLowerCase()));
            for (const sub of survivorSubtypes) {
                const overrides = subtypeFieldMapLookup.get(sub.Name.toLowerCase());
                if (overrides?.length) {
                    const survivorSub: BaseEntity = await this.GetEntityObject(sub.Name, contextUser);
                    if (!(await survivorSub.InnerLoad(request.SurvivingRecordCompositeKey))) {
                        result.OverallStatus = `Error loading survivor subtype record (${sub.Name}) ${request.SurvivingRecordCompositeKey.ToString()}.`;
                        throw new Error(result.OverallStatus);
                    }
                    for (const fm of overrides) {
                        survivorSub.Set(fm.FieldName, fm.Value);
                    }
                    if (!(await survivorSub.Save())) {
                        result.OverallStatus = `Error saving survivor subtype record (${sub.Name}) with values from SubtypeFieldMaps.`;
                        throw new Error(result.OverallStatus);
                    }
                }
            }

            // Step 3 - reconcile IS-A subtypes, re-point dependencies, and soft-delete each merged record
            for (const pksToDelete of request.RecordsToMerge) {
                const newRecStatus: RecordMergeDetailResult = {
                    CompositeKey: pksToDelete,
                    Success: false,
                    RecordMergeDeletionLogID: null,
                    Message: null,
                };
                result.RecordStatus.push(newRecStatus);

                const loserSubtypes = loserSubtypesMap.get(pksToDelete.Values()) ?? [];

                // Step 3a - IS-A subtypes (top-down BFS order so parents exist before grandchildren)
                for (const subEntity of loserSubtypes) {
                    const subKey = subEntity.Name.toLowerCase();
                    if (!survivorSubtypeNames.has(subKey)) {
                        // Subtype transfer: loser has this subtype, survivor does not.
                        await this.transferISASubtype(
                            subEntity,
                            pksToDelete,
                            request.SurvivingRecordCompositeKey,
                            subtypeFieldMapLookup.get(subKey),
                            newRecStatus,
                            contextUser,
                        );
                        survivorSubtypeNames.add(subKey);
                    }
                    // Re-point all non-IS-A dependencies targeting this subtype
                    await this.repointNonISADependencies(
                        subEntity,
                        pksToDelete,
                        request.SurvivingRecordCompositeKey,
                        newRecStatus,
                        contextUser,
                    );
                }

                // Step 3b - Re-point all non-IS-A dependencies targeting the root entity
                await this.repointNonISADependencies(
                    rootEntity,
                    pksToDelete,
                    request.SurvivingRecordCompositeKey,
                    newRecStatus,
                    contextUser,
                );

                // Step 3c - Delete the loser (leaf-to-root for IS-A so BaseEntity.Delete cascades cleanly)
                const loserLeaves = this.findISALeafEntities(loserSubtypes);
                if (loserLeaves.length > 0) {
                    for (const leafEntity of loserLeaves) {
                        const leafToDelete: BaseEntity = await this.GetEntityObject(leafEntity.Name, contextUser);
                        if (!(await leafToDelete.InnerLoad(pksToDelete))) {
                            newRecStatus.Message = `Error loading IS-A subtype record ${pksToDelete.ToString()} for entity ${leafEntity.Name}`;
                            throw new Error(newRecStatus.Message);
                        }
                        if (!(await leafToDelete.Delete())) {
                            newRecStatus.Message = `Error deleting IS-A subtype record ${pksToDelete.ToString()} for entity ${leafEntity.Name}`;
                            throw new Error(newRecStatus.Message);
                        }
                    }
                    // Role-model leaves do not delete their parent when deleted directly, so
                    // if the loser's root row is still live, delete it explicitly.
                    const loserRootCheck: BaseEntity = await this.GetEntityObject(rootEntity.Name, contextUser);
                    if (await loserRootCheck.InnerLoad(pksToDelete)) {
                        if (!(await loserRootCheck.Delete())) {
                            newRecStatus.Message = `Error deleting remaining IS-A root record ${pksToDelete.ToString()} for entity ${rootEntity.Name}`;
                            throw new Error(newRecStatus.Message);
                        }
                    }
                    newRecStatus.Success = true;
                } else {
                    const recordToDelete: BaseEntity = await this.GetEntityObject(rootEntity.Name, contextUser);
                    if (!(await recordToDelete.InnerLoad(pksToDelete))) {
                        newRecStatus.Message = `Error loading record ${pksToDelete.ToString()} for entity ${rootEntity.Name}`;
                        throw new Error(newRecStatus.Message);
                    }
                    if (!(await recordToDelete.Delete())) {
                        newRecStatus.Message = `Error deleting record ${pksToDelete.ToString()} for entity ${rootEntity.Name}`;
                        throw new Error(newRecStatus.Message);
                    } else {
                        newRecStatus.Success = true;
                    }
                }
            }

            result.Success = true;
            await this.CompleteMergeLogging(mergeRecordLog, result, contextUser);

            // Step 5 - commit transaction
            await this.CommitTransaction();

            result.Success = true;
            return result;
        } catch (err) {
            LogError(err);
            await this.RollbackTransaction();
            await this.CompleteMergeLogging(mergeRecordLog, result, contextUser);
            throw err;
        }
    }

    /**
     * Walks up the IS-A parent chain to find the root entity (`ParentID == null`).
     */
    protected resolveISARootEntity(entity: EntityInfo): EntityInfo {
        let current = entity;
        const visited = new Set<string>([current.ID]);
        while (current.ParentEntityInfo && !visited.has(current.ParentEntityInfo.ID)) {
            current = current.ParentEntityInfo;
            visited.add(current.ID);
        }
        return current;
    }

    /**
     * Discovers all active IS-A subtype entities that have a row for `recordPKValue`,
     * returned in top-down BFS order (direct children of `rootEntity` first, then grandchildren).
     */
    protected async discoverActiveISASubtypes(
        rootEntity: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo,
    ): Promise<EntityInfo[]> {
        const discovered: EntityInfo[] = [];
        const visited = new Set<string>([rootEntity.ID]);
        const queue: EntityInfo[] = [rootEntity];

        while (queue.length > 0) {
            const parent = queue.shift()!;
            if (parent.ChildEntities.length === 0) continue;

            // Discover live subtypes only; soft-deleted subtypes stay with the deleted loser (#6805).
            const found = await this.FindISAChildEntities(parent, recordPKValue, contextUser);
            for (const entry of found) {
                const childInfo = this.EntityByName(entry.ChildEntityName);
                if (childInfo && !visited.has(childInfo.ID)) {
                    visited.add(childInfo.ID);
                    discovered.push(childInfo);
                    queue.push(childInfo);
                }
            }
        }
        return discovered;
    }

    /**
     * Given a list of active IS-A subtypes on a record, returns the leaf subtypes
     * (those that have no active child subtype in the same list).
     */
    protected findISALeafEntities(activeSubtypes: EntityInfo[]): EntityInfo[] {
        if (activeSubtypes.length === 0) return [];
        const parentIDsPresent = new Set<string>();
        for (const sub of activeSubtypes) {
            if (sub.ParentID) parentIDsPresent.add(sub.ParentID);
        }
        return activeSubtypes.filter(sub => !parentIDsPresent.has(sub.ID));
    }

    /**
     * Validates that an IS-A merge is permitted across the root and all discovered subtypes:
     * - Every touched entity must have `AllowRecordMerge = true` and `DeleteType = 'Soft'`.
     * - For any disjoint parent (`AllowMultipleSubtypes = false`), a loser cannot introduce a
     *   different direct child subtype than one already present on the survivor (or an earlier loser).
     */
    protected validateISAMerge(
        rootEntity: EntityInfo,
        request: RecordMergeRequest,
        survivorSubtypes: EntityInfo[],
        loserSubtypesMap: Map<string, EntityInfo[]>,
    ): void {
        const allTouched = new Map<string, EntityInfo>([[rootEntity.ID, rootEntity]]);
        for (const s of survivorSubtypes) allTouched.set(s.ID, s);
        for (const list of loserSubtypesMap.values()) {
            for (const s of list) allTouched.set(s.ID, s);
        }

        // Only require DeleteType = 'Soft' when subtype rows are actually involved in this merge;
        // a hard-delete IS-A parent merging bare records with no subtype rows keeps pre-existing behavior.
        const hasAnySubtypes = allTouched.size > 1;

        for (const entity of allTouched.values()) {
            if (!entity.AllowRecordMerge) {
                throw new Error(
                    `Entity ${entity.Name} in the IS-A hierarchy of ${rootEntity.Name} does not allow record merging, check the AllowRecordMerge property in the entity metadata`,
                );
            }
            if (hasAnySubtypes && entity.DeleteType !== 'Soft') {
                throw new Error(
                    `Entity ${entity.Name} in the IS-A hierarchy of ${rootEntity.Name} must use DeleteType = 'Soft' to participate in IS-A record merging`,
                );
            }
        }

        // Enforce disjoint subtype compatibility for parents with AllowMultipleSubtypes = false.
        // Map: parentEntityID -> direct child EntityInfo held by survivor (accumulated across losers).
        const survivorChildByParent = new Map<string, EntityInfo>();
        for (const sub of survivorSubtypes) {
            if (sub.ParentID) survivorChildByParent.set(sub.ParentID, sub);
        }

        for (const loserKey of request.RecordsToMerge) {
            const loserSubs = loserSubtypesMap.get(loserKey.Values()) ?? [];
            for (const loserSub of loserSubs) {
                const parent = loserSub.ParentEntityInfo;
                if (!parent || parent.AllowMultipleSubtypes) continue;

                const existing = survivorChildByParent.get(parent.ID);
                if (existing && !UUIDsEqual(existing.ID, loserSub.ID)) {
                    throw new Error(
                        `Cannot merge record ${loserKey.ToString()} (subtype ${loserSub.Name}) into ${request.SurvivingRecordCompositeKey.ToString()} (subtype ${existing.Name}): parent entity ${parent.Name} does not allow multiple subtypes (AllowMultipleSubtypes = false)`,
                    );
                }
                if (!existing) {
                    survivorChildByParent.set(parent.ID, loserSub);
                }
            }
        }
    }

    /**
     * Transfers an IS-A subtype row from a loser record onto the surviving parent record by
     * promoting the survivor via `AttachToParent` and copying the loser's writable own-table fields.
     */
    protected async transferISASubtype(
        subtypeEntity: EntityInfo,
        loserKey: CompositeKey,
        survivorKey: CompositeKey,
        fieldOverrides: { FieldName: string; Value: unknown }[] | undefined,
        recStatus: RecordMergeDetailResult,
        contextUser?: UserInfo,
    ): Promise<void> {
        const loserSub: BaseEntity = await this.GetEntityObject(subtypeEntity.Name, contextUser);
        if (!(await loserSub.InnerLoad(loserKey))) {
            recStatus.Message = `Error loading loser IS-A subtype record ${loserKey.ToString()} for entity ${subtypeEntity.Name}`;
            throw new Error(recStatus.Message);
        }

        const promoted: BaseEntity = await this.GetEntityObject(subtypeEntity.Name, contextUser);
        promoted.NewRecord();
        if (!(await promoted.AttachToParent(survivorKey))) {
            recStatus.Message = `Error attaching transferred IS-A subtype ${subtypeEntity.Name} to surviving parent ${survivorKey.ToString()}`;
            throw new Error(recStatus.Message);
        }

        // Copy own-table writable fields from loser subtype row
        for (const field of subtypeEntity.Fields) {
            if (field.IsVirtual || field.IsPrimaryKey || field.IsSpecialDateField || field.AutoIncrement || field.IsComputed) {
                continue;
            }
            promoted.Set(field.Name, loserSub.Get(field.Name));
        }

        // Apply any explicit overrides from SubtypeFieldMaps
        if (fieldOverrides?.length) {
            for (const fm of fieldOverrides) {
                promoted.Set(fm.FieldName, fm.Value);
            }
        }

        if (!(await promoted.Save())) {
            recStatus.Message = `Error saving transferred IS-A subtype record (${subtypeEntity.Name}) onto survivor ${survivorKey.ToString()}`;
            throw new Error(recStatus.Message);
        }
    }

    /**
     * Re-points all non-IS-A dependencies (both hard FK and polymorphic soft links) referencing
     * `loserKey` on `targetEntity` so they point to `survivorKey`.
     * Skips IS-A child→parent shared-PK edges (reconciled separately) and self-cycle edges where
     * the surviving record itself referenced the loser on the same entity.
     */
    protected async repointNonISADependencies(
        targetEntity: EntityInfo,
        loserKey: CompositeKey,
        survivorKey: CompositeKey,
        recStatus: RecordMergeDetailResult,
        contextUser?: UserInfo,
    ): Promise<void> {
        const dependencies = await this.GetRecordDependencies(targetEntity.Name, loserKey);
        for (const dependency of dependencies) {
            const depEntity = this.EntityByName(dependency.RelatedEntityName);
            // Exclude IS-A child→parent shared-PK FK edges; those are handled by subtype reconciliation
            if (
                depEntity &&
                UUIDsEqual(depEntity.ParentID, targetEntity.ID) &&
                depEntity.PrimaryKeys.some(pk => pk.Name.toLowerCase() === dependency.FieldName.toLowerCase())
            ) {
                continue;
            }

            // Skip self-referencing rows on the loser itself (the loser is about to be deleted)
            if (depEntity && UUIDsEqual(depEntity.ID, targetEntity.ID) && dependency.PrimaryKey.Equals(loserKey)) {
                continue;
            }

            if (contextUser && !WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
                const canUpdate = depEntity && typeof depEntity.CheckPermissions === 'function'
                    ? depEntity.CheckPermissions(contextUser, EntityPermissionType.Update, false)
                    : Boolean(depEntity);
                if (!canUpdate) {
                    recStatus.Success = false;
                    recStatus.Message = 'Cannot merge records because one or more dependent records cannot be updated by the current user';
                    throw new Error(recStatus.Message);
                }
            }

            const relatedEntity: BaseEntity = await this.GetEntityObject(dependency.RelatedEntityName, contextUser);
            if (!(await relatedEntity.InnerLoad(dependency.PrimaryKey))) {
                recStatus.Success = false;
                recStatus.Message = 'Cannot merge records because one or more dependent records cannot be updated by the current user';
                throw new Error(recStatus.Message);
            }

            // Prevent self-cycle when the survivor itself has a self-referencing FK pointing to the loser
            // (e.g., Organization.ParentID on survivor pointing to loser): clear the FK instead of
            // pointing survivor to itself.
            if (depEntity && UUIDsEqual(depEntity.ID, targetEntity.ID) && dependency.PrimaryKey.Equals(survivorKey)) {
                relatedEntity.Set(dependency.FieldName, null);
            } else {
                relatedEntity.Set(dependency.FieldName, this.ResolveMergeLinkValue(dependency, survivorKey));
            }

            if (!(await relatedEntity.Save())) {
                recStatus.Success = false;
                recStatus.Message = `Error updating dependency record ${dependency.PrimaryKey.ToString()} for entity ${dependency.RelatedEntityName} to point to surviving record ${survivorKey.ToString()}`;
                throw new Error(recStatus.Message);
            }
        }
    }

    /**
     * Verifies caller permissions and row-level visibility for the survivor and every loser record
     * before IS-A subtype probing or merge logging begins.
     */
    private async assertMergeAuthority(
        entity: EntityInfo,
        request: RecordMergeRequest,
        contextUser?: UserInfo,
    ): Promise<void> {
        if (!contextUser || WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
            return;
        }
        if (typeof entity.CheckPermissions === 'function') {
            const canRead = entity.CheckPermissions(contextUser, EntityPermissionType.Read, false);
            const canUpdate = entity.CheckPermissions(contextUser, EntityPermissionType.Update, false);
            const canDelete = entity.CheckPermissions(contextUser, EntityPermissionType.Delete, false);
            if (!canRead || !canUpdate || !canDelete) {
                throw new Error(`User does not have Read, Update, and Delete permissions to merge records in ${entity.Name}`);
            }
        }
        const survivor = await this.GetEntityObject(entity.Name, contextUser);
        if (!(await survivor.InnerLoad(request.SurvivingRecordCompositeKey))) {
            throw new Error('Record does not exist or you do not have access to merge it');
        }
        for (const loserKey of request.RecordsToMerge) {
            const loser = await this.GetEntityObject(entity.Name, contextUser);
            if (!(await loser.InnerLoad(loserKey))) {
                throw new Error('Record does not exist or you do not have access to merge it');
            }
        }
    }

    /**
     * Verifies caller Update and Delete permissions on every discovered IS-A subtype involved in a merge.
     */
    private assertISASubtypeMergePermissions(
        survivorSubtypes: EntityInfo[],
        loserSubtypesMap: Map<string, EntityInfo[]>,
        contextUser?: UserInfo,
    ): void {
        if (!contextUser || WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
            return;
        }
        const checked = new Set<string>();
        const allSubtypes = [...survivorSubtypes, ...Array.from(loserSubtypesMap.values()).flat()];
        for (const sub of allSubtypes) {
            const key = sub.Name.toLowerCase();
            if (checked.has(key)) continue;
            checked.add(key);
            if (typeof sub.CheckPermissions === 'function') {
                const canUpdate = sub.CheckPermissions(contextUser, EntityPermissionType.Update, false);
                const canDelete = sub.CheckPermissions(contextUser, EntityPermissionType.Delete, false);
                if (!canUpdate || !canDelete) {
                    throw new Error(`User does not have Update and Delete permissions on IS-A subtype ${sub.Name}`);
                }
            }
        }
    }

    /**
     * Creates the initial merge log record at the start of a merge operation.
     * Uses BaseEntity with .Set() calls (no typed entity subclass imports available in MJCore).
     */
    protected async StartMergeLogging(request: RecordMergeRequest, result: RecordMergeResult, contextUser?: UserInfo): Promise<BaseEntity> {
        try {
            const recordMergeLog: BaseEntity = await this.GetEntityObject('MJ: Record Merge Logs', contextUser);
            const entity = this.EntityByName(request.EntityName);
            if (!entity) throw new Error(`Entity ${request.EntityName} not found in metadata`);
            if (!contextUser && !this.CurrentUser) throw new Error('contextUser is null and no CurrentUser is set');

            recordMergeLog.NewRecord();
            recordMergeLog.Set('EntityID', entity.ID);
            recordMergeLog.Set('SurvivingRecordID', request.SurvivingRecordCompositeKey.Values());
            recordMergeLog.Set('InitiatedByUserID', contextUser ? contextUser.ID : this.CurrentUser?.ID);
            recordMergeLog.Set('ApprovalStatus', 'Approved');
            recordMergeLog.Set('ApprovedByUserID', contextUser ? contextUser.ID : this.CurrentUser?.ID);
            recordMergeLog.Set('ProcessingStatus', 'Started');
            recordMergeLog.Set('ProcessingStartedAt', new Date());
            if (await recordMergeLog.Save()) {
                result.RecordMergeLogID = recordMergeLog.Get('ID') as string;
                return recordMergeLog;
            } else {
                throw new Error('Error saving record merge log');
            }
        } catch (err) {
            LogError(err);
            throw err;
        }
    }

    /**
     * Finalizes merge logging by updating the log record with completion status
     * and creating deletion detail records.
     * Uses BaseEntity with .Set() calls (no typed entity subclass imports).
     */
    protected async CompleteMergeLogging(recordMergeLog: BaseEntity, result: RecordMergeResult, contextUser?: UserInfo): Promise<void> {
        try {
            if (!contextUser && !this.CurrentUser) throw new Error('contextUser is null and no CurrentUser is set');

            recordMergeLog.Set('ProcessingStatus', result.Success ? 'Complete' : 'Error');
            recordMergeLog.Set('ProcessingEndedAt', new Date());
            if (!result.Success) {
                recordMergeLog.Set('ProcessingLog', result.OverallStatus);
            }
            if (await recordMergeLog.Save()) {
                for (const d of result.RecordStatus) {
                    const deletionLog: BaseEntity = await this.GetEntityObject('MJ: Record Merge Deletion Logs', contextUser);
                    deletionLog.NewRecord();
                    deletionLog.Set('RecordMergeLogID', recordMergeLog.Get('ID'));
                    deletionLog.Set('DeletedRecordID', d.CompositeKey.Values());
                    deletionLog.Set('Status', d.Success ? 'Complete' : 'Error');
                    if (!d.Success) deletionLog.Set('ProcessingLog', d.Message);
                    if (!(await deletionLog.Save())) throw new Error('Error saving record merge deletion log');
                    d.RecordMergeDeletionLogID = deletionLog.Get('ID') as string;
                }
            } else {
                throw new Error('Error saving record merge log');
            }
        } catch (err) {
            // do nothing here because we often will get here since some conditions lead to no DB updates possible
            LogError(err);
        }
    }

    /**************************************************************************/
    // END ---- Record Duplicates & Merge
    /**************************************************************************/

}

/**
 * Configuration options for SQL execution with logging support
 */
export interface ExecuteSQLOptions {
  /** Optional description for this SQL operation, used by logging, if logging is supported by the underlying provider */
  description?: string;
  /** If true, this statement will not be logged to any logging session */
  ignoreLogging?: boolean;
  /** Whether this is a data mutation operation (INSERT/UPDATE/DELETE or SP call that results in any data change) */
  isMutation?: boolean;
  /**
   * Explicit per-statement override for lightweight `mj.user_id` session stamping when native RLS
   * enforcement is `'off'`:
   * - `true`: target entity actively tracks `__mj_CreatedByUserID` / `__mj_UpdatedByUserID`; stamp `mj.user_id`.
   * - `false`: target entity does NOT track user-audit columns (e.g. non-audited `Save`/`Delete`); skip stamping.
   * - `undefined`: raw SQL / unspecified caller — stamp automatically when the SQL is a write statement
   *   (or `isMutation === true` / inside a transaction) and at least one loaded entity tracks user-audit columns.
   */
  stampUserAudit?: boolean;
  /** Simple SQL fallback for loggers to emit logging of a simpler SQL statement that doesn't have extra functionality that isn't important for migrations or other logging purposes. */
  simpleSQLFallback?: string;
  /**
   * The statement with its parameter values written in as literals. A provider that supports it
   * logs this in place of the parameterized statement and shows it in error messages.
   */
  literalSQL?: string;
  /**
   * Explicit driver handle (pool, client, or transaction). When set, the statement
   * bypasses the ambient transaction — required for teardown/probes after a doomed TX.
   */
  connectionSource?: object;
  /**
   * Run on the pool even while an ambient transaction is open, without naming a handle. For
   * reads that are not part of any caller's unit of work — the metadata dataset a background
   * refresh loads — so they never land on the transaction's connection beside its COMMIT. A
   * pool read sees committed data only (#4514).
   */
  ignoreAmbientTransaction?: boolean;
  /**
   * Run the statement inside a read-only transaction that is always rolled back, for SQL a
   * caller supplied. Writes fail, and any session setting the statement changes (`SET`,
   * `set_config`) is undone before the connection goes back to the pool, so it cannot reach a
   * later request. Inside an ambient transaction the statement runs in that transaction as usual.
   * PostgreSQL honours it; SQL Server, whose read queries cannot change session settings, ignores it.
   */
  readOnlyTransaction?: boolean;
  /**
   * The longest this statement may run, in milliseconds. When it is exceeded the database cancels
   * the statement and the call rejects with a timeout error, so the work stops rather than only
   * the wait. Omitted or 0 means the connection's usual limit applies. It can only shorten that
   * limit, never lengthen it. Ignored inside an ambient transaction, whose statements follow the
   * transaction's own limits.
   */
  timeoutMs?: number;
}
