import { SQLLogging } from '../Misc/sql_logging';
import type { ColumnChange, ColumnTarget, ExpressionToStore, ViewName } from './declared-columns/computed-columns';
import { CodeNameFromString, EntityInfo, EntityFieldInfo, EntityPermissionInfo, EntityAlternateBaseViewInfo, IMetadataProvider, ResolveTrackUserAuditColumns, UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { createHash } from 'crypto';
import { DatabasePlatform, SQLDialect } from '@memberjunction/sql-dialect';
import { configInfo } from '../Config/config';
import { TrimTrailingStatementTerminators } from '../Misc/sql_text';
import type { SQLObjectFailure } from './sqlPassFailures';

/**
 * Core entities permanently excluded from CodeGen-managed `__mj_CreatedByUserID` /
 * `__mj_UpdatedByUserID` injection (`MJ: Record Changes` already records actor attribution
 * via `RecordChange.UserID`).
 */
export const EXCLUDED_USER_AUDIT_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Record Changes',
]);

/**
 * Returns `true` when `entityName` is permanently excluded from CodeGen-managed user-audit columns.
 */
export function IsExcludedFromUserAuditColumns(entityName: string | null | undefined): boolean {
    const normalized = (entityName ?? '').trim().toLowerCase();
    if (!normalized) {
        return false;
    }
    for (const excluded of EXCLUDED_USER_AUDIT_ENTITIES) {
        if (excluded.toLowerCase() === normalized) {
            return true;
        }
    }
    return false;
}

/**
 * Builds a deterministic, identifier-length-bounded constraint name (e.g. `FK_<Table>_<Col>` or
 * `DF_<Schema>_<Table>_<Col>`). When the raw name exceeds `maxLength` (128 on SQL Server, 63 on
 * PostgreSQL), truncates the table segment and appends an 8-hex FNV-1a hash of the full raw name
 * while keeping the column suffix intact so `__mj_CreatedByUserID` and `__mj_UpdatedByUserID`
 * never collide on long table names.
 */
export function BuildBoundedConstraintName(
    prefix: string,
    tableSegment: string,
    columnName: string,
    maxLength: number
): string {
    const cleanTable = CodeNameFromString(tableSegment);
    const raw = `${prefix}_${cleanTable}_${columnName}`;
    if (raw.length <= maxLength) {
        return raw;
    }
    // FNV-1a 32-bit hash for collision-free deterministic truncation on long table names.
    let hash = 0x811c9dc5;
    for (let i = 0; i < raw.length; i++) {
        hash ^= raw.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    const hexHash = (hash >>> 0).toString(16).padStart(8, '0');
    const suffix = `_${hexHash}_${columnName}`;
    const available = Math.max(1, maxLength - prefix.length - 1 - suffix.length);
    return `${prefix}_${cleanTable.slice(0, available)}${suffix}`.slice(0, maxLength);
}

/**
 * Topologically orders an entity's alternate base views by `ParentID` so parent
 * alternate views are always refreshed/rebound before derived child alternate views.
 * Preserves the input order (`Sequence, Name`) among siblings and roots, and safely
 * terminates if a cycle is encountered.
 */
export function OrderAlternateBaseViewsTopologically(
    views: readonly EntityAlternateBaseViewInfo[]
): EntityAlternateBaseViewInfo[] {
    if (views.length <= 1) {
        return [...views];
    }
    const byId = new Map<string, EntityAlternateBaseViewInfo>();
    for (const v of views) {
        byId.set(v.ID.toLowerCase(), v);
    }
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const result: EntityAlternateBaseViewInfo[] = [];

    const visit = (v: EntityAlternateBaseViewInfo): void => {
        const key = v.ID.toLowerCase();
        if (visited.has(key) || visiting.has(key)) {
            return;
        }
        visiting.add(key);
        if (v.ParentID) {
            const parent = byId.get(v.ParentID.toLowerCase());
            if (parent) {
                visit(parent);
            }
        }
        visiting.delete(key);
        visited.add(key);
        result.push(v);
    };

    for (const v of views) {
        visit(v);
    }
    return result;
}

// ─── CONNECTION ABSTRACTION ──────────────────────────────────────────────────

/**
 * Represents a single row from a query result.
 *
 * NOTE: This is typed as `any` for backward compatibility with the existing codebase,
 * which extensively accesses recordset rows with inline type annotations and untyped
 * property access inherited from the mssql driver's `IRecordSet<any>`. As individual
 * call sites are migrated to proper typing, this can be narrowed to
 * `Record<string, unknown>` or a generic parameter.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CodeGenQueryRow = any;

/**
 * Result from executing a SQL query through a CodeGenConnection.
 * Normalizes the result shapes from different database drivers (mssql, pg, etc.)
 * into a single interface that the orchestrator code can rely on.
 */
export interface CodeGenQueryResult {
    /** The array of rows returned by the query. Empty array if no rows. */
    recordset: CodeGenQueryRow[];
}

/**
 * A database transaction handle that supports query execution, commit, and rollback.
 * Obtained from CodeGenConnection.beginTransaction().
 */
export interface CodeGenTransaction {
    /**
     * Executes a SQL query within this transaction.
     * @param sql The SQL statement to execute.
     * @returns The query result.
     */
    query(sql: string): Promise<CodeGenQueryResult>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Commits the transaction. After commit, this transaction handle must not be reused.
     */
    commit(): Promise<void>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Rolls back the transaction. After rollback, this transaction handle must not be reused.
     */
    rollback(): Promise<void>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Database-agnostic connection interface for CodeGen operations.
 *
 * This interface abstracts the underlying database driver (mssql.ConnectionPool,
 * pg.Pool, etc.) so that the orchestration code in SQLCodeGenBase, ManageMetadataBase,
 * and related classes can work with any supported database platform.
 *
 * ## Usage Patterns
 *
 * **Simple query (no parameters):**
 * ```typescript
 * const result = await conn.query("SELECT ID, Name FROM MyTable WHERE Status = Active");
 * const rows = result.recordset;
 * ```
 *
 * **Parameterized query (safe from SQL injection):**
 * ```typescript
 * const result = await conn.queryWithParams(
 *     "SELECT ID FROM MyTable WHERE Name = @Name AND SchemaName = @Schema",
 *     { Name: Users, Schema: dbo }
 * );
 * ```
 *
 * **Stored procedure / function call:**
 * ```typescript
 * const result = await conn.executeStoredProcedure(
 *     "[dbo].[spCreateEntity]",
 *     { Name: NewEntity, SchemaName: dbo }
 * );
 * ```
 *
 * **Transaction:**
 * ```typescript
 * const tx = await conn.beginTransaction();
 * try {
 *     await tx.query("INSERT INTO ...");
 *     await tx.query("UPDATE ...");
 *     await tx.commit();
 * } catch (e) {
 *     await tx.rollback();
 *     throw e;
 * }
 * ```
 *
 * ## Implementations
 * - `SQLServerCodeGenConnection` wraps `mssql.ConnectionPool` (in CodeGenLib)
 * - `PostgreSQLCodeGenConnection` wraps `pg.Pool` (in PostgreSQLDataProvider)
 */
export interface CodeGenConnection {
    /**
     * The SQL dialect for this connection's platform. Exposes identifier quoting,
     * timestamp expressions, etc. — used by callers (e.g. validator-function
     * emission in `EntitySubClassGeneratorBase`) that need to author dialect-aware
     * SQL but don't have access to a `CodeGenDatabaseProvider` instance.
     */
    readonly Dialect: SQLDialect;

    /**
     * Executes a SQL query without parameters.
     * @param sql The SQL statement to execute.
     * @returns The query result with a `recordset` array.
     */
    query(sql: string): Promise<CodeGenQueryResult>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Executes a SQL query with named parameters.
     * Parameters are passed as key-value pairs and the implementation is responsible
     * for binding them safely (e.g., @Name for SQL Server, $1/$2 for PostgreSQL).
     *
     * For SQL Server, the parameter names in the SQL should use @-prefix notation
     * matching the keys in the params object.
     * For PostgreSQL, the implementation translates @-prefixed names to $N notation.
     *
     * @param sql The SQL statement with parameter placeholders.
     * @param params Named parameters as key-value pairs.
     * @returns The query result with a `recordset` array.
     */
    queryWithParams(sql: string, params: Record<string, unknown>): Promise<CodeGenQueryResult>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Executes a stored procedure (SQL Server) or function call (PostgreSQL).
     * @param name The fully qualified routine name (e.g., "[dbo].[spCreateEntity]").
     * @param params Named parameters for the routine.
     * @returns The query result with a `recordset` array.
     */
    executeStoredProcedure(name: string, params: Record<string, unknown>): Promise<CodeGenQueryResult>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Begins a new database transaction.
     * @returns A CodeGenTransaction handle for executing queries within the transaction.
     */
    beginTransaction(): Promise<CodeGenTransaction>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Bundle returned by {@link CodeGenDatabaseProvider.SetupDataSource} that
 * gives the orchestrator everything it needs to begin a CodeGen run:
 * the per-platform metadata provider, a dialect-aware connection, the
 * "owner" user used as the audit principal for generated rows, and a
 * human-readable connection-info string for log output.
 */
export interface DataSourceResult {
    /** The configured per-platform metadata provider (SQL Server or PostgreSQL). */
    provider: IMetadataProvider;
    /** Database-agnostic connection used by all platform-neutral CodeGen code. */
    connection: CodeGenConnection;
    /** The "owner" user (or the first available user) used for audit fields. */
    currentUser: UserInfo;
    /** Display-only connection summary (e.g. `host:port/database`). */
    connectionInfo: string;
}


/**
 * Union type for stored procedure / function types (Create, Update, Delete).
 */
export const CRUDType = {
    Create: 'Create',
    Update: 'Update',
    Delete: 'Delete',
} as const;
export type CRUDType = (typeof CRUDType)[keyof typeof CRUDType];

/**
 * One missing CRUD routine reported by the post-generation validator. The
 * validator (see `CodeGenDatabaseProvider.validateExpectedCRUDFunctions`)
 * cross-checks the entity-level Allow*API/sp*Generated configuration against
 * what's actually present in the target database after CodeGen finishes. Each
 * entry represents a routine the runtime will try to invoke at Save/Delete
 * time but which doesn't exist — i.e. a silent generation gap that would
 * otherwise be invisible until the first user-driven mutation crashed.
 */
export interface CRUDValidationMissing {
    /** Entity.Name (e.g. "MJ: AI Agents") */
    entity: string;
    /** Entity.SchemaName (e.g. "__mj") */
    schema: string;
    /** Operation whose routine is missing. */
    type: 'create' | 'update' | 'delete';
    /** Routine the runtime will look up — custom name from entity.spCreate/Update/Delete
     *  if set, otherwise the dialect-generated default (e.g. `spCreateUser` for SQL Server,
     *  `fn_create_user` for PostgreSQL). */
    expectedRoutine: string;
}

/**
 * Result from full-text search SQL generation.
 */
export interface FullTextSearchResult {
    /** The complete SQL string for creating the FTS objects */
    sql: string;
    /** The name of the generated search function */
    functionName: string;
}

/**
 * Options for generating a base view.
 */
/**
 * BASE-VIEW COLUMN EXCLUSION — the run-scoped switch and the name matcher.
 *
 * Both providers emit `SELECT <alias>.*` for a base view, so there is no column list to filter:
 * excluding a column means ENUMERATING columns, for the affected entity only. Everything that
 * decides which columns those are lives here, shared by both dialects, so the two cannot disagree
 * about what an exclusion means.
 *
 * WHY THE SWITCH IS RUN-SCOPED STATE RATHER THAN A PARAMETER. Whether an exclusion may be applied
 * at all depends on a DATABASE fact — whether this install's `spDeleteUnneededEntityFields` accepts
 * a protected-field list, without which the excluded column's `EntityField` row is deleted on the
 * next run. Base-view generation is synchronous and has no connection, so the fact is probed once
 * per run (during metadata management, which precedes SQL generation) and recorded here.
 *
 * Default DISABLED, so a caller that never probes — a unit test, a `--skipdb` run — emits exactly
 * what it emitted before, and no code path can turn an exclusion on by accident.
 */
let _baseViewExclusionsPermitted = false;

/**
 * Records whether base-view column exclusions may be applied in this run.
 * Called by metadata management after probing the prune routine. See {@link ExcludedBaseViewFieldNames}.
 */
export function SetBaseViewExclusionsPermitted(permitted: boolean): void {
    _baseViewExclusionsPermitted = permitted;
}

/** Whether base-view column exclusions may be applied in this run. */
export function BaseViewExclusionsPermitted(): boolean {
    return _baseViewExclusionsPermitted;
}

/** Test-only: restore the default (disabled) between cases. */
export function ResetBaseViewExclusionsPermitted(): void {
    _baseViewExclusionsPermitted = false;
}

/**
 * Normalises the configured exclusion entries into the set of field names excluded for one entity.
 *
 * An entry is either a bare `FieldName` (every entity) or `EntityName.FieldName` (that entity only).
 * Entity names contain spaces and colons in MJ (`MJ: Entities`), field names do not contain dots, so
 * splitting on the LAST dot is unambiguous.
 *
 * Returns an empty set when exclusions are not permitted in this run, so every caller gets the
 * unchanged `alias.*` behaviour without having to remember to check.
 */
export function ExcludedBaseViewFieldNames(entityName: string, configuredEntries: readonly string[]): ReadonlySet<string> {
    const out = new Set<string>();
    if (!_baseViewExclusionsPermitted) {
        return out;
    }
    const entity = entityName.trim().toLowerCase();
    for (const raw of configuredEntries) {
        const entry = raw.trim();
        if (entry.length === 0) {
            continue;
        }
        const lastDot = entry.lastIndexOf('.');
        if (lastDot <= 0 || lastDot === entry.length - 1) {
            out.add(entry.toLowerCase());
            continue;
        }
        const qualifiedEntity = entry.slice(0, lastDot).trim().toLowerCase();
        const field = entry.slice(lastDot + 1).trim().toLowerCase();
        if (qualifiedEntity === entity && field.length > 0) {
            out.add(field);
        }
    }
    return out;
}

export interface BaseViewGenerationContext {
    /** Entity to generate the view for */
    entity: EntityInfo;
    /** Related field SELECT expressions (e.g., joined name fields) */
    relatedFieldsSelect: string;
    /** JOIN clauses for related entities */
    relatedFieldsJoins: string;
    /** IS-A parent entity field SELECTs */
    parentFieldsSelect: string;
    /** IS-A parent entity JOIN clauses */
    parentJoins: string;
    /** Root ID field SELECTs (for recursive FKs) */
    rootFieldsSelect: string;
    /** Root ID JOIN clauses (for recursive FKs) */
    rootJoins: string;
    /**
     * True when the SELECT holds a declared column's SQL, joins one, or drops one the view had. A
     * statement the database rejects must then leave the previous view in place.
     */
    EmbedsDeclaredSQL?: boolean;
    /** Lower-case names of columns that are about to leave the base table, or enter it, so the view must not select them from it. */
    WithheldTableColumns?: ReadonlySet<string>;
    /** Lower-case names of columns already gone from the base table, which the entity's metadata may still have. */
    DroppedTableColumns?: ReadonlySet<string>;
    /**
     * Newly discovered physical base-table columns not yet present in stale `entity.Fields`
     * metadata (e.g. during early base-view regeneration right after `ALTER TABLE ADD COLUMN`
     * when `baseViewExcludedFields` forces explicit column enumeration).
     */
    extraBaseTableColumns?: readonly string[];
}

/**
 * The lower-case names of base-table columns the view leaves out: the configured ones, and those
 * leaving or entering the table. Empty when there are none, so the view can select everything the table has.
 */
export function OmittedTableColumns(context: BaseViewGenerationContext, configuredEntries: readonly string[]): ReadonlySet<string> {
    const omitted = new Set([...ExcludedBaseViewFieldNames(context.entity.Name, configuredEntries), ...(context.WithheldTableColumns ?? [])]);
    if (omitted.size > 0) for (const name of context.DroppedTableColumns ?? []) omitted.add(name);
    return omitted;
}

/**
 * The fields that are columns of the entity's own base table. MJ marks a computed column virtual
 * although it is in the table. An IS-A child has the same marks on its copy of a parent's computed
 * column, which is in the parent's table.
 */
export function OwnTableFields(entity: EntityInfo): EntityFieldInfo[] {
    const inherited = new Set((entity.ParentChain ?? []).flatMap(p => p.Fields.map(f => f.Name.trim().toLowerCase())));
    return entity.Fields.filter(f => !f.IsVirtual || (f.IsComputed && !inherited.has(f.Name.trim().toLowerCase())));
}

/**
 * Options for cascade delete generation.
 */
export interface CascadeDeleteContext {
    /** The parent entity being deleted */
    parentEntity: EntityInfo;
    /** The related entity whose records must be cascaded */
    relatedEntity: EntityInfo;
    /** The FK field on the related entity pointing to the parent */
    fkField: EntityFieldInfo;
    /** The operation to perform: 'delete' cascades by deleting records, 'update' sets the FK to NULL */
    operation: 'delete' | 'update';
}

/**
 * One live permission entry from the database catalog within the managed scope, captured at
 * generation time for the reconciliation preamble (see the Field-Level Security DB-tier work).
 */
export interface CatalogPermissionEntry {
    /** The grantee database role name (always one of the managed role SQLNames). */
    RoleName: string;
    /** e.g. 'SELECT' | 'EXECUTE' */
    PermissionName: string;
    /** 'GRANT' | 'DENY' | 'GRANT_WITH_GRANT_OPTION' */
    StateDesc: string;
    /** Non-null for column-level entries (minor_id > 0); null for object-level. */
    ColumnName: string | null;
}

/**
 * Once-per-run context for field-level-security DB-tier emission and permission
 * reconciliation, computed by the orchestrator (async catalog reads) and handed to the
 * provider whose emitters are synchronous string builders.
 */
export interface FieldSecurityRunContext {
    /**
     * SQLNames (lowercased) of roles that a protected principal — the API service login(s)
     * and the CodeGen login — is a MEMBER of. A column DENY emitted to such a role would
     * strip the column from the service login itself (DENY beats every sibling GRANT), so
     * emission SKIPS these roles with a prominent warning instead.
     */
    ServiceProtectedRoleSQLNames: Set<string>;
    /**
     * Live catalog permission state within the managed scope, keyed
     * `<schema>.<object>` (lowercased) → entries. Only rows granted to managed roles are
     * captured; DBA-owned grants to anything else are invisible here and therefore never
     * touched.
     */
    CatalogPermissions: Map<string, CatalogPermissionEntry[]>;
    /** RoleID → SQLName for resolving EntityFieldPermission rows (which carry only RoleID). */
    RoleSQLNameByID: Map<string, string>;
}

/**
 * Abstract base class for database-specific code generation providers.
 *
 * Each database platform (SQL Server, PostgreSQL, etc.) implements this class
 * to generate the appropriate DDL for views, CRUD routines, triggers, indexes,
 * full-text search, permissions, and other database objects.
 *
 * The orchestrator (SQLCodeGenBase) calls these methods to produce platform-specific
 * SQL while keeping the high-level generation logic database-agnostic.
 */
/**
 * Column specification for generating a materialized result's physical table.
 * The caller (base-view or query materialization path) resolves these from the
 * source shape; the provider only assembles the engine-specific DDL.
 */
export interface MaterializedColumnSpec {
    /** Column name, as it appears in the source result shape. */
    Name: string;
    /** Engine-native SQL type string, e.g. `nvarchar(255)`, `int`, `decimal(10,2)`. */
    SQLType: string;
    /** Whether the column allows NULL. */
    Nullable: boolean;
    /** Whether this column is (part of) the single-column surrogate / primary key. */
    IsPrimaryKey: boolean;
}

/**
 * Canonical join alias for the Nth ancestor table (0-based) in an IS-A child's base view
 * (`__mj_isa_p1` is the direct parent, `__mj_isa_p2` is the grandparent, etc.).
 * Single source of truth shared by `sql_codegen.ts` and `CodeGenDatabaseProvider`.
 */
export function ISAParentJoinAlias(zeroBasedParentIndex: number): string {
    return `__mj_isa_p${zeroBasedParentIndex + 1}`;
}

export abstract class CodeGenDatabaseProvider {
    /**
     * Field-security run context (catalog snapshot + protected-role set), set once per run by
     * the orchestrator before entity generation begins. Null when the platform emits no
     * DB-tier field security (PostgreSQL, per decision D2) or on runs that could not read the
     * catalog — emitters must degrade to grants-only emission in that case.
     */
    protected _fieldSecurityRunContext: FieldSecurityRunContext | null = null;
    public SetFieldSecurityRunContext(context: FieldSecurityRunContext | null): void {
        this._fieldSecurityRunContext = context;
    }
    /**
     * The SQL dialect instance for this provider.
     */
    abstract get Dialect(): SQLDialect;

    /**
     * Current UTC timestamp SQL expression used when stamping special date columns
     * (`__mj_CreatedAt`, `__mj_UpdatedAt`) in generated CRUD routines and metadata DML.
     * Defaults to `this.Dialect.CurrentTimestampUTC()`.
     */
    public get SpecialDateTimestampUTC(): string {
        return this.Dialect.CurrentTimestampUTC();
    }

    /**
     * The database platform key (e.g., 'sqlserver', 'postgresql').
     */
    abstract get PlatformKey(): DatabasePlatform;

    /**
     * Whether a changed base view is detected by comparing its SQL text with the stored definition.
     * Where the engine rewrites definitions, only the column names can be compared, so a change of
     * what a column reads goes unseen.
     */
    public get ComparesViewText(): boolean {
        return false;
    }

    /**
     * Set up the per-platform data source for a CodeGen run: open a
     * connection pool, configure the metadata provider, build the
     * {@link CodeGenConnection}, and resolve the audit user.
     *
     * **Where this lives and why** — the orchestrator (`RunCodeGenBase`)
     * used to switch on `configInfo.dbPlatform` inline and call private
     * `setupSQLServerDataSource()` / `setupPostgreSQLDataSource()` methods.
     * That bypassed the existing factory pattern (see e.g.
     * `manage-metadata.ts`'s `get dbProvider()`, which dispatches via
     * `MJGlobal.Instance.ClassFactory.CreateInstance(CodeGenDatabaseProvider, platform)`)
     * and meant adding a third platform would require touching the
     * orchestrator. Moving the setup here puts it behind the same
     * factory: subclasses register via `@RegisterClass(CodeGenDatabaseProvider, '<platform>')`
     * and the orchestrator just resolves + calls.
     *
     * Subclasses are responsible for:
     *  - opening their pool (typically via a module-cached helper such as
     *    `MSSQLConnection()` / `PGConnection()` so multiple `setupDataSource()`
     *    calls reuse the same pool)
     *  - configuring + setting their metadata provider via `SetProvider(...)`
     *    when appropriate
     *  - loading the audit user (currently SQL Server uses `UserCache`,
     *    PostgreSQL hand-queries `vwUsers`/`vwUserRoles` — see implementations
     *    for the deliberate asymmetry note)
     *  - emitting spinner status via `status_logging` helpers when desired
     */
    abstract SetupDataSource(): Promise<DataSourceResult>;

    /**
     * Whether this dialect can handle a base view that LEFT-JOINs itself to read
     * a virtual computed column (e.g. `vwRecordChanges` joining to itself for the
     * `RestoredFromID` virtual NameField lookup).
     *
     * Default: `false`. No shipped provider currently supports this pattern:
     * - PostgreSQL: `CREATE OR REPLACE VIEW` resolves view names against catalog
     *   state at parse time, so a self-reference fails with `42P01
     *   undefined_table`. A `CREATE OR REPLACE` retry against a NULL-typed stub
     *   then fails with `cannot change data type of view column ... from text
     *   to character varying(N)` because PG enforces strict column-type compat.
     * - SQL Server: the base view emitter uses `DROP VIEW` then `CREATE VIEW`,
     *   and SQL Server resolves view-body references at parse/bind time — there
     *   is no deferred name resolution for view bodies the way there is for
     *   stored procedures. After the DROP, the post-DROP self-reference fails
     *   with error 208 "Invalid object name".
     *
     * With the default of `false`, `sql_codegen.ts` skips the self-virtual-
     * NameField join entirely for self-FK + virtual-NameField cases. The trade-
     * off: the corresponding virtual lookup column (e.g. `RestoredFrom` on
     * `vwRecordChanges`, or `Parent` on a `vwTags`-style view if the Name Field
     * were computed) is not emitted on the base view. Matches the baseline-
     * shipped view shapes.
     *
     * Subclasses can override to return `true` if a future dialect (or a
     * provider that switches to a different emit pattern, e.g. stub-then-alter)
     * can support the self-reference. The fix for the underlying conflation
     * between SQL Server computed columns and view-only columns under
     * `IsVirtual = 1` would let the join target the base table instead,
     * removing the need for this capability flag entirely.
     */
    canSelfJoinViewForVirtualNameField(): boolean {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return false;
    }

    // ─── DROP GUARDS ─────────────────────────────────────────────────────

    /**
     * Generates a conditional DROP + CREATE guard for a database object.
     * For SQL Server: `IF OBJECT_ID(...) IS NOT NULL DROP ...`
     * For PostgreSQL: `DROP ... IF EXISTS ...` or `CREATE OR REPLACE ...`
     */
    abstract generateDropGuard(objectType: 'VIEW' | 'PROCEDURE' | 'FUNCTION' | 'TRIGGER', schema: string, name: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── BASE VIEWS ──────────────────────────────────────────────────────

    /**
     * Generates the complete base view DDL for an entity, including the DROP guard.
     * The orchestrator provides pre-computed context (related fields, joins, parent joins, etc.)
     * so the provider only needs to assemble the platform-specific SQL.
     */
    abstract generateBaseView(context: BaseViewGenerationContext): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * A zero-row probe of the base view body in `context`, run right before the view DDL when the
     * body embeds declared SQL, or null when this provider does not probe. A provider that executes
     * each view during generation (PostgreSQL) probes; SQL Server runs its batch files later and
     * relies on `CREATE OR ALTER VIEW` to keep the previous view.
     */
    public GenerateDeclaredViewProbeSQL(_context: BaseViewGenerationContext): string | null {
        return null;
    }

    // ─── DECLARED COMPUTED COLUMNS ───────────────────────────────────────

    /**
     * One statement that adds, replaces or drops a declared computed column together with whatever
     * must happen to the views that read its table, all or nothing. It looks those up when it runs,
     * so the same text works on a database with other views.
     */
    public ComputedColumnChangeSQL(_change: ColumnChange): string {
        throw new Error(`ComputedColumnChangeSQL is not implemented for platform '${this.PlatformKey}'`);
    }

    /** The query behind {@link FindComputedColumnBlocker}: one row, `Blocker`, NULL when there is none. */
    public ComputedColumnBlockerSQL(_target: ColumnTarget, _writtenViews: readonly ViewName[]): string {
        throw new Error(`ComputedColumnBlockerSQL is not implemented for platform '${this.PlatformKey}'`);
    }

    /**
     * Runs {@link ComputedColumnChangeSQL} and writes the same text to the run's SQL log. Throws,
     * with nothing changed and nothing logged, when the database refuses it.
     */
    public async ApplyComputedColumnChange(pool: CodeGenConnection, change: ColumnChange): Promise<void> {
        const sql = this.ComputedColumnChangeSQL(change);
        await pool.query(sql);
        await SQLLogging.AppendToSQLLogFile(sql, `SQL text for declared computed column ${change.Schema}.${change.Table}.${change.Column}`, false, true, this.BatchSeparator);
    }

    /**
     * The first thing, other than `writtenViews`, that would stop the column from being removed or
     * be lost with it, described for an error message; null when there is none. `writtenViews` are
     * the views the caller writes again without the column before it drops it.
     */
    public async FindComputedColumnBlocker(pool: CodeGenConnection, target: ColumnTarget, writtenViews: readonly ViewName[]): Promise<string | null> {
        const { recordset } = await pool.query(this.ComputedColumnBlockerSQL(target, writtenViews));
        const blocker = recordset[0].Blocker;
        return typeof blocker === 'string' ? blocker : null;
    }

    /**
     * The expression as this database would store it for a computed column of the table, written as
     * `TableColumn.Expression` is, or null when the database refuses it. Changes nothing. Databases
     * rewrite an expression when they store it, so only their own form can be compared with the catalog.
     */
    public async StoredExpression(_pool: CodeGenConnection, _expression: ExpressionToStore): Promise<string | null> {
        throw new Error(`StoredExpression is not implemented for platform '${this.PlatformKey}'`);
    }

    // ─── MATERIALIZATION ─────────────────────────────────────────────────

    /**
     * Generates DDL to create a materialized result's physical table — a plain table
     * holding the snapshot rows, with a single-column surrogate/primary key. Per the
     * materialization plan (§2.2/§12), the convention is `materialized_<Name>` and the
     * create is **conditional** (create only if absent) so a migration-provided table
     * with bespoke indexing is detected and reused rather than clobbered.
     *
     * Default throws — each engine provider overrides. (SQL Server first; PostgreSQL
     * follows.)
     *
     * @param schema    Target schema for the physical table.
     * @param tableName Physical table name (convention: `materialized_<Name>`).
     * @param columns   Resolved column specs (name, engine-native SQL type, nullability, PK flag).
     */
    generateMaterializedTableSQL(schema: string, tableName: string, columns: MaterializedColumnSpec[]): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        throw new Error(`generateMaterializedTableSQL is not implemented for platform '${this.PlatformKey}'`);
    }

    /**
     * Generates DDL for the wrapper view over a materialized table (body: `SELECT * FROM`
     * the physical table). The wrapper view is the **stable read contract**; this same
     * statement performs the atomic swap by repointing the view at a freshly-built table
     * (`CREATE OR ALTER VIEW` on SQL Server / `CREATE OR REPLACE VIEW` on PostgreSQL — §11.2),
     * so readers never see a half-populated or locked result.
     *
     * Default throws — each engine provider overrides.
     *
     * @param schema    Schema of the view and table.
     * @param viewName  Wrapper view name (convention: `materialized_vw<Name>`).
     * @param tableName Physical table the view selects from.
     */
    generateMaterializedWrapperViewSQL(schema: string, viewName: string, tableName: string): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        throw new Error(`generateMaterializedWrapperViewSQL is not implemented for platform '${this.PlatformKey}'`);
    }

    // ─── CONFIG-DECLARED VIEWS ───────────────────────────────────────────

    /**
     * Generates idempotent create-or-replace DDL for a view whose body is supplied verbatim
     * by configuration — e.g. an organic key's `TransitiveView` bridge view. Re-running the
     * statement against an existing view must replace it in place, including when the body's
     * column list has changed.
     *
     * The body is emitted as-is, so it must already be written in this platform's dialect.
     * Returns a single statement with no trailing batch separator; callers executing it through
     * `LogSQLAndExecute` pass `includeBatchSeparator` with the provider's `BatchSeparator` so the
     * migration file still gets one.
     *
     * Default throws — each engine provider overrides.
     *
     * @param schema    Schema to create the view in.
     * @param viewName  Unqualified view name.
     * @param selectSQL The view body (a SELECT statement). A trailing `;` is tolerated.
     */
    generateCreateOrReplaceViewSQL(schema: string, viewName: string, selectSQL: string): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        throw new Error(`generateCreateOrReplaceViewSQL is not implemented for platform '${this.PlatformKey}'`);
    }

    /**
     * Strips trailing whitespace and statement terminators from a caller-supplied SQL body so
     * it can be embedded in a larger statement (a view definition, a dynamic `EXECUTE` string).
     * Linear time — the body comes from configuration (see Misc/sql_text).
     */
    protected trimStatementTerminator(sql: string): string {
        return TrimTrailingStatementTerminators(sql);
    }

    /**
     * Engine-native column-type clause for the **synthetic surrogate primary key** added to
     * query-materialized tables in v1 — a full-rebuild-compatible, auto-assigned single-column key
     * (the deterministic combined-key-set hashing in §5 is Phase 3 and replaces this for incremental).
     * Default throws — each engine overrides (SQL Server: `int IDENTITY(1,1)`).
     */
    getMaterializedSurrogateColumnType(): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        throw new Error(`getMaterializedSurrogateColumnType is not implemented for platform '${this.PlatformKey}'`);
    }

    /**
     * Engine-native column-type clause for the surrogate PK of a **KEYED** (aggregation) materialization,
     * where the surrogate holds the combined-key SHA-256 hash the refresh computes — NOT an auto-assigned
     * identity. Typed to MATCH the post-refresh physical column (the hash is a fixed-width hex string) so
     * the minted entity's PK metadata doesn't diverge from the rebuilt table. Default throws — each engine
     * overrides (SQL Server: `varchar(64)`; PostgreSQL: `text`).
     */
    getMaterializedHashSurrogateColumnType(): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        throw new Error(`getMaterializedHashSurrogateColumnType is not implemented for platform '${this.PlatformKey}'`);
    }

    // ─── CRUD ROUTINES ───────────────────────────────────────────────────

    /**
     * Generates the CREATE stored procedure or function for an entity.
     * SQL Server: `CREATE PROCEDURE [schema].[spCreate...]`
     * PostgreSQL: `CREATE OR REPLACE FUNCTION schema.fn_create_...()`
     */
    abstract generateCRUDCreate(entity: EntityInfo): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates the UPDATE stored procedure or function for an entity.
     * Includes the updated-at trigger generation.
     */
    abstract generateCRUDUpdate(entity: EntityInfo): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates the DELETE stored procedure or function for an entity.
     * Handles both hard and soft delete types, and includes cascade delete logic.
     */
    abstract generateCRUDDelete(entity: EntityInfo, cascadeSQL: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── TRIGGERS ────────────────────────────────────────────────────────

    /**
     * Generates the __mj_UpdatedAt timestamp trigger for an entity.
     * SQL Server: single AFTER UPDATE trigger.
     * PostgreSQL: companion function + BEFORE UPDATE trigger.
     */
    abstract generateTimestampTrigger(entity: EntityInfo): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * The base-table part of a base view's SELECT list: `<alias>.*`, or an explicit column list when
     * this entity has at least one excluded column.
     *
     * `<alias>.*` UNLESS SOMETHING IS ACTUALLY EXCLUDED, deliberately. Enumerating columns
     * unconditionally would rewrite every base view in every tenant on the next CodeGen run for no
     * behavioural gain, churn a large generated diff, and hand the golden-master suite a rebaseline
     * that hides any real change inside it. Emitting the star whenever the exclusion set is empty
     * keeps the output byte-identical for every entity nobody has named — which, with the default
     * empty config, is all of them.
     *
     * The enumerated list is BASE-TABLE columns only ({@link OwnTableFields}), computed ones
     * included, in `Sequence` order. The view's own joined columns are appended by the caller from
     * {@link BaseViewGenerationContext}; including them here would project them twice.
     */
    protected baseTableSelectList(
        entity: EntityInfo,
        alias: string,
        excludedFieldNames: ReadonlySet<string>,
        extraBaseTableColumns?: readonly string[]
    ): string {
        if (excludedFieldNames.size === 0) {
            return `${alias}.*`;
        }
        const columns = OwnTableFields(entity)
            .filter((f) => !excludedFieldNames.has(f.Name.trim().toLowerCase()))
            .sort((a, b) => a.Sequence - b.Sequence)
            .map((f) => f.Name);
        if (extraBaseTableColumns && extraBaseTableColumns.length > 0) {
            const knownLower = new Set(columns.map((c) => c.trim().toLowerCase()));
            for (const extra of extraBaseTableColumns) {
                const lower = extra.trim().toLowerCase();
                if (lower && !knownLower.has(lower) && !excludedFieldNames.has(lower)) {
                    columns.push(extra);
                    knownLower.add(lower);
                }
            }
        }
        // An exclusion that would leave nothing to select is a misconfiguration, not an instruction:
        // a zero-column view will not create. Fall back to the star and let the run continue.
        if (columns.length === 0) {
            return `${alias}.*`;
        }
        return columns.map((name) => `${alias}.${this.Dialect.QuoteIdentifier(name)}`).join(',\n    ');
    }

    /**
     * Generates the SQL `WHERE` clause filtering out soft-deleted rows for an entity's base view:
     * - Emits `<alias>.__mj_DeletedAt IS NULL` when `entity.DeleteType === 'Soft'`.
     * - For IS-A children, emits `<parentAlias>.__mj_DeletedAt IS NULL` for every ancestor in
     *   `entity.ParentChain` whose `DeleteType === 'Soft'`, because IS-A child views join each
     *   ancestor's base table directly (#6805 PR 1).
     */
    protected buildSoftDeleteWhereClause(entity: EntityInfo, alias: string, hasParentJoins: boolean): string {
        const deletedAtCol = this.Dialect.QuoteIdentifier(EntityInfo.DeletedAtFieldName);
        const predicates: string[] = [];
        if (entity.DeleteType === 'Soft') {
            predicates.push(`${alias}.${deletedAtCol} IS NULL`);
        }
        if (entity.IsChildType && hasParentJoins) {
            const chain = entity.ParentChain ?? [];
            for (let i = 0; i < chain.length; i++) {
                if (chain[i].DeleteType === 'Soft') {
                    predicates.push(`${ISAParentJoinAlias(i)}.${deletedAtCol} IS NULL`);
                }
            }
        }
        if (predicates.length === 0) {
            return '';
        }
        return `WHERE\n    ${predicates.join('\n    AND ')}\n`;
    }

    /**
     * For a Hard IS-A parent in a mixed-delete-type family (deprecated warning in 6.x),
     * returns all Soft-delete IS-A descendants ordered deepest-first (leaves before intermediate
     * parents) so the Hard parent's delete routine can physically remove soft-deleted descendant
     * rows before deleting the Hard parent row without triggering an FK violation (#6805 PR 1).
     */
    protected getSoftISADescendantsBottomUp(entity: EntityInfo): EntityInfo[] {
        if (entity.DeleteType !== 'Hard' || !entity.IsParentType) {
            return [];
        }
        const byDepth: Array<{ entity: EntityInfo; depth: number }> = [];
        const visited = new Set<string>([entity.ID]);
        const queue: Array<{ entity: EntityInfo; depth: number }> = (entity.ChildEntities ?? []).map(c => ({ entity: c, depth: 1 }));
        while (queue.length > 0) {
            const current = queue.shift()!;
            if (visited.has(current.entity.ID)) continue;
            visited.add(current.entity.ID);
            if (current.entity.DeleteType === 'Soft') {
                byDepth.push(current);
            }
            for (const child of current.entity.ChildEntities ?? []) {
                queue.push({ entity: child, depth: current.depth + 1 });
            }
        }
        return byDepth
            .sort((a, b) => b.depth - a.depth || (a.entity.Name < b.entity.Name ? -1 : a.entity.Name > b.entity.Name ? 1 : 0))
            .map(entry => entry.entity);
    }

    /**
     * The STANDING COST of the full-text objects this dialect emits for {@link entity}, as a single
     * human-readable line, or `null` when the dialect adds no ongoing cost.
     *
     * WHY A METHOD AND NOT A COMMENT. Turning on full-text search for an entity is a metadata flag,
     * and the flag says nothing about what it buys. What it actually buys differs per dialect and is
     * charged on every write to the table forever, not at generation time — so the operator who
     * flipped the flag is not the person who sees the cost. CodeGen is the last point at which the
     * two are in the same place, which makes it the right place to say it out loud.
     *
     * Returning a string rather than logging directly keeps the decision dialect-local and the
     * emission orchestrator-local, so the call site cannot accidentally describe the wrong dialect's
     * objects.
     */
    FullTextSearchCostDisclosure(_entity: EntityInfo, _searchFields: EntityFieldInfo[]): string | null {
        return null;
    }

    // ─── INDEXES ─────────────────────────────────────────────────────────

    /**
     * Generates CREATE INDEX statements for all foreign key columns on an entity.
     * Returns an array of individual index DDL strings.
     *
     * This is a template method: every dialect-INDEPENDENT decision (which fields qualify
     * as indexable foreign keys, and how the index name is composed and truncated) lives
     * here so it cannot drift between providers. Dialects supply only the genuinely
     * different pieces via {@link formatIndexStatement}, {@link tableToken},
     * {@link columnToken}, {@link indexPrefix}, and {@link maxIdentifierLength}.
     *
     * Previously this was `abstract`, so each provider reimplemented the whole thing and
     * they drifted in a way that was not dialect-specific — SQL Server omitted the
     * primary-key/virtual-field exclusions that PostgreSQL had. See
     * {@link isIndexableForeignKey}.
     */
    GenerateForeignKeyIndexes(entity: EntityInfo): string[] {
        const verified = this.verifiedJoinColumnNames(entity);
        const indexes: string[] = [];
        const skipped: string[] = [];
        const usedNames = new Set<string>();
        for (const f of entity.Fields.filter((f) => this.isIndexableForeignKey(f, verified))) {
            const reason = this.ForeignKeyIndexSkipReason(f);
            if (reason) {
                skipped.push(`--   ${f.Name} (${f.Type}): ${reason}`);
            } else {
                const indexName = this.DistinctForeignKeyIndexName(entity, f, usedNames);
                usedNames.add(indexName.toLowerCase());
                indexes.push(this.formatIndexStatement(entity, f, indexName));
            }
        }
        if (skipped.length > 0) {
            indexes.push(this.skippedForeignKeyIndexDisclosure(entity, skipped));
        }
        const declined = this.unindexableOrganicKeyDisclosure(entity);
        return declined ? [...indexes, declined] : indexes;
    }

    /**
     * Why this dialect will not put an automatic foreign-key index on `f`, or `null` to index it.
     *
     * The base answer is always `null`: PostgreSQL keeps its btree index on an unbounded `text` FK,
     * as it always has. SQL Server overrides this because it rejects some columns as index keys
     * outright, and a `CREATE INDEX` that fails on every run is worse than a comment saying why the
     * index is absent (#5985).
     */
    protected ForeignKeyIndexSkipReason(_f: EntityFieldInfo): string | null {
        return null;
    }

    /**
     * The generated-SQL note for foreign-key columns {@link ForeignKeyIndexSkipReason} declined,
     * in the style of {@link GenerateSoftPrimaryKeyIndex}'s skip notice.
     */
    protected skippedForeignKeyIndexDisclosure(entity: EntityInfo, lines: string[]): string {
        return [
            `-- FK INDEX SKIPPED for ${entity.SchemaName}.${entity.BaseTable}`,
            ...lines,
            `-- Joins and related-record lookups on these columns run without an index. Give the`,
            `-- column(s) a narrower explicit length in the source schema definition so they can be indexed.`,
        ].join('\n');
    }

    /** @deprecated Use {@link GenerateForeignKeyIndexes}. */
    generateForeignKeyIndexes(entity: EntityInfo): string[] {
        return this.GenerateForeignKeyIndexes(entity);
    }

    /**
     * Decides whether a field should get an automatic foreign-key index. Dialect-independent.
     *
     * A field qualifies when it points at another entity and is a real, materialized column:
     * - `RelatedEntityID` — the field is a foreign key. This is the base-table column that
     *   actually stores the relationship. (The sibling `RelatedEntity` field is a *view* join
     *   on that ID, not a base column; the two never disagree in practice — verified 0/793
     *   divergence across the FK fields in the reference database — so keying off the ID is
     *   both equivalent and more direct.)
     * - `!IsPrimaryKey` — a primary key is already covered by its own index. In 1:1
     *   extension-table patterns the child's PK is also an FK to the parent, and indexing it
     *   again would be pure overhead.
     * - `!IsVirtual` — virtual fields have no underlying column, so `CREATE INDEX` on one
     *   would reference a column that does not exist.
     *
     * The PK/virtual exclusions previously existed only on the PostgreSQL side; hoisting them
     * here applies them to every dialect by construction. Current real-world exposure is zero
     * (no FK field in the reference database is also a primary key or virtual), so this is a
     * guard against a future case rather than a change in today's generated output.
     */
    protected isIndexableForeignKey(f: EntityFieldInfo, verifiedJoinColumns?: ReadonlySet<string>): boolean {
        // User-audit FKs (__mj_CreatedByUserID / __mj_UpdatedByUserID) are intentionally excluded
        // from automatic FK index generation so audited tables do not pay extra index-write
        // overhead on every UPDATE unless an operator explicitly creates an index.
        if (f.IsSpecialUserAuditField) {
            return false;
        }
        const isJoinColumn = !!f.RelatedEntityID || this.isUnindexedVerifiedJoinColumn(f, verifiedJoinColumns);
        return isJoinColumn && !f.IsPrimaryKey && !f.IsVirtual;
    }

    /**
     * Whether `f` is a verified join column (see {@link verifiedJoinColumnNames}) that still needs an
     * index of its own.
     *
     * A column that is already `IsUnique` has one: the unique constraint's index serves the join. A
     * declared FK can only reference a column with a unique constraint or index, on both dialects, so
     * every `EntityKeyField` set from a declared non-PK FK lands here; indexing it again would add a
     * second index on the same column, charged on every write and never chosen over the first. Only a
     * soft FK or organic-key target with no unique index of its own gains anything from one.
     */
    protected isUnindexedVerifiedJoinColumn(f: EntityFieldInfo, verifiedJoinColumns?: ReadonlySet<string>): boolean {
        if (!verifiedJoinColumns?.has(f.Name.trim().toLowerCase())) {
            return false;
        }
        return !f.IsUnique;
    }

    /**
     * The columns on THIS entity that MJ itself joins or filters on, over and above its declared
     * foreign keys, lower-cased for comparison.
     *
     * WHY FK METADATA ALONE IS NOT ENOUGH. `RelatedEntityID` is the only thing
     * {@link isIndexableForeignKey} used to look at, so indexing and FK metadata were the same
     * decision. On an imported schema they are not: the real joins are on external ids, the inferred
     * FKs pointing at them get deleted as wrong (that is what the delete is for), and the entity is
     * then left with a join MJ performs on every parent record and no index for it. Removing bad FK
     * metadata and getting the indexes you need were mutually exclusive, and the more correct the
     * metadata became the worse the query plans got.
     *
     * THREE SOURCES, all of which are MJ's own verified join declarations rather than inferences:
     *
     *  - `EntityRelationship.EntityKeyField` on the relationships this entity parents. That column is
     *    exactly what `BuildRelationshipViewParams` puts on the left of the predicate for every
     *    related-records view, once per parent record. It is only ever set for a NON-PK join, so
     *    every value here is a column that no primary-key index covers. (One that a unique index
     *    already covers is filtered out in {@link isUnindexedVerifiedJoinColumn}.)
     *
     *  - The match fields of this entity's ACTIVE, `ExactMatch`-normalized organic keys. An organic
     *    key is a human-verified join over columns that carry no constraint at all.
     *
     *  - Polymorphic foreign-key column pairs declared via `EntityField.EntityIDFieldName` (such as
     *    `RecordID` paired with `EntityIDFieldName: 'EntityID'`). Both the record pointer and its
     *    companion entity type field are indexed so polymorphic join and lookup queries resolve via
     *    index seeks rather than table scans.
     *
     * ONLY `ExactMatch`, DELIBERATELY. Every other normalization strategy wraps the column in a
     * function — `LOWER(LTRIM(RTRIM(col)))` for the default `LowerCaseTrim` — and a plain B-tree
     * index on `col` cannot serve `LOWER(TRIM(col)) = ?` on either dialect. Emitting one would ship
     * an index that is never used, costs a write on every insert, and reads in a catalog listing
     * exactly like an index that works. See {@link unindexableOrganicKeyDisclosure} for what is said
     * instead.
     */
    protected verifiedJoinColumnNames(entity: EntityInfo): ReadonlySet<string> {
        const out = new Set<string>();
        for (const r of entity.RelatedEntities ?? []) {
            const keyField = r.EntityKeyField?.trim();
            if (keyField) {
                out.add(keyField.toLowerCase());
            }
        }
        for (const ok of entity.OrganicKeys ?? []) {
            if (ok.Status !== 'Active' || ok.NormalizationStrategy !== 'ExactMatch') {
                continue;
            }
            for (const name of ok.MatchFieldNamesArray) {
                const trimmed = name.trim();
                if (trimmed) {
                    out.add(trimmed.toLowerCase());
                }
            }
        }
        for (const f of entity.Fields ?? []) {
            const entityIdFieldName = f.EntityIDFieldName?.trim();
            if (entityIdFieldName) {
                const fieldName = f.Name?.trim();
                if (fieldName) {
                    out.add(fieldName.toLowerCase());
                }
                out.add(entityIdFieldName.toLowerCase());
            }
        }
        return out;
    }

    /**
     * The generated-SQL note for organic keys this dialect will not index, or `null` when there are
     * none.
     *
     * A normalizing organic key is the one case where the honest answer is "no index, and here is
     * why". Saying it in the emitted SQL follows {@link GenerateSoftPrimaryKeyIndex}: the failure
     * mode both methods exist to end is an index that is silently absent, and swapping one silence
     * for another leaves the next person with the same puzzle. The fix is an expression index, which
     * has to match the normalization expression exactly and is therefore a deliberate act, not
     * something to guess at from metadata.
     */
    protected unindexableOrganicKeyDisclosure(entity: EntityInfo): string | null {
        const normalizing = (entity.OrganicKeys ?? []).filter(
            (ok) => ok.Status === 'Active' && ok.NormalizationStrategy !== 'ExactMatch' && ok.MatchFieldNamesArray.length > 0
        );
        if (normalizing.length === 0) {
            return null;
        }
        const lines = normalizing.map(
            (ok) => `--   ${ok.Name}: ${ok.MatchFieldNamesArray.join(', ')} (normalization: ${ok.NormalizationStrategy})`
        );
        return [
            `-- ORGANIC KEY INDEXES NOT EMITTED for ${entity.SchemaName}.${entity.BaseTable}`,
            ...lines,
            `-- MJ matches these keys through the key's normalization expression, so the predicate is`,
            `-- LOWER(LTRIM(RTRIM(col))) = ? (or the key's custom expression) rather than col = ?. A plain`,
            `-- index on the column cannot serve that, so emitting one would cost a write per insert and`,
            `-- never be used. Add a matching EXPRESSION index by hand, or set the key's`,
            `-- NormalizationStrategy to ExactMatch and CodeGen will index the columns directly.`,
        ].join('\n');
    }

    /**
     * Generates the composite index covering an entity's SOFT primary key, or an empty array
     * when the entity has no soft PK (which is every ordinary entity — this is a no-op for
     * anything with a real `PRIMARY KEY` constraint).
     *
     * WHY THIS EXISTS. A soft primary key lives only in metadata: `IsPrimaryKey` and
     * `IsSoftPrimaryKey` are both set, and the table carries no `PRIMARY KEY` and no unique
     * index. Integration tables are built that way on purpose — their keys are inferred, so
     * enforcing one would reject valid rows whenever an inference is wrong.
     *
     * The consequence is a heap that MJ's own write path scans on every record. A create calls
     * `InnerLoad` on the key to check for an existing row; a genuinely new record matches
     * nothing; and a not-found lookup cannot short-circuit, so it reads the whole table before
     * concluding the row is absent. The scan grows with the table, so a sync gets slower the
     * longer it runs — measured live at 345 → 574 → 864 ms per record across consecutive
     * batches of one connector, with nothing saturated (DB CPU 57%, log write 13%, sessions 0,
     * app CPU 5.7%, memory flat).
     *
     * Note that {@link isIndexableForeignKey} excludes primary keys with the comment "a primary
     * key is already covered by its own index". That is true for a real PK and false, by
     * definition, for a soft one — which is precisely how these tables fell through every
     * existing mechanism.
     *
     * ONE COMPOSITE INDEX, not one per column: the lookup is always an equality match on the
     * whole key, so a single index in ordinal order serves it. Non-unique, because uniqueness
     * is exactly what the soft-PK design refuses to assert.
     *
     * IDEMPOTENT BY NAME, like the FK indexes. An index someone created by hand over the same
     * columns under a different name will not be recognised, and this will add a second one —
     * drop the hand-made one rather than disabling this.
     */
    GenerateSoftPrimaryKeyIndex(entity: EntityInfo): string[] {
        const keyFields = this.softPrimaryKeyFields(entity);
        if (keyFields.length === 0) {
            return [];
        }

        // A key column the dialect cannot index (an unbounded string, typically) makes the whole
        // composite impossible. Say so IN THE GENERATED SQL rather than emitting nothing: a
        // silently absent index is the failure mode this method exists to end, and swapping one
        // silence for another would leave the next person with the same puzzle.
        const unindexable = keyFields.filter(f => !this.isIndexableKeyColumn(f));
        if (unindexable.length > 0) {
            return [
                `-- SOFT PRIMARY KEY INDEX SKIPPED for ${entity.SchemaName}.${entity.BaseTable}\n` +
                `-- These key columns cannot be part of an index key in this dialect: ` +
                `${unindexable.map(f => `${f.Name} (${f.Type}${f.Length === -1 ? ', unbounded' : ''})`).join(', ')}.\n` +
                `-- Without the index, every create on this table scans it in full to decide the row is new,\n` +
                `-- and that scan grows with the table. Give the column(s) an explicit bounded length in the\n` +
                `-- source schema definition so the key can be indexed.`
            ];
        }

        return [this.formatCompositeIndexStatement(entity, keyFields, this.softPrimaryKeyIndexName(entity))];
    }

    /** @deprecated Use {@link GenerateSoftPrimaryKeyIndex}. */
    generateSoftPrimaryKeyIndex(entity: EntityInfo): string[] {
        return this.GenerateSoftPrimaryKeyIndex(entity);
    }

    /**
     * The entity's soft-PK fields in ordinal order, or an empty array if its PK is not soft.
     *
     * Requires EVERY primary-key field to be soft. A mixed key would mean the table has a real
     * constraint on part of its key, which is not a shape the integration schema builder
     * produces, and guessing at the right index for it is worse than leaving it alone.
     */
    protected softPrimaryKeyFields(entity: EntityInfo): EntityFieldInfo[] {
        if (entity.VirtualEntity) {
            return [];
        }
        const pkFields = entity.Fields.filter(f => f.IsPrimaryKey && !f.IsVirtual);
        if (pkFields.length === 0 || !pkFields.every(f => f.IsSoftPrimaryKey)) {
            return [];
        }
        return [...pkFields].sort((a, b) => a.Sequence - b.Sequence);
    }

    /** Composes the soft-PK index name in this dialect's spelling, truncated to its limit. */
    protected softPrimaryKeyIndexName(entity: EntityInfo): string {
        const name = `${this.softPrimaryKeyIndexPrefix()}${this.tableToken(entity)}`;
        const max = this.maxIdentifierLength();
        return name.length > max ? name.substring(0, max) : name;
    }

    /**
     * Whether a column may appear in an index KEY. Dialects override where they have a rule
     * the base class cannot know; the shared case is an unbounded string, which no dialect
     * accepts as a key column.
     */
    protected isIndexableKeyColumn(f: EntityFieldInfo): boolean {
        return f.Length !== -1;
    }

    /** Prefix for the automatic soft-PK index name. Dialects override to match their casing. */
    protected abstract softPrimaryKeyIndexPrefix(): string;

    /**
     * Renders one complete composite index statement for the dialect — quoting, column order,
     * and the "create only if absent" idempotency form. The index NAME arrives pre-composed and
     * pre-truncated; implementations must use it verbatim.
     */
    protected abstract formatCompositeIndexStatement(
        entity: EntityInfo,
        fields: EntityFieldInfo[],
        indexName: string
    ): string;

    /**
     * Composes the automatic foreign-key index name and enforces the dialect's identifier
     * length limit. Dialect-independent in shape — `{prefix}{table}_{column}` — while the
     * casing of the prefix, the table/column token spelling, and the length cap come from
     * the dialect hooks.
     *
     * NOTE: the resulting names are deliberately NOT unified across dialects. SQL Server
     * names from `BaseTableCodeName`/`CodeName`, PostgreSQL from snake-cased
     * `BaseTable`/`Name`. Changing either would orphan every existing index in deployed
     * databases (CodeGen would create new ones alongside the old), so the token hooks
     * preserve each dialect's historical spelling exactly.
     */
    protected foreignKeyIndexName(entity: EntityInfo, f: EntityFieldInfo): string {
        const name = `${this.indexPrefix()}${this.tableToken(entity)}_${this.columnToken(f)}`;
        const max = this.maxIdentifierLength();
        return name.length > max ? name.substring(0, max) : name;
    }

    /**
     * {@link foreignKeyIndexName}, unless truncation made it equal to a name already used for
     * another column of the same entity. Then the truncated name's tail is replaced with `_` plus
     * the first 8 hex characters of a SHA-256 of the untruncated name. Without this, the
     * create-if-absent form skips the second index silently (two FK columns on one long table name
     * can truncate to the same 63 characters on PostgreSQL). Only the colliding name changes, so
     * every index that exists today keeps its name.
     */
    protected DistinctForeignKeyIndexName(entity: EntityInfo, f: EntityFieldInfo, usedNames: ReadonlySet<string>): string {
        const name = this.foreignKeyIndexName(entity, f);
        if (!usedNames.has(name.toLowerCase())) return name;
        const full = `${this.indexPrefix()}${this.tableToken(entity)}_${this.columnToken(f)}`;
        const hash = createHash('sha256').update(full).digest('hex').substring(0, 8);
        const keep = Math.max(0, Math.min(full.length, this.maxIdentifierLength() - hash.length - 1));
        return `${full.substring(0, keep)}_${hash}`;
    }

    /**
     * Renders one complete index statement for the dialect — quoting, and the
     * "create only if absent" idempotency form (SQL Server wraps a `sys.indexes` check
     * around a bare `CREATE INDEX`; PostgreSQL uses `CREATE INDEX IF NOT EXISTS`).
     *
     * The index NAME is supplied pre-composed and pre-truncated; implementations must use
     * it verbatim. The indexed COLUMN, by contrast, is referenced from the field's real
     * column name — which is not necessarily the token used to build the name.
     */
    protected abstract formatIndexStatement(entity: EntityInfo, f: EntityFieldInfo, indexName: string): string;

    /** The table portion of an automatic FK index name, in this dialect's spelling. */
    protected abstract tableToken(entity: EntityInfo): string;

    /** The column portion of an automatic FK index name, in this dialect's spelling. */
    protected abstract columnToken(f: EntityFieldInfo): string;

    /** Prefix for automatic FK index names. Dialects override to match their casing convention. */
    protected indexPrefix(): string {
        return 'IDX_AUTO_MJ_FKEY_';
    }

    /** Maximum identifier length for this dialect; FK index names are truncated to it. */
    protected maxIdentifierLength(): number {
        return 128;
    }

    // ─── FULL-TEXT SEARCH ────────────────────────────────────────────────

    /**
     * Generates full-text search infrastructure for an entity:
     * SQL Server: FULLTEXT CATALOG + INDEX + inline TVF
     * PostgreSQL: tsvector column + GIN index + trigger + search function
     */
    abstract generateFullTextSearch(entity: EntityInfo, searchFields: EntityFieldInfo[], primaryKeyIndexName: string): FullTextSearchResult;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Whether {@link generateFullTextSearch} embeds the table's PHYSICAL primary-key index name
     * in the DDL it emits — and therefore whether CodeGen must look that name up before calling it.
     *
     * SQL Server: `true` — `CREATE FULLTEXT INDEX … KEY INDEX <name>` names a unique index on the
     *   table, so the DDL literally cannot be composed without it.
     * PostgreSQL: `false` (the default) — full-text search there is a GIN index over a `tsvector`
     *   column, and the search function joins the base view on MJ's DECLARED primary keys. No
     *   physical index name appears anywhere in the generated SQL.
     *
     * The default is `false` so that a provider which does not consume the value does not inherit a
     * precondition it cannot satisfy. The lookup (`GetEntityPrimaryKeyIndexName`) THROWS when the
     * table has no `PRIMARY KEY` constraint, which is legitimate on PostgreSQL — MJ's primary key
     * may be a soft key declared only in metadata. Requiring the name unconditionally made full-text
     * search unreachable on every such table, on a platform that never wanted the name.
     */
    get FullTextIndexNeedsPrimaryKeyIndexName(): boolean {
        return false;
    }

    // ─── RECURSIVE FUNCTIONS (HIERARCHY & ROOT ID) ──────────────────────

    /**
     * Generates a recursive hierarchy metadata function for a self-referencing FK field.
     * Computes RootID, Depth, Path, IsLeaf, and ChildCount.
     * SQL Server: inline TVF with recursive CTE + OUTER APPLY in view.
     * PostgreSQL: table-valued function with recursive CTE + LEFT JOIN LATERAL in view.
     */
    abstract generateHierarchyMetaFunction(entity: EntityInfo, field: EntityFieldInfo): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates a TVF for querying all descendants of an arbitrary root node with optional max depth limit.
     * `fn<Table><FieldName>_GetDescendants(@RootID, @MaxDepth)`
     */
    abstract generateDescendantsFunction(entity: EntityInfo, field: EntityFieldInfo): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates a TVF for querying all ancestors of an arbitrary node walking upward to the top-level root.
     * `fn<Table><FieldName>_GetAncestors(@RecordID)`
     */
    abstract generateAncestorsFunction(entity: EntityInfo, field: EntityFieldInfo): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates the SELECT expressions for hierarchy fields in a base view.
     * Projects: Root<Field>, <Field>Depth, <Field>Path, <Field>IsLeaf, <Field>ChildCount.
     */
    abstract generateHierarchyFieldSelect(entity: EntityInfo, field: EntityFieldInfo, alias: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates the JOIN clause for the hierarchy metadata function in a base view.
     */
    abstract generateHierarchyFieldJoin(entity: EntityInfo, field: EntityFieldInfo, alias: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Produces the canonical database function name for the hierarchy metadata helper function.
     */
    getHierarchyMetaFunctionName(entity: EntityInfo, field: EntityFieldInfo): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return `fn${entity.BaseTable}${field.Name}_GetHierarchyMeta`;
    }

    /**
     * Produces the canonical database function name for the descendants traversal helper function.
     */
    getDescendantsFunctionName(entity: EntityInfo, field: EntityFieldInfo): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return `fn${entity.BaseTable}${field.Name}_GetDescendants`;
    }

    /**
     * Produces the canonical database function name for the ancestors traversal helper function.
     */
    getAncestorsFunctionName(entity: EntityInfo, field: EntityFieldInfo): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return `fn${entity.BaseTable}${field.Name}_GetAncestors`;
    }

    /**
     * Produces the canonical database function name for the root ID helper function.
     */
    getRootIDFunctionName(entity: EntityInfo, field: EntityFieldInfo): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return `fn${entity.BaseTable}${field.Name}_GetRootID`;
    }

    /**
     * Generates a recursive root-ID function for a self-referencing FK field.
     * SQL Server: inline TVF with recursive CTE + OUTER APPLY in view.
     * PostgreSQL: scalar function with recursive CTE + LEFT JOIN LATERAL in view.
     */
    abstract generateRootIDFunction(entity: EntityInfo, field: EntityFieldInfo): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates the SELECT expression for a root ID field in a base view.
     * SQL Server: `rootFn.RootID AS [FieldRoot...]`
     * PostgreSQL: `root_fn.root_id AS "FieldRoot..."`
     */
    abstract generateRootFieldSelect(entity: EntityInfo, field: EntityFieldInfo, alias: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates the JOIN clause for a root ID function in a base view.
     * SQL Server: `OUTER APPLY [schema].[fnTable_GetRootID](t.ID) AS rootFn`
     * PostgreSQL: `LEFT JOIN LATERAL schema.fn_table_get_root_id(t."ID") AS root_fn ON true`
     */
    abstract generateRootFieldJoin(entity: EntityInfo, field: EntityFieldInfo, alias: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── PERMISSIONS ─────────────────────────────────────────────────────

    /**
     * Generates GRANT SELECT permission for a base view.
     */
    abstract generateViewPermissions(entity: EntityInfo): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates GRANT SELECT (and on SQL Server, managed-scope REVOKEs and column-level
     * FLS DENY SELECTs) for a specific target view belonging to `entity` (e.g. a registered
     * alternate base view). Defaults to `generateViewPermissions(entity)`.
     */
    GenerateViewPermissionsForTarget(
        entity: EntityInfo,
        _targetSchemaName: string,
        _targetViewName: string,
    ): string {
        return this.generateViewPermissions(entity);
    }

    /**
     * Generates REVOKE SELECT statements for a disabled alternate base view belonging to `entity`
     * so disabling a previously active alternate base view revokes its database read grants.
     */
    GenerateDisabledViewRevokePermissionsForTarget(
        _entity: EntityInfo,
        _targetSchemaName: string,
        _targetViewName: string,
    ): string {
        return '';
    }

    /**
     * Generates base-table DML `REVOKE` statements when a CRUD API flag
     * (`AllowCreateAPI`, `AllowUpdateAPI`, `AllowDeleteAPI`) is disabled for a
     * non-virtual entity. Overridden by platforms (e.g., PostgreSQL) where
     * schema-wide `ALTER DEFAULT PRIVILEGES` may grant table writes even when
     * no CRUD routine is generated.
     */
    GenerateDisabledCRUDRevokePermissions(
        _entity: EntityInfo,
        _type: CRUDType,
    ): string {
        return '';
    }

    /**
     * Generates GRANT EXECUTE permission for a CRUD routine.
     */
    abstract generateCRUDPermissions(entity: EntityInfo, routineName: string, type: CRUDType): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates GRANT EXECUTE permission for a full-text search function.
     */
    abstract generateFullTextSearchPermissions(entity: EntityInfo, functionName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── CASCADE DELETES ─────────────────────────────────────────────────

    /**
     * Generates the cascade delete/update SQL for a single related entity.
     * Called by the orchestrator for each FK relationship when CascadeDeletes is true.
     */
    abstract generateSingleCascadeOperation(context: CascadeDeleteContext): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Resolves which of the parent's primary-key columns a cascading FK references, so the
     * cascade's `WHERE <fk> = @<param>` binds to the matching `spDelete` parameter (one is
     * declared per parent PK column). An FK always targets exactly one column:
     *
     *  - Single-column parent key: the FK necessarily targets it — returned directly.
     *  - Composite parent key: the referenced column is `fkField.RelatedEntityFieldName`.
     *    When it names a parent PK column that column is returned; when it names nothing
     *    (metadata not yet synced) or a non-key unique column, `null` is returned because
     *    no `spDelete` parameter carries that value — the caller must skip the cascade
     *    rather than silently bind the FK to the wrong key column.
     */
    protected resolveCascadeParentKeyField(parentEntity: EntityInfo, fkField: EntityFieldInfo): EntityFieldInfo | null {
        if (parentEntity.PrimaryKeys.length === 1) {
            return parentEntity.FirstPrimaryKey; // first-pk-ok: single-column parent key; an FK targets exactly one column so it is this one
        }
        const referenced = (fkField.RelatedEntityFieldName ?? '').trim().toLowerCase();
        if (referenced.length === 0) {
            return null;
        }
        return parentEntity.PrimaryKeys.find((k: EntityFieldInfo) => k.Name.trim().toLowerCase() === referenced) ?? null;
    }

    /**
     * SQL comment emitted (and warning logged) when a cascade cannot be generated because the
     * FK on a composite-key parent does not resolve to one of the parent's key columns.
     */
    protected unresolvedCascadeKeyComment(parentEntity: EntityInfo, relatedEntity: EntityInfo, fkField: EntityFieldInfo): string {
        const referenced = (fkField.RelatedEntityFieldName ?? '').trim();
        const detail = referenced.length > 0
            ? `references ${parentEntity.Name}.${referenced}, which is not one of its primary key columns (${parentEntity.PrimaryKeys.map((k: EntityFieldInfo) => k.Name).join(', ')})`
            : `has no RelatedEntityFieldName, so the referenced column of composite-key parent ${parentEntity.Name} is unknown`;
        return `    -- WARNING: Cannot cascade to ${relatedEntity.Name}.${fkField.Name} — the FK ${detail}; no spDelete parameter carries that value`;
    }

    // ─── TIMESTAMP COLUMNS ───────────────────────────────────────────────

    /**
     * Generates ALTER TABLE statements to add __mj_CreatedAt and __mj_UpdatedAt columns.
     */
    abstract generateTimestampColumns(schema: string, tableName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── PARAMETER / FIELD HELPERS ───────────────────────────────────────

    /**
     * Returns true when codegen should emit a `<Param>_Clear` companion
     * parameter for the given field. The companion lets callers
     * disambiguate "leave unchanged / apply DB default" (omit the
     * parameter) from "explicitly set this column to NULL"
     * (`<Param>_Clear = 1`). Required only for nullable columns whose
     * database default is itself non-NULL — without the companion, a
     * caller could not preserve a literal NULL because the dialect's
     * `IsNull` wrap would always substitute the default.
     *
     * Routes the NULL-literal check through the dialect so future
     * dialects can override what "this value is NULL" looks like in
     * their generated SQL. Pure decision logic — no rendering.
     */
    protected needsClearCompanion(ef: EntityFieldInfo): boolean {
        return ef.AllowsNull;
    }

    /**
     * Builds the EXEC parameter fragment(s) for a single field when calling a
     * tolerant update SP. Returns an array of `@ParamName = value` strings.
     *
     * For most fields this is just `['@FieldName = @variable']`. But when
     * `clearValue` is true and the field has a `_Clear` companion (see
     * {@link needsClearCompanion}), an additional `@FieldName_Clear = 1` is
     * prepended so the tolerant SP actually sets the column to NULL instead
     * of treating the NULL parameter as "leave unchanged".
     *
     * **This is the single source of truth for the calling convention of
     * tolerant update SPs.** All codepaths that generate EXEC calls to
     * spUpdate — cascade-update cursors, future SP-to-SP calls, etc. —
     * should use this method to stay in sync with the SP declaration logic
     * in {@link generateCRUDParamString}.
     *
     * @param ef         The entity field being passed
     * @param valueExpr  The SQL expression for the value (e.g. `@prefixed_var`)
     * @param clearValue Whether this field is being explicitly set to NULL
     */
    protected buildExecParamForField(ef: EntityFieldInfo, valueExpr: string, clearValue: boolean = false): string[] {
        const parts: string[] = [];
        if (clearValue && this.needsClearCompanion(ef)) {
            parts.push(`@${ef.CodeName}_Clear = 1`);
        }
        parts.push(`@${ef.CodeName} = ${valueExpr}`);
        return parts;
    }

    /**
     * Returns true when this field should appear in the parameter list of
     * a CRUD routine for the given operation (`isUpdate` true → spUpdate,
     * false → spCreate). Pure decision logic shared across all dialects:
     * filters out virtual fields, special-date fields, auto-increment PKs
     * on create, etc. Subclasses that need additional dialect-specific
     * exclusion criteria can override.
     */
    /**
     * Delegates to {@link EntityFieldInfo.IsSPParameter} — the single source
     * of truth for whether a field appears as a parameter in `spCreate` /
     * `spUpdate`. Runtime data providers consume the same predicate so the
     * SP signature emitted here and the EXEC argument list built at save
     * time always agree.
     */
    protected shouldIncludeFieldInParams(ef: EntityFieldInfo, isUpdate: boolean): boolean {
        return ef.IsSPParameter(isUpdate);
    }

    /**
     * Tolerant-SP semantics: returns true when this parameter must be
     * provided by every caller (no default, no fallback). Pure decision
     * logic — Pillar 1 of the cross-app migration architecture.
     *
     * - PKs: required on update, optional on non-AutoIncrement create
     *   (codegen emits a default that lets the database supply the value).
     * - Non-PK on update: never required (merge semantics).
     * - Non-PK on create: required only when the column is NOT NULL with
     *   no database default — i.e. a value the DB has no way to fill in.
     */
    protected isParamRequired(ef: EntityFieldInfo, isUpdate: boolean): boolean {
        if (ef.IsPrimaryKey) {
            return isUpdate; // required on update, optional on create
        }
        if (isUpdate) {
            return false; // every non-PK update param is optional (merge semantics)
        }
        // Create: required only if NOT NULL with no DB default
        return !ef.AllowsNull && !ef.HasDefaultValue;
    }

    /**
     * Render hook: returns the SQL type token that should appear in a CRUD
     * parameter declaration for the given field. SQL Server emits the
     * entity-field's `SQLFullType` directly (T-SQL native); PostgreSQL maps
     * it through its type mapper. Override per dialect if your generated
     * SP signatures need a transformed type.
     */
    protected renderParameterType(ef: EntityFieldInfo): string {
        return ef.SQLFullType;
    }

    /**
     * Render hook: returns the default value for a field formatted for
     * embedding in a generated INSERT statement. The base implementation
     * delegates to `formatDefaultValue` (which handles SQL functions, quoted
     * literals, etc.). Dialects with type-strict semantics may need to
     * massage the value further — for example, PostgreSQL maps SQL Server
     * `BIT` literal defaults (`0`/`1`) to PG `BOOLEAN` literals
     * (`FALSE`/`TRUE`) so that `COALESCE(boolean_param, 0)` doesn't fail
     * with a type-mismatch error.
     */
    protected formatInsertDefaultValue(ef: EntityFieldInfo): string {
        return this.formatDefaultValue(ef.DefaultValue, ef.NeedsQuotes);
    }

    /**
     * Returns true when the field's database default must be resolved into its
     * parameter BEFORE the INSERT rather than inlined into the value list's
     * null-coalescing wrap. The base implementation inlines every default; a
     * dialect whose null-coalescing call rejects some default expressions
     * (SQL Server: `NEXT VALUE FOR` inside `ISNULL`/`CASE`) overrides this and
     * emits the assignments through {@link GeneratePreInsertDefaultAssignments}.
     */
    protected isPreInsertDefault(_ef: EntityFieldInfo): boolean {
        return false;
    }

    /**
     * Returns the statements that assign expression defaults (see
     * {@link isPreInsertDefault}) to their parameters before the INSERT of a
     * create routine. Empty when the dialect inlines every default.
     */
    GeneratePreInsertDefaultAssignments(_entity: EntityInfo): string {
        return '';
    }

    /**
     * Generates the parameter list string for a CRUD routine with tolerant
     * SP signatures (Pillar 1 of the cross-app migration architecture).
     *
     * Structural logic — what's required, what's optional, when a `_Clear`
     * companion appears — lives here in the base class and is shared across
     * dialects. The dialect-specific syntax (parameter prefix, default
     * keyword, type rendering) is delegated to:
     *   - `Dialect.ParameterRef(name)` — `@Name` vs. `p_name`
     *   - `Dialect.ParameterDefault(value)` — ` = NULL` vs. ` DEFAULT NULL`
     *   - `Dialect.NullLiteral` — `NULL` literal
     *   - `renderParameterType(ef)` — type formatting (T-SQL native vs. PG-mapped)
     *
     * Subclasses can override the hooks above without re-implementing the
     * full method. Subclasses can also override the method itself if their
     * dialect imposes additional constraints not modelable through hooks
     * (e.g. PostgreSQL's "all params after the first DEFAULT must also have
     * DEFAULTs" rule, which the PostgreSQL provider handles via override).
     */
    generateCRUDParamString(entityFields: EntityFieldInfo[], isUpdate: boolean): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        const dialect = this.Dialect;
        const nullDefault = dialect.ParameterDefault(dialect.NullLiteral);
        const parts: string[] = [];
        for (const ef of entityFields) {
            if (!this.shouldIncludeFieldInParams(ef, isUpdate)) continue;

            // _Clear companion is emitted immediately before its main parameter
            // for nullable columns whose database default is non-NULL.
            if (!ef.IsPrimaryKey && this.needsClearCompanion(ef)) {
                parts.push(`${dialect.ParameterRef(ef.CodeName + '_Clear')} ${dialect.BooleanParameterType()}${dialect.ParameterDefault(dialect.BooleanLiteral(false))}`);
            }

            const defaultClause = this.isParamRequired(ef, isUpdate) ? '' : nullDefault;
            parts.push(`${dialect.ParameterRef(ef.CodeName)} ${this.renderParameterType(ef)}${defaultClause}`);
        }
        return parts.join(',\n    ');
    }

    /**
     * Generates the column-list or value-list portion of an INSERT
     * statement, depending on whether `prefix` is empty (column names)
     * or non-empty (parameter values).
     *
     * **Empty `prefix`** — produces dialect-quoted column names suitable
     * for the `INSERT INTO ... (col1, col2)` clause.
     *
     * **Non-empty `prefix`** — produces the parameter-value list suitable
     * for the `VALUES (...)` clause, with tolerant-SP behavior:
     *   - Special-date fields are substituted with the dialect's
     *     `CurrentTimestampUTC()` (created/updated) or `NullLiteral`
     *     (deleted-at).
     *   - GUID fields with database defaults emit a `CASE` that detects
     *     the empty-GUID sentinel and falls back to the database default;
     *     otherwise wraps with `IsNull`.
     *   - Non-nullable fields with defaults are wrapped in
     *     `IsNull(@Param, default)`.
     *   - Nullable fields with non-NULL defaults emit a `_Clear`
     *     companion CASE so callers can distinguish "leave default"
     *     from "explicitly NULL."
     *   - Plain nullable fields with no default pass the parameter
     *     reference through directly (NULL flows through).
     *
     * Skips auto-increment, virtual, and non-updatable fields. The PK
     * column can be optionally excluded (used by the two-branch GUID-PK
     * insert pattern in `generateCRUDCreate`).
     *
     * Dialect-specific syntax is fully delegated to:
     *   - `Dialect.QuoteIdentifier`, `Dialect.ParameterRef`,
     *   - `Dialect.IsNull`, `Dialect.NullLiteral`,
     *   - `Dialect.CurrentTimestampUTC`, `Dialect.EmptyUUIDLiteral`,
     *   - `formatInsertDefaultValue(ef)` render hook (for type-strict
     *     dialects that need to massage default values).
     */
    GenerateInsertFieldString(entity: EntityInfo, entityFields: EntityFieldInfo[], prefix: string, excludePrimaryKey: boolean = false): string {
        const dialect = this.Dialect;
        const usingParameterPrefix = !!prefix && prefix.length > 0;
        const parts: string[] = [];
        for (const ef of entityFields) {
            // A caller-supplied PK is one the caller MUST provide on INSERT — i.e. a PK
            // that isn't auto-generated (no IDENTITY, no UUID-with-default) and that the
            // caller isn't explicitly excluding via excludePrimaryKey=true. This covers
            // composite PKs and single non-UUID PKs (e.g. string `Code` keys). Without
            // this exception, the !AllowUpdateAPI clause below silently strips these
            // out — the metadata discovery query hardcodes `AllowUpdateAPI=0` for every
            // PK row — and the generated INSERT becomes invalid.
            // AutoIncrement is evaluated PER COLUMN: on a composite key such as
            // (TenantID, ID IDENTITY) only the identity column is database-generated —
            // the other key columns are still caller-supplied and must stay in the list.
            const isCallerSuppliedPK = ef.IsPrimaryKey && !ef.AutoIncrement && !excludePrimaryKey;
            const isEnabledUserAuditField =
                ef.IsSpecialUserAuditField && !ef.IsVirtual && !ef.IsComputed && this.IsUserAuditTrackingEnabledForEntity(entity);
            if (ef.IsSpecialUserAuditField && !isEnabledUserAuditField) {
                continue;
            }
            if (
                (excludePrimaryKey && ef.IsPrimaryKey) ||
                ef.IsVirtual ||
                ef.IsComputed ||
                (!ef.AllowUpdateAPI && !isCallerSuppliedPK && !isEnabledUserAuditField) ||
                ef.AutoIncrement
            ) {
                continue;
            }

            if (!usingParameterPrefix) {
                // Column-name list: emit dialect-quoted identifier.
                parts.push(dialect.QuoteIdentifier(ef.Name));
                continue;
            }

            if (isEnabledUserAuditField) {
                parts.push(this.SessionUserExpression);
                continue;
            }

            // Parameter-value list (tolerant-SP semantics)
            if (ef.IsSpecialDateField) {
                if (ef.IsCreatedAtField || ef.IsUpdatedAtField) {
                    parts.push(this.SpecialDateTimestampUTC);
                } else {
                    parts.push(dialect.NullLiteral);
                }
                continue;
            }

            const paramRef = dialect.ParameterRef(ef.CodeName);

            if (ef.HasDefaultValue && this.isPreInsertDefault(ef)) {
                // The default is an expression that cannot sit inside ISNULL/CASE (e.g. NEXT VALUE
                // FOR). GeneratePreInsertDefaultAssignments already resolved it into the parameter
                // before the INSERT, so the value list only reads the parameter back.
                if (ef.AllowsNull && !ef.IsPrimaryKey && this.needsClearCompanion(ef)) {
                    const clearRef = dialect.ParameterRef(ef.CodeName + '_Clear');
                    parts.push(`CASE WHEN ${clearRef} = ${dialect.BooleanLiteral(true)} THEN ${dialect.NullLiteral} ELSE ${paramRef} END`);
                } else {
                    parts.push(paramRef);
                }
            } else if (ef.HasDefaultValue && !ef.AllowsNull && ef.IsUniqueIdentifier) {
                // GUID-PK insert: detect empty-sentinel and fall back to DB default
                const formattedDefault = this.formatInsertDefaultValue(ef);
                parts.push(`CASE WHEN ${paramRef} = ${dialect.EmptyUUIDLiteral()} THEN ${formattedDefault} ELSE ${dialect.IsNull(paramRef, formattedDefault)} END`);
            } else if (ef.HasDefaultValue && !ef.AllowsNull) {
                // Non-nullable with default: ISNULL/COALESCE merge
                const formattedDefault = this.formatInsertDefaultValue(ef);
                parts.push(dialect.IsNull(paramRef, formattedDefault));
            } else if (!ef.IsPrimaryKey && this.needsClearCompanion(ef)) {
                // Nullable with non-NULL default: _Clear companion CASE
                const formattedDefault = this.formatInsertDefaultValue(ef);
                const clearRef = dialect.ParameterRef(ef.CodeName + '_Clear');
                parts.push(`CASE WHEN ${clearRef} = ${dialect.BooleanLiteral(true)} THEN ${dialect.NullLiteral} ELSE ${dialect.IsNull(paramRef, formattedDefault)} END`);
            } else {
                // Plain pass-through (PKs, plain nullables, non-defaulted required fields)
                parts.push(paramRef);
            }
        }

        if (parts.length === 0 && !excludePrimaryKey) {
            console.warn(`[CodeGen] generateInsertFieldString produced an empty column list for entity "${entity.Name}" (${entity.SchemaName}.${entity.BaseTable}). This typically means all columns are PKs with no additional data columns.`);
        }

        return parts.join(',\n                ');
    }

    /** @deprecated Use {@link GenerateInsertFieldString}. */
    generateInsertFieldString(entity: EntityInfo, entityFields: EntityFieldInfo[], prefix: string, excludePrimaryKey: boolean = false): string {
        return this.GenerateInsertFieldString(entity, entityFields, prefix, excludePrimaryKey);
    }

    /**
     * Generates the SET clause body for an UPDATE statement with tolerant
     * merge semantics. Each non-PK column wraps the parameter with the
     * dialect's null-coalescing call against the column's existing value
     * (`SET [Col] = ISNULL(@Param, [Col])` on SQL Server,
     * `SET "col" = COALESCE(p_col, "col")` on PostgreSQL) so omitting a
     * parameter preserves the existing row value. Nullable columns whose
     * database default is non-NULL also emit a `_Clear` companion branch
     * that lets callers distinguish "leave unchanged" from "explicitly NULL."
     *
     * The full structural logic lives here in the base class; only the
     * per-line render is dialect-specific and that's resolved through the
     * `Dialect` accessor's helpers (`QuoteIdentifier`, `ParameterRef`,
     * `IsNull`, `NullLiteral`). Subclasses can override to customize line
     * formatting if a future dialect needs something different.
     */
    GenerateUpdateFieldString(entityFields: EntityFieldInfo[], entity?: EntityInfo): string {
        const dialect = this.Dialect;
        const parts: string[] = [];
        for (const ef of entityFields) {
            if (
                ef.IsPrimaryKey ||
                ef.IsVirtual ||
                ef.IsComputed ||
                !ef.AllowUpdateAPI ||
                ef.AutoIncrement ||
                ef.IsSpecialDateField ||
                ef.IsSpecialUserAuditField
            ) {
                continue;
            }
            const colRef = dialect.QuoteIdentifier(ef.Name);
            const paramRef = dialect.ParameterRef(ef.CodeName);
            if (this.needsClearCompanion(ef)) {
                const clearRef = dialect.ParameterRef(ef.CodeName + '_Clear');
                parts.push(`${colRef} = CASE WHEN ${clearRef} = ${dialect.BooleanLiteral(true)} THEN ${dialect.NullLiteral} ELSE ${dialect.IsNull(paramRef, colRef)} END`);
            } else {
                parts.push(`${colRef} = ${dialect.IsNull(paramRef, colRef)}`);
            }
        }
        if (parts.length > 0) {
            const updatedAtField = entityFields.find(
                f => f.Name.toLowerCase().trim() === EntityInfo.UpdatedAtFieldName.toLowerCase().trim()
            );
            if (updatedAtField) {
                parts.push(`${dialect.QuoteIdentifier(updatedAtField.Name)} = ${this.SpecialDateTimestampUTC}`);
            }
            const updatedByField = entityFields.find(
                f => !f.IsVirtual && f.Name.toLowerCase().trim() === EntityInfo.UpdatedByUserIDFieldName.toLowerCase().trim()
            );
            const shouldStampUpdatedBy = Boolean(updatedByField && entity && this.IsUserAuditTrackingEnabledForEntity(entity));
            if (shouldStampUpdatedBy && updatedByField) {
                parts.push(`${dialect.QuoteIdentifier(updatedByField.Name)} = ${this.SessionUserExpression}`);
            }
        }
        return parts.join(',\n        ');
    }

    /** @deprecated Use {@link GenerateUpdateFieldString}. */
    generateUpdateFieldString(entityFields: EntityFieldInfo[], entity?: EntityInfo): string {
        return this.GenerateUpdateFieldString(entityFields, entity);
    }

    /**
     * Resolves whether CodeGen should emit/maintain `__mj_CreatedByUserID` and
     * `__mj_UpdatedByUserID` assignments for `entity`, respecting `EXCLUDED_USER_AUDIT_ENTITIES`,
     * per-entity `Entity.Configuration.TrackUserAuditColumns`, and global `configInfo.trackUserAuditColumns`.
     */
    public IsUserAuditTrackingEnabledForEntity(entity: EntityInfo): boolean {
        if (!entity || IsExcludedFromUserAuditColumns(entity.Name)) {
            return false;
        }
        const rawConfig = entity.ConfigurationObject ?? entity.Configuration;
        const globalDefault = configInfo?.trackUserAuditColumns ?? false;
        return ResolveTrackUserAuditColumns(rawConfig, globalDefault);
    }

    // ─── USER-AUDIT COLUMNS (__mj_CreatedByUserID / __mj_UpdatedByUserID) ────

    /**
     * Dialect SQL expression that safely extracts the caller's UUID from the canonical
     * `mj.user_id` session variable, evaluating to SQL `NULL` when unset or invalid.
     */
    public get SessionUserExpression(): string {
        throw new Error(`${this.constructor.name} does not implement SessionUserExpression.`);
    }

    /**
     * Native UUID column data type for user-audit columns (`UNIQUEIDENTIFIER` / `UUID`).
     */
    public get UserAuditColumnType(): string {
        throw new Error(`${this.constructor.name} does not implement UserAuditColumnType.`);
    }

    /**
     * Returns `true` when an existing `INFORMATION_SCHEMA.COLUMNS.COLUMN_DEFAULT` value is
     * semantically equivalent to this dialect's {@link SessionUserExpression} default (accounting
     * for platform-specific catalog expression normalization so CodeGen stays 100% idempotent).
     */
    public IsSessionUserDefaultEquivalent(_actualDefault: string | null | undefined): boolean {
        return false;
    }

    /**
     * Generates `ALTER TABLE ... ADD` SQL for a CodeGen-managed user-audit column with its
     * `<SessionUserExpression>` default applied on BOTH nullable (`NULL`) and non-nullable
     * (`NOT NULL`) configurations.
     */
    public AddUserAuditColumnSQL(_schema: string, _tableName: string, _columnName: string, _nullable: boolean): string {
        throw new Error(`${this.constructor.name} does not implement AddUserAuditColumnSQL.`);
    }

    /**
     * Generates `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY (...) REFERENCES User(ID) ON DELETE NO ACTION`
     * SQL for a CodeGen-managed user-audit column.
     */
    public AddUserAuditForeignKeySQL(_schema: string, _tableName: string, _columnName: string, _mjCoreSchema: string): string {
        throw new Error(`${this.constructor.name} does not implement AddUserAuditForeignKeySQL.`);
    }

    /**
     * Returns a catalog query returning `{ TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME }` for all
     * existing foreign keys on `entities` whose column is a user-audit column referencing
     * `${mjCoreSchema}.User(ID)`.
     */
    public GetUserAuditForeignKeysSQL(
        _entities: ReadonlyArray<{ SchemaName: string; BaseTable: string }>,
        _mjCoreSchema: string
    ): string {
        throw new Error(`${this.constructor.name} does not implement GetUserAuditForeignKeysSQL.`);
    }

    /**
     * Returns a lightweight 1-row probe query returning a single row when `[schema].[tableName]`
     * already contains at least one row (empty result set when the table is empty). Used before
     * adding a `NOT NULL` user-audit column so populated tables fail fast with a clear two-step
     * adoption message instead of executing failing DDL.
     */
    public TableHasRowsSQL(_schema: string, _tableName: string): string {
        throw new Error(`${this.constructor.name} does not implement TableHasRowsSQL.`);
    }

    /**
     * Returns a lightweight 1-row probe query returning a single row when `[schema].[tableName]`
     * has at least one row where `[columnName] IS NULL`. Used before tightening a nullable
     * user-audit column to `NOT NULL` so CodeGen fails cleanly before dropping its default constraint.
     */
    public ColumnHasNullValuesSQL(_schema: string, _tableName: string, _columnName: string): string {
        throw new Error(`${this.constructor.name} does not implement ColumnHasNullValuesSQL.`);
    }

    /**
     * Alters ONLY the nullability of an existing column when its data type already matches.
     * On PostgreSQL, omitting `TYPE <dataType>` is required so `SET NOT NULL` / `DROP NOT NULL`
     * succeeds when views (such as the entity's base view) already depend on the column.
     */
    public AlterColumnNullabilitySQL(schema: string, tableName: string, columnName: string, dataType: string, nullable: boolean): string {
        return this.alterColumnTypeAndNullabilitySQL(schema, tableName, columnName, dataType, nullable);
    }

    // ─── ROUTINE NAMING ──────────────────────────────────────────────────

    /**
     * Returns the name of the CRUD routine for an entity.
     * SQL Server: `spCreateEntityName`
     * PostgreSQL: `fn_create_entity_name`
     */
    abstract getCRUDRoutineName(entity: EntityInfo, type: CRUDType): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── SQL HEADERS ─────────────────────────────────────────────────────

    /**
     * Generates a comment header for a generated SQL file.
     */
    abstract generateSQLFileHeader(entity: EntityInfo, itemName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates a comment header for the combined all-entities SQL file.
     */
    abstract generateAllEntitiesSQLFileHeader(): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── UTILITY ─────────────────────────────────────────────────────────

    /**
     * Formats a default value for use in generated SQL.
     * Handles SQL functions (GETUTCDATE, gen_random_uuid, etc.) and literal values.
     */
    abstract formatDefaultValue(defaultValue: string, needsQuotes: boolean): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Builds primary key variable declarations, select fields, fetch-into, and SP param strings
     * for use in cursor-based cascade operations.
     */
    abstract buildPrimaryKeyComponents(entity: EntityInfo, prefix?: string): {  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to
        varDeclarations: string;
        selectFields: string;
        fetchInto: string;
        routineParams: string;
    };

    // ─── DATABASE INTROSPECTION ──────────────────────────────────────────

    /**
     * Returns a SQL query string to retrieve the current view definition from the database.
     * SQL Server: `SELECT OBJECT_DEFINITION(OBJECT_ID('[schema].[viewName]')) AS ViewDefinition`
     * PostgreSQL: `SELECT pg_get_viewdef('"schema"."viewName"'::regclass, true) AS "ViewDefinition"`
     *
     * The result set must include a column named `ViewDefinition`.
     */
    abstract getViewDefinitionSQL(schema: string, viewName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Returns a SQL query string to retrieve the primary key index name for a table.
     * SQL Server: queries `sys.indexes` + `sys.key_constraints`
     * PostgreSQL: queries `pg_index` + `pg_class`
     *
     * The result set must include a column named `IndexName`.
     */
    abstract getPrimaryKeyIndexNameSQL(schema: string, tableName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Returns a SQL query string to check if a given column is part of a composite unique constraint.
     * The query should accept the schema, table, and column name as parameters (platform-specific).
     *
     * The orchestrator checks `result.recordset.length > 0` to determine if the column
     * participates in a multi-column unique index.
     *
     * Note: Implementations should return the SQL query string. The orchestrator is responsible
     * for executing the query with proper parameterization for the target database platform.
     */
    abstract getCompositeUniqueConstraintCheckSQL(schema: string, tableName: string, columnName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Returns a query listing every non-primary-key unique index (or unique constraint) that
     * contains a column, one row per index, with two columns:
     * - `KeyColumnCount`: the number of key columns in the index, not counting INCLUDE columns
     * - `IsIncludedColumn`: true when the column is only an INCLUDE column of that index
     *
     * A column that is unique on its own has a row with `KeyColumnCount = 1` and
     * `IsIncludedColumn = false`. `EntityField.IsUnique` cannot tell that apart: schema sync sets it
     * on every column of a composite unique constraint.
     *
     * The default returns null, meaning the platform cannot answer; callers then keep relying on
     * `EntityField.IsUnique`.
     */
    public GetUniqueIndexMembershipSQL(schema: string, tableName: string, columnName: string): string | null {
        return null;
    }

    /**
     * Returns a SQL query string to check if a foreign key index already exists.
     * Used by the orchestrator to conditionally create FK indexes.
     * SQL Server: queries `sys.indexes` with OBJECT_ID
     * PostgreSQL: queries `pg_indexes`
     *
     * The result set should return rows if the index exists (length > 0 means exists).
     */
    abstract getForeignKeyIndexExistsSQL(schema: string, tableName: string, indexName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Returns the batch separator for the database platform.
     * SQL Server: 'GO'
     * PostgreSQL: '' (empty string, uses semicolons)
     */
    get BatchSeparator(): string {
        return this.Dialect.BatchSeparator();
    }

    // ─── METADATA MANAGEMENT: STORED PROCEDURE CALLS ─────────────────

    /**
     * Generates SQL to invoke a stored procedure or function.
     * SQL Server: `EXEC [schema].[spName] @Param1='val1', @Param2='val2'`
     * PostgreSQL: `SELECT * FROM schema."spName"('val1', 'val2')`
     *
     * @param schema The schema containing the routine.
     * @param routineName The routine name (e.g., `spUpdateExistingEntitiesFromSchema`).
     * @param params Ordered array of parameter values as pre-formatted SQL strings.
     *              For SQL Server these become `@ParamName='value'` pairs;
     *              for PostgreSQL they become positional arguments.
     * @param paramNames Optional parameter names for SQL Server's `@Name=value` syntax.
     *                   Ignored on PostgreSQL.
     * @param discardResult Set for routines whose rows the caller never reads. PostgreSQL needs to
     *                   know: its default `SELECT * FROM routine(...)` form is rejected outright for
     *                   a function returning `SETOF record` ("a column definition list is required
     *                   for functions returning record"), and a routine that only performs work has
     *                   no column list to give. SQL Server's `EXEC` is unaffected and ignores this.
     */
    abstract callRoutineSQL(schema: string, routineName: string, params: string[], paramNames?: string[], discardResult?: boolean): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── METADATA MANAGEMENT: CONDITIONAL INSERT ─────────────────────

    /**
     * Generates a conditional INSERT statement (insert only if not exists).
     * SQL Server: `IF NOT EXISTS (checkQuery) BEGIN insertSQL END`
     * PostgreSQL: `DO $$ BEGIN IF NOT EXISTS (checkQuery) THEN insertSQL; END IF; END $$`
     *
     * **Both arguments must already be identifier-quoted by the caller** (`qi()`/`qs()`).
     * On PostgreSQL the result is a `DO $$ ... $$` block, and the identifier auto-quoter
     * (`quoteSQLForExecution`, applied later by `runQuery`/`LogSQLAndExecute`) skips dollar-quoted
     * blocks wholesale — it cannot know whether their contents are SQL or literal text. So this is
     * the one SQL-building path where the usual "write it bare, the quoter handles it" convention
     * does not hold: a bare `ID` survives to PG folded as `id` and the statement fails every run.
     *
     * @param checkQuery The SELECT query to check for existence. Identifiers must be pre-quoted.
     * @param insertSQL The INSERT statement to execute if the check returns no rows. Identifiers must be pre-quoted.
     */
    abstract conditionalInsertSQL(checkQuery: string, insertSQL: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Wraps an INSERT statement with a conditional existence check at the statement level.
     * SQL Server: Adds `IF NOT EXISTS (...) BEGIN` prefix and `END` suffix.
     * PostgreSQL: Adds `ON CONFLICT DO NOTHING` suffix (no prefix needed).
     *
     * @param conflictCheckSQL The SQL Server existence check query. Ignored on PostgreSQL.
     * @returns An object with `prefix` and `suffix` strings to wrap around the INSERT.
     */
    abstract wrapInsertWithConflictGuard(conflictCheckSQL: string): { prefix: string; suffix: string };  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── METADATA MANAGEMENT: DDL OPERATIONS ─────────────────────────

    /**
     * Generates ALTER TABLE ... ADD COLUMN SQL.
     * SQL Server: `ALTER TABLE [schema].[table] ADD colName TYPE [NOT] NULL [DEFAULT expr]`
     * PostgreSQL: `ALTER TABLE schema."table" ADD COLUMN "colName" TYPE [NOT] NULL [DEFAULT expr]`
     */
    abstract addColumnSQL(schema: string, tableName: string, columnName: string, dataType: string, nullable: boolean, defaultExpression?: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates ALTER TABLE ... ALTER COLUMN to change type and nullability.
     * SQL Server: `ALTER TABLE ... ALTER COLUMN col TYPE NULL|NOT NULL`
     * PostgreSQL: `ALTER TABLE ... ALTER COLUMN "col" TYPE type, ALTER COLUMN "col" SET|DROP NOT NULL`
     */
    abstract alterColumnTypeAndNullabilitySQL(schema: string, tableName: string, columnName: string, dataType: string, nullable: boolean): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates SQL to add a default constraint/value to a column.
     * SQL Server: `ALTER TABLE ... ADD CONSTRAINT DF_name DEFAULT expr FOR [col]`
     * PostgreSQL: `ALTER TABLE ... ALTER COLUMN "col" SET DEFAULT expr`
     */
    abstract addDefaultConstraintSQL(schema: string, tableName: string, columnName: string, defaultExpression: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates SQL to drop an existing default constraint from a column.
     * SQL Server: Dynamic lookup of constraint name from sys catalog + DROP.
     * PostgreSQL: Dynamic lookup from pg_catalog + ALTER COLUMN DROP DEFAULT.
     */
    abstract dropDefaultConstraintSQL(schema: string, tableName: string, columnName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates a DROP statement for a database object (view/procedure/function).
     * SQL Server: `IF OBJECT_ID('...', 'P') IS NOT NULL DROP PROCEDURE ...`
     * PostgreSQL: `DROP FUNCTION IF EXISTS ... CASCADE`
     *
     * Note: This differs from `generateDropGuard()` which is used for CREATE OR REPLACE
     * patterns. This method is used for cleanup operations.
     */
    abstract dropObjectSQL(objectType: 'VIEW' | 'PROCEDURE' | 'FUNCTION', schema: string, name: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── METADATA MANAGEMENT: VIEW INTROSPECTION ─────────────────────

    /**
     * Returns SQL to check if a view exists.
     * The query uses `@ViewName` and `@SchemaName` as named parameters.
     * Returns 1 row if the view exists.
     */
    abstract getViewExistsSQL(): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Returns SQL to get column metadata for a view or table.
     * Result columns: FieldName, Type, Length, Precision, Scale, AllowsNull.
     */
    abstract getViewColumnsSQL(schema: string, viewName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Whether view column introspection ({@link getViewColumnsSQL}) accurately reports NOT NULL
     * nullability for view columns.
     * - SQL Server: `true` — `sys.columns.is_nullable` derives view-column nullability from underlying columns/expressions.
     * - PostgreSQL: `false` — `pg_attribute.attnotnull` is ALWAYS `false` on views, so CodeGen must not
     *   clobber authored non-null virtual entity fields (or PKs) to `AllowsNull = true`.
     */
    get ViewColumnsReportNullability(): boolean {
        return true;
    }

    // ─── METADATA MANAGEMENT: TYPE SYSTEM ────────────────────────────

    /**
     * Returns the native timestamp-with-timezone type name for this platform.
     * SQL Server: `DATETIMEOFFSET`
     * PostgreSQL: `TIMESTAMPTZ`
     */
    abstract get TimestampType(): string;

    /**
     * Compares two data type names, accounting for platform-specific aliases.
     * For example, PostgreSQL reports `timestamp with time zone` in information_schema
     * but DDL uses `timestamptz`.
     *
     * @param reported The type name as reported by the database catalog.
     * @param expected The expected type name (from DDL or configuration).
     * @returns True if the types are equivalent.
     */
    abstract compareDataTypes(reported: string, expected: string): boolean;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── METADATA MANAGEMENT: PLATFORM CONFIGURATION ─────────────────

    /**
     * Returns an array of system schema names that should be excluded from
     * metadata synchronization. Empty array if the platform has no system
     * schemas that need excluding.
     * SQL Server: `[]` (no system schemas need excluding)
     * PostgreSQL: `['information_schema', 'pg_catalog', 'pg_toast', ...]`
     */
    abstract getSystemSchemasToExclude(): string[];  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Whether this platform needs explicit view refresh after schema changes.
     * SQL Server: `true` (uses `sp_refreshview`)
     * PostgreSQL: `false` (views resolve at query time)
     */
    abstract get NeedsViewRefresh(): boolean;

    /**
     * Generates SQL to refresh/recompile a view.
     * SQL Server: `EXEC sp_refreshview 'schema.viewName';`
     * PostgreSQL: returns empty string (no-op).
     */
    abstract generateViewRefreshSQL(schema: string, viewName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * SQL that rebinds a layered entity's application-owned outer view after the
     * inner generated view has been rewritten. SQL Server: empty here — the
     * outer is `sp_refreshview`'d via {@link generateViewRefreshSQL}. PostgreSQL:
     * a call to `__mj.spRebindLayeredOuterView` that restars `g.*` from
     * `pg_get_viewdef` so newly added inner columns appear on the wrapper.
     *
     * Default is empty: platforms that do not need a distinct rebind step leave
     * it alone. Must be a complete statement. The caller guards it on the outer
     * view existing (bootstrap pass).
     */
    generateLayeredOuterRebindSQL(_entity: EntityInfo): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return '';
    }

    /**
     * SQL that rebinds an alternate base view after its entity's base view (or parent
     * alternate view) has been regenerated. SQL Server: empty here — the alternate view
     * is refreshed via {@link generateViewRefreshSQL}. PostgreSQL: invokes
     * `__mj.spRebindLayeredOuterView` against the immediate inner view.
     */
    GenerateAlternateBaseViewRebindSQL(
        _entity: EntityInfo,
        _altViewSchema: string,
        _altViewName: string,
        _innerViewName: string,
    ): string {
        return '';
    }

    /**
     * Returns SQL to query catalog dependencies of a view (`ReferencedSchema`, `ReferencedObject`, `ReferencedType`).
     * Used by alternate base view parity/safety checks.
     */
    getViewDependenciesSQL(_schema: string, _viewName: string): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this
        return '';
    }

    /**
     * Wraps `innerSQL` so it runs only when the named view already exists.
     *
     * Used for objects CodeGen refreshes or grants on but does NOT create — specifically the
     * application-owned outer view of a layered entity. On the first CodeGen pass after layering is
     * enabled, that view legitimately does not exist yet: it selects from the inner view that this
     * very pass is creating, so it cannot have been created earlier. Emitting an unguarded
     * `sp_refreshview`/`GRANT` against it fails the run and blocks the only path to setting layering
     * up. Every later pass finds the view present and behaves identically to the unguarded form.
     *
     * @param schema Schema of the view whose existence gates `innerSQL`
     * @param viewName View whose existence gates `innerSQL`
     * @param innerSQL Statements to run when the view exists. Must be a complete statement batch.
     */
    abstract generateIfViewExistsSQL(schema: string, viewName: string, innerSQL: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates a simple test query to validate a view is functional.
     * SQL Server: `SELECT TOP 1 * FROM [schema].[viewName]`
     * PostgreSQL: `SELECT * FROM "schema"."viewName" LIMIT 1`
     */
    abstract generateViewTestQuerySQL(schema: string, viewName: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Whether this platform needs a post-sync fix for virtual field nullability.
     * SQL Server: `false`
     * PostgreSQL: `true` (PG view columns always report attnotnull=false)
     */
    abstract get NeedsVirtualFieldNullabilityFix(): boolean;

    // ─── METADATA MANAGEMENT: SQL QUOTING ────────────────────────────

    /**
     * Quotes mixed-case identifiers in a raw SQL string for execution.
     * SQL Server: returns the SQL unchanged (case-insensitive identifiers).
     * PostgreSQL: double-quotes PascalCase identifiers to preserve case.
     */
    abstract quoteSQLForExecution(sql: string): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── METADATA MANAGEMENT: DEFAULT VALUE PARSING ──────────────────

    /**
     * Parses a raw default-value string from the database catalog into a clean value.
     * SQL Server: strips wrapping parens and N'' prefix, e.g. `(getdate())` → `getdate()`
     * PostgreSQL: strips `::type` casts, recognizes `nextval()` as auto-increment (returns null).
     *
     * @returns The cleaned default value, or `null` if the column has no meaningful default.
     */
    abstract parseColumnDefaultValue(sqlDefaultValue: string): string | null;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    // ─── METADATA MANAGEMENT: COMPLEX SQL GENERATION ─────────────────

    /**
     * Generates the SQL to retrieve pending entity fields that exist in the database
     * but not yet in the MJ metadata. This is a large, platform-specific query.
     *
     * @param mjCoreSchema The MJ core schema name (e.g., `__mj`).
     * @param entityIDs Optional list of entity UUIDs to scope the query to. When provided,
     *   the query filters to fields belonging to those entities only — used by Pass 2 to
     *   avoid re-scanning the entire schema for entities that haven't changed. `undefined`
     *   or empty preserves the prior unscoped behavior.
     */
    abstract getPendingEntityFieldsSQL(mjCoreSchema: string, entityIDs?: string[], excludeSchemas?: string[]): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Returns an additional WHERE clause fragment for the check-constraints query.
     * SQL Server: ` WHERE SchemaName NOT IN (...)` when excludeSchemas is provided.
     * PostgreSQL: empty string (the PG view already handles schema filtering).
     */
    abstract getCheckConstraintsSchemaFilter(excludeSchemas: string[]): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Returns an additional WHERE clause fragment for the missing-base-tables query.
     * SQL Server: ` WHERE VirtualEntity=0`
     * PostgreSQL: empty string (PG query doesn't need this filter).
     */
    abstract getEntitiesWithMissingBaseTablesFilter(): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Generates SQL to fix virtual field nullability after metadata sync.
     * PostgreSQL: Updates AllowsNull for virtual fields based on the FK column's nullability.
     * SQL Server: returns empty string (no fix needed).
     *
     * @param mjCoreSchema The MJ core schema name.
     * @param excludeSchemas Optional schemas excluded from this CodeGen run.
     */
    abstract getFixVirtualFieldNullabilitySQL(mjCoreSchema: string, excludeSchemas?: string[]): string;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Returns DDL that creates/replaces the platform's metadata-management
     * support objects (introspection views and the routines manage-metadata
     * invokes via {@link callRoutineSQL}), or `null` when the platform ships
     * them through migrations instead.
     *
     * These objects are CodeGen's own machinery — only CodeGen calls them —
     * so platforms that return DDL here get it executed (idempotently) at the
     * start of every manageMetadata run. That guarantees the objects can
     * never be missing or version-skewed relative to the CodeGenLib code that
     * calls them.
     *
     * SQL Server: returns `null` (objects ship in the baseline migrations).
     * PostgreSQL: returns the full support-object DDL.
     */
    getMetadataSupportObjectsSQL(_mjCoreSchema: string): string | null {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return null;
    }

    // ─── METADATA MANAGEMENT: SQL FILE EXECUTION ─────────────────────

    /** Object-level failures recorded by {@link executeSQLFileViaShell} since the last {@link ClearSQLObjectFailures}. */
    protected sqlObjectFailures: SQLObjectFailure[] = [];

    /**
     * The failed batches {@link executeSQLFileViaShell} recorded since the last
     * {@link ClearSQLObjectFailures}, each named by the object it acts on. Empty for a provider
     * that does not record them.
     */
    public get SQLObjectFailures(): ReadonlyArray<SQLObjectFailure> {
        return this.sqlObjectFailures;
    }

    /** Forgets the recorded object-level failures, so a caller can scope them to one step. */
    public ClearSQLObjectFailures(): void {
        this.sqlObjectFailures = [];
    }

    /**
     * Executes a SQL file using the platform's native CLI tool (sqlcmd/psql).
     * The implementation is responsible for reading connection configuration
     * from the environment or config objects.
     *
     * @param filePath Path to the SQL file to execute.
     * A provider that runs the file batch by batch should also add each failed batch to
     * {@link SQLObjectFailures}.
     *
     * @returns True if execution succeeded, false otherwise.
     */
    abstract executeSQLFileViaShell(filePath: string): Promise<boolean>;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to

    /**
     * Reduces a CRUD routine definition — a generated script or the live catalog text — to a
     * canonical form, so CodeGen can tell when the live routine no longer matches what it would
     * generate now (a column default or type changed before CodeGen ran, or a cascade target
     * dropped a column). Two definitions that normalize to the same string are treated as equal.
     *
     * Returns `null` when the platform does not support the comparison or the text holds no
     * routine; callers then fall back to their other regeneration triggers. The base returns
     * `null`; SQL Server implements it against `OBJECT_DEFINITION`.
     */
    NormalizeRoutineDefinitionForComparison(_definition: string): string | null {
        return null;
    }

    /**
     * Optional — dialect-specific fast path for regenerating a single entity's
     * base view with recovery logic.
     *
     * When provided, the orchestration layer (sql.ts regenerateFailedBaseViews)
     * will route regeneration through this method instead of the generic
     * write-temp-file-and-shell-out path. Implementations can add capture/
     * recovery behavior around the `CREATE OR REPLACE VIEW` — e.g. PG's 42P16
     * capture-and-restore fallback that preserves dependent views, functions,
     * grants, comments, and ownership across the unavoidable DROP CASCADE.
     *
     * @param entity The entity whose base view is being regenerated.
     * @param viewSQL The full output of generateBaseView for this entity.
     * @param willRegenerate Optional set of `"schema.viewName"` strings for
     *                       views the caller will regenerate later in the same
     *                       run — implementations may skip restoring those
     *                       dependents since CodeGen will recreate them.
     * @throws Error on failure — callers should treat this identically to any
     *               other per-entity regeneration failure (collected into the
     *               batch summary, halts the install in strict mode).
     */
    regenerateBaseView?(  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to
        entity: EntityInfo,
        viewSQL: string,
        willRegenerate?: Set<string>
    ): Promise<void>;

    /**
     * Optional — dialect-specific phased execution of a single entity's full
     * CodeGen SQL package (view, CRUD functions, permissions) for the main
     * per-entity run path.
     *
     * Default path concatenates all the SQL and hands it to the shell executor,
     * which runs it as a single multi-statement query. When any statement
     * fails, pg's simple-query protocol aborts the rest of the batch — so a
     * view that fails 42P16 silently blocks the CREATE FUNCTIONs that follow
     * for the same entity.
     *
     * Providers that implement this method run the pieces in separate phases
     * so a failure in phase 1 prevents phase 2 from producing functions that
     * reference a missing or stale view. PG's implementation additionally
     * routes the view phase through the 42P16 capture/restore fallback.
     *
     * Phasing contract:
     *   Phase 0 = TVF DDL (tvfSQL) — root-ID functions for recursive FKs that
     *             the base view references. Must run before phase 1 or PG
     *             rejects the view with `function does not exist`.
     *   Phase 1 = view DDL (viewSQL) — may invoke provider-specific recovery.
     *   Phase 2 = CRUD function DDL — ONLY runs if phase 1 succeeded.
     *   Phase 3 = full-text search DDL (ftsSQL) — runs after the view phase
     *             because the search function's result type is the base view.
     *   Phase 4 = index DDL (indexStatements) — foreign-key and soft-PK indexes,
     *             one statement at a time. Ownership errors warn and continue;
     *             other failures are reported as phase `indexes` without skipping
     *             the permissions phase.
     *   Phase 5 = view permissions (viewPermSQL) — runs only if the earlier
     *             phases (other than indexes) succeeded.
     * The `success`/`phase` pair in the result identifies exactly where things
     * fell over so the caller doesn't have to bisect.
     */
    executeEntityPhased?(opts: {  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to
        entity: EntityInfo;
        /** Root-ID TVF DDL emitted ahead of the view. Empty when the entity
         *  has no recursive ParentID FKs. */
        tvfSQL: string;
        viewSQL: string;
        crudCreateSQL: string;
        crudUpdateSQL: string;
        crudDeleteSQL: string;
        /** Full-text search DDL (tsvector column/trigger/index plus the search
         *  function). Empty when the entity has no full-text search. Must run
         *  AFTER the view phase — the search function `RETURNS SETOF <baseview>`,
         *  so it cannot be created against a missing or stale view. */
        ftsSQL: string;
        /** Automatic index DDL (foreign-key and soft-PK `CREATE INDEX` statements), one
         *  statement per element, as written to the entity's index file. Empty/omitted when
         *  the entity gets no automatic indexes. */
        indexStatements?: ReadonlyArray<string>;
        viewPermSQL: string;
        /** Probe from {@link GenerateDeclaredViewProbeSQL}; a failure leaves the existing view in place. */
        viewProbeSQL?: string | null;
        willRegenerate?: Set<string>;
        OnDependentViewUnrestored?: (schema: string, viewName: string) => void;
    }): Promise<PhasedExecutionResult>;

    // ─── POST-RUN VALIDATION ─────────────────────────────────────────────

    /**
     * Returns a SQL query that lists every stored procedure / function name in
     * the given schemas. Used by the post-run CRUD validator to diff expected
     * vs actual routine presence in one round trip.
     *
     * The result set must contain exactly two columns:
     *   `schema_name` — the schema the routine lives in
     *   `routine_name` — the proc/function name as stored in the catalog
     *
     * SQL Server: queries `sys.objects` for procedures and functions.
     * PostgreSQL: queries `pg_proc` joined to `pg_namespace`.
     *
     * Default: returns empty string. Providers that don't implement this opt
     * out of the post-run CRUD validator (the validator returns no missing
     * when this returns empty), preserving backwards compatibility for
     * downstream subclasses that haven't been updated.
     *
     * @param schemas List of schemas to scan. Empty array returns no rows.
     */
    getRoutineNamesBySchemaSQL(_schemas: string[]): string {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return '';
    }

    /**
     * Returns SQL querying all existing non-heap relational indexes and their ordered key columns
     * in the given schemas.
     * Result rows MUST expose `schema_name`, `table_name`, and `index_name`, and SHOULD also
     * expose `has_filter`, `is_disabled`, `is_hypothetical`, `key_ordinal` (1-based key position,
     * excluding `INCLUDE`d columns), and `column_name` so `SQLCodeGenBase` can recognize both exact
     * index names AND unfiltered, enabled, non-hypothetical indexes whose leading key columns
     * already cover a generated index (matching the `IF NOT EXISTS` guard emitted by
     * `formatIndexStatement` / `formatCompositeIndexStatement`).
     *
     * Used by `SQLCodeGenBase` to detect missing generated FK / soft-PK indexes on unmodified
     * entities so Run 1 force-logs and creates them inside `TempBatchFile` rather than deferring
     * creation to a Run 2 fallback over combined files (which would break `warm-twice` idempotency).
     *
     * Default: returns empty string (opts out of missing-index detection).
     */
    public GetIndexNamesBySchemaSQL(_schemas: string[]): string {
        return '';
    }

    /**
     * Cross-checks the entity-level Allow*API/sp*Generated/sp* configuration
     * against the routines actually present in the database after CodeGen
     * finishes. Returns one entry per missing routine.
     *
     * **Why this exists:** silent generation gaps (e.g. an entity dropped
     * because an upstream batch errored, or stale entity-field metadata
     * causing the PK check to fail) historically reported success at the
     * pipeline level while leaving runtime CRUD broken. This validator turns
     * that into a loud, actionable failure list before the install pipeline
     * exits.
     *
     * **What's expected per entity:**
     * - Skip virtual entities (no DB-backed routines).
     * - For each of Create / Update / Delete:
     *   - Skip when the corresponding `Allow{Type}API` flag is false.
     *   - Look up the routine name via `getCRUDRoutineName` (which honors
     *     `entity.spCreate`/`spUpdate`/`spDelete` overrides; otherwise returns
     *     the dialect-generated default).
     *   - Report it as missing when not found in the DB catalog.
     *
     * Schema-level case sensitivity: SQL Server is case-insensitive,
     * PostgreSQL is case-preserving. Both lookups normalize via lowercase to
     * keep the validator dialect-agnostic.
     *
     * Default implementation works for both dialects via the
     * `getRoutineNamesBySchemaSQL` helper. Providers may override to add
     * platform-specific shortcuts (e.g. checking only `sys.procedures` on
     * SQL Server) but the default is fine for all current dialects.
     */
    async ValidateExpectedCRUDFunctions(
        pool: CodeGenConnection,
        entities: EntityInfo[],
    ): Promise<CRUDValidationMissing[]> {
        // Build the expected list: one entry per entity × Create/Update/Delete
        // where the entity opts in via Allow{Type}API and isn't a virtual entity.
        const expected: CRUDValidationMissing[] = [];
        const schemas = new Set<string>();
        for (const entity of entities) {
            if (entity.VirtualEntity) continue;
            schemas.add(entity.SchemaName);
            if (entity.AllowCreateAPI) {
                expected.push({
                    entity: entity.Name,
                    schema: entity.SchemaName,
                    type: 'create',
                    expectedRoutine: this.getCRUDRoutineName(entity, CRUDType.Create),
                });
            }
            if (entity.AllowUpdateAPI) {
                expected.push({
                    entity: entity.Name,
                    schema: entity.SchemaName,
                    type: 'update',
                    expectedRoutine: this.getCRUDRoutineName(entity, CRUDType.Update),
                });
            }
            if (entity.AllowDeleteAPI) {
                expected.push({
                    entity: entity.Name,
                    schema: entity.SchemaName,
                    type: 'delete',
                    expectedRoutine: this.getCRUDRoutineName(entity, CRUDType.Delete),
                });
            }
        }

        if (expected.length === 0) return [];

        // One round-trip to fetch every routine in the relevant schemas.
        const sql = this.getRoutineNamesBySchemaSQL(Array.from(schemas));
        if (!sql || !sql.trim()) return [];
        const result = await pool.query(sql);
        const existing = new Set<string>();
        for (const row of result.recordset) {
            const schemaName = String(row.schema_name ?? '').toLowerCase();
            const routineName = String(row.routine_name ?? '').toLowerCase();
            if (schemaName && routineName) {
                existing.add(`${schemaName}.${routineName}`);
            }
        }

        return expected.filter(e =>
            !existing.has(`${e.schema.toLowerCase()}.${e.expectedRoutine.toLowerCase()}`)
        );
    }

    /** @deprecated Use {@link ValidateExpectedCRUDFunctions}. */
    async validateExpectedCRUDFunctions(
        pool: CodeGenConnection,
        entities: EntityInfo[],
    ): Promise<CRUDValidationMissing[]> {
        return this.ValidateExpectedCRUDFunctions(pool, entities);
    }

    /**
     * Cross-check every entity's declared fields against the columns its base view
     * actually produces.
     *
     * A field the metadata promises but the view cannot emit is not a cosmetic
     * inconsistency: the runtime selects fields by name, so the first read of that
     * entity fails with `column "X" does not exist`. Grids surface that as an empty
     * result rather than an error, so the entity simply appears to hold no data — a
     * failure mode that can persist for months without anyone seeing a stack trace.
     *
     * This drift is created whenever a migration adds a column to a base TABLE and
     * registers an EntityField for it without also rebuilding the base VIEW. CodeGen
     * would normally repair that on its next run, but `excludeSchemas` skips SQL
     * generation entirely for excluded schemas (permissions only) — and `__mj` is in
     * that list by convention on essentially every install. So for the core schema
     * there is no regeneration pass to lean on, and the drift is permanent.
     *
     * Deliberately NOT filtered by `excludeSchemas`: excluded schemas are precisely
     * where nothing else is watching.
     *
     * Read-only — this reports, it does not repair.
     */
    async ValidateEntityFieldsResolve(
        pool: CodeGenConnection,
        entities: EntityInfo[],
    ): Promise<FieldResolutionGap[]> {
        const relevant = entities.filter(e => !e.VirtualEntity && e.BaseView && e.SchemaName);
        if (relevant.length === 0) return [];

        const schemas = Array.from(new Set(relevant.map(e => e.SchemaName)));
        const sql = this.getViewColumnsBySchemaSQL(schemas);
        if (!sql || !sql.trim()) return [];

        const result = await pool.query(sql);
        // schema.view -> set of column names, all lower-cased so the comparison is
        // dialect-neutral (PG stores as-written, SQL Server folds by collation).
        const actual = new Map<string, Set<string>>();
        for (const row of result.recordset) {
            const schemaName = String(row.schema_name ?? '').toLowerCase();
            const viewName = String(row.view_name ?? '').toLowerCase();
            const columnName = String(row.column_name ?? '').toLowerCase();
            if (!schemaName || !viewName || !columnName) continue;
            const key = `${schemaName}.${viewName}`;
            let set = actual.get(key);
            if (!set) { set = new Set<string>(); actual.set(key, set); }
            set.add(columnName);
        }

        const gaps: FieldResolutionGap[] = [];
        for (const entity of relevant) {
            const key = `${entity.SchemaName.toLowerCase()}.${entity.BaseView.toLowerCase()}`;
            const columns = actual.get(key);
            // No entry at all means the view does not exist. That is a different fault
            // with its own diagnostics; reporting every field of a missing view as a gap
            // would bury the real signal.
            if (!columns) continue;
            for (const field of entity.Fields) {
                if (!columns.has(field.Name.toLowerCase())) {
                    gaps.push({
                        entity: entity.Name,
                        schema: entity.SchemaName,
                        baseView: entity.BaseView,
                        field: field.Name,
                        isVirtual: !!field.IsVirtual,
                    });
                }
            }
        }
        return gaps;
    }

    /** @deprecated Use {@link ValidateEntityFieldsResolve}. */
    async validateEntityFieldsResolve(
        pool: CodeGenConnection,
        entities: EntityInfo[],
    ): Promise<FieldResolutionGap[]> {
        return this.ValidateEntityFieldsResolve(pool, entities);
    }

    /**
     * Dialect SQL returning every view column in the given schemas as
     * `{ schema_name, view_name, column_name }`.
     *
     * `information_schema.columns` restricted to views is standard in both dialects,
     * so the base implementation serves both; override only if a dialect needs a
     * catalog-specific path.
     */
    protected getViewColumnsBySchemaSQL(schemas: string[]): string {
        if (!schemas || schemas.length === 0) return '';
        // Case-INSENSITIVE on both sides, deliberately.
        //
        // The caller keys and looks up its map with `.toLowerCase()`, so matching the
        // catalog verbatim here left the two halves disagreeing about case. On
        // PostgreSQL an unquoted schema is folded to lowercase in the catalog, so an
        // entity whose SchemaName is stored with any other casing matched no rows,
        // fell into the "view does not exist" skip, and was silently dropped from
        // validation — a validator reporting nothing, which is the exact failure this
        // check exists to end.
        //
        // LOWER() on both sides rather than lowercasing only the list: that is correct
        // whichever way the schema was actually created (PG folds unquoted, keeps
        // quoted; SQL Server stores as-written and usually compares case-insensitively
        // by collation), and it makes the SQL agree with the JS by construction rather
        // than by coincidence. The cost is a scan of information_schema over a handful
        // of schemas, which is nothing.
        const list = schemas.map(s => `'${s.toLowerCase().replace(/'/g, "''")}'`).join(', ');
        return `SELECT c.table_schema AS schema_name, c.table_name AS view_name, c.column_name AS column_name
                  FROM information_schema.columns c
                  JOIN information_schema.views v
                    ON v.table_schema = c.table_schema AND v.table_name = c.table_name
                 WHERE LOWER(c.table_schema) IN (${list})`;
    }
}

/**
 * One entity field that the metadata promises but the entity's base view does not
 * produce. The runtime selects fields by name, so each of these makes the entity
 * unreadable — and a grid renders that as "no data" rather than an error.
 */
export interface FieldResolutionGap {
    /** Entity.Name (e.g. "MJ: Entities") */
    entity: string;
    /** Entity.SchemaName (e.g. "__mj") */
    schema: string;
    /** Entity.BaseView (e.g. "vwEntities") */
    baseView: string;
    /** EntityField.Name that the view does not expose. */
    field: string;
    /** True for join-sourced/computed fields, false for plain base-table columns. */
    isVirtual: boolean;
}

/**
 * Result of a phased per-entity SQL execution. Reports which phase (if any)
 * failed so the caller can aggregate a per-entity diagnostic without bisecting.
 */
export interface PhasedExecutionResult {
    /** True only when every requested phase succeeded. */
    success: boolean;
    /** Which phase failed. Null when `success` is true. `fulltext-generate`
     *  is the caller-side failure to GENERATE the full-text DDL, as distinct
     *  from `fulltext`, the provider's failure to EXECUTE it. */
    phase: 'tvf' | 'view-probe' | 'view' | 'functions' | 'fulltext-generate' | 'fulltext' | 'indexes' | 'permissions' | null;
    /** Underlying error when `success` is false. */
    error?: Error;
}

/**
 * Resolve the concrete {@link CodeGenDatabaseProvider} registered for a given
 * platform via `MJGlobal.Instance.ClassFactory`. This is the single source of
 * truth for platform dispatch — the orchestrator (`RunCodeGenBase.setupDataSource()`)
 * delegates to this function rather than re-implementing the lookup. Tests
 * import this function directly so they exercise the real dispatch logic
 * instead of a transcribed copy.
 *
 * `ClassFactory.CreateInstance` returns the abstract base class itself on a
 * missed registration lookup (it does not throw). We disambiguate by checking
 * `constructor === CodeGenDatabaseProvider` and throw a descriptive error so
 * the failure mode reads as "no provider registered" instead of a cryptic
 * "is not a constructor" / "is not a function" downstream.
 *
 * @param platform The `dbPlatform` key — typically `'sqlserver'` or `'postgresql'`.
 * @returns The resolved provider subclass instance.
 * @throws Error if no provider is registered for the given platform.
 */
export function ResolveCodeGenDatabaseProvider(platform: DatabasePlatform): CodeGenDatabaseProvider {
    const provider = MJGlobal.Instance.ClassFactory.CreateInstance<CodeGenDatabaseProvider>(
        CodeGenDatabaseProvider,
        platform,
    );
    if (!provider || provider.constructor === CodeGenDatabaseProvider) {
        throw new Error(
            `CodeGen database provider for dbPlatform='${platform}' not found. Ensure the corresponding ` +
            `provider class is registered via @RegisterClass(CodeGenDatabaseProvider, '${platform}').`,
        );
    }
    return provider;
}

/** @deprecated Use {@link ResolveCodeGenDatabaseProvider}. */
export function resolveCodeGenDatabaseProvider(platform: DatabasePlatform): CodeGenDatabaseProvider {
    return ResolveCodeGenDatabaseProvider(platform);
}
