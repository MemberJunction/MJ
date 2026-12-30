import type { ColumnChange, ColumnTarget, ExpressionToStore, ViewName } from '../../declared-columns/computed-columns';
import { EntityInfo, EntityFieldInfo, EntityPermissionInfo, IsDatestampsOnlyReturnMode, IsValidSQLIdentifier, ResolveStartupMode, SetProvider, StartupManager } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    BuildBoundedConstraintName,
    CodeGenDatabaseProvider,
    CRUDType,
    BaseViewGenerationContext,
    CascadeDeleteContext,
    FullTextSearchResult,
    MaterializedColumnSpec,
    PhasedExecutionResult,
    DataSourceResult,
    OmittedTableColumns,
    OrderAlternateBaseViewsTopologically,
} from '../../codeGenDatabaseProvider';
import { BuildExcludeSchemasSQLPredicate } from '../../schema-filters';
import { configInfo, MjCoreSchema } from '../../../Config/config';
import { logError, logStatus, LogWarning, StartSpinner, SucceedSpinner } from '../../../Misc/status_logging';
import { BuildMetadataSupportObjectsSQL } from './metadataSupportObjects';
import { SQLLogging } from '../../../Misc/sql_logging';
import type { CodeGenConnection } from '../../codeGenDatabaseProvider';
import { PostgreSQLDialect, DatabasePlatform, SQLDialect, AutoQuotePostgreSQLIdentifiers, restarLayeredOuterView, buildCreateOrReplaceLayeredOuterViewSQL, LayeredOuterRestarError } from '@memberjunction/sql-dialect';
import {
    shouldIncludeFieldInParams,
    useJsonArgShape,
    UserCache,
    GetServerPrincipal,
} from '@memberjunction/generic-database-provider';
import {
    POSTGRESQL_PROCEDURE_PARAM_LIMIT,
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
} from '@memberjunction/postgresql-dataprovider';
import { PGConnection, GetPgConfig } from '../../../Config/pg-connection';
import { PostgreSQLCodeGenConnection } from './PostgreSQLCodeGenConnection';
import * as fs from 'fs';
import { createHash } from 'crypto';
import path from 'path';
import { PostgreSQLColumnBlockerSQL, PostgreSQLColumnChangeSQL, PostgreSQLStoredExpression } from './computedColumnChange';
import { ExecuteWithFallback } from './viewFallback';
import type { PGQueryable } from './viewDependencyCapture';

const pgDialect = new PostgreSQLDialect();

/**
 * Standard MemberJunction database roles granted schema-wide default privileges in
 * PostgreSQL (`ALTER DEFAULT PRIVILEGES IN SCHEMA __mj`, migration `V202605040300`).
 * Every generated view and CRUD routine on PostgreSQL must explicitly revoke ungranted
 * default privileges from `PUBLIC` and from any of these roles lacking the corresponding
 * `EntityPermission`.
 */
const DEFAULT_PRIVILEGED_PG_ROLES: readonly string[] = ['cdp_UI', 'cdp_Developer', 'cdp_Integration'];

/**
 * PostgreSQL implementation of the CodeGen database provider.
 * Generates PostgreSQL-native DDL for views, CRUD functions, triggers, indexes,
 * full-text search, permissions, and other database objects.
 *
 * Registered with `MJGlobal.ClassFactory` against the canonical `'postgresql'`
 * platform key — `SQLCodeGenBase` resolves this provider via
 * `ClassFactory.CreateInstance(CodeGenDatabaseProvider, configInfo.dbPlatform)`.
 */
@RegisterClass(CodeGenDatabaseProvider, 'postgresql')
export class PostgreSQLCodeGenProvider extends CodeGenDatabaseProvider {
    /** PostgreSQL identifier ceiling (63 bytes in stock PostgreSQL builds). */
    private static readonly MAX_PG_IDENTIFIER_LENGTH = 63; // PostgreSQL NAMEDATALEN - 1 identifier limit
    /** Safe PostgreSQL expression extracting `mj.user_id` as UUID (NULL when unset, empty string, or non-UUID). */
    private static readonly SESSION_USER_EXPRESSION =
        `(CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN current_setting('mj.user_id', true)::UUID ELSE NULL END)`;

    /**
     * PostgreSQL `__mj_CreatedAt` and `__mj_UpdatedAt` columns are `TIMESTAMPTZ`.
     * Emit bare `NOW()` rather than `(NOW() AT TIME ZONE 'UTC')` because `AT TIME ZONE 'UTC'`
     * strips the offset into `TIMESTAMP WITHOUT TIME ZONE`, causing non-UTC session timezones
     * to shift stored instants upon implicit coercion back to `TIMESTAMPTZ`.
     */
    public override get SpecialDateTimestampUTC(): string {
        return 'NOW()';
    }

    /** @inheritdoc */
    public override get SessionUserExpression(): string {
        return PostgreSQLCodeGenProvider.SESSION_USER_EXPRESSION;
    }

    /** @inheritdoc */
    public override get UserAuditColumnType(): string {
        return 'UUID';
    }

    /** @inheritdoc */
    public override IsSessionUserDefaultEquivalent(actualDefault: string | null | undefined): boolean {
        if (!actualDefault) return false;
        const normalized = actualDefault.toLowerCase().replace(/\s+/g, '');
        return (
            normalized.includes("current_setting('mj.user_id'") &&
            normalized.includes('nullif') &&
            normalized.includes('::uuid') &&
            normalized.includes('case')
        );
    }

    /** @inheritdoc */
    public override AddUserAuditColumnSQL(schema: string, tableName: string, columnName: string, nullable: boolean): string {
        const table = pgDialect.QuoteSchema(schema, tableName);
        const col = pgDialect.QuoteIdentifier(columnName);
        const nullClause = nullable ? 'NULL' : 'NOT NULL';
        return `ALTER TABLE ${table} ADD COLUMN ${col} UUID ${nullClause} DEFAULT ${this.SessionUserExpression}`;
    }

    /** @inheritdoc */
    public override AddUserAuditForeignKeySQL(schema: string, tableName: string, columnName: string, mjCoreSchema: string): string {
        const table = pgDialect.QuoteSchema(schema, tableName);
        const col = pgDialect.QuoteIdentifier(columnName);
        const fkName = BuildBoundedConstraintName(
            'FK',
            tableName,
            columnName,
            PostgreSQLCodeGenProvider.MAX_PG_IDENTIFIER_LENGTH
        );
        return `ALTER TABLE ${table} ADD CONSTRAINT ${pgDialect.QuoteIdentifier(fkName)} FOREIGN KEY (${col}) REFERENCES ${pgDialect.QuoteSchema(mjCoreSchema, 'User')}("ID") ON DELETE NO ACTION`;
    }

    /** @inheritdoc */
    public override TableHasRowsSQL(schema: string, tableName: string): string {
        return `SELECT 1 AS "HasRow" FROM ${pgDialect.QuoteSchema(schema, tableName)} LIMIT 1`;
    }

    /** @inheritdoc */
    public override ColumnHasNullValuesSQL(schema: string, tableName: string, columnName: string): string {
        return `SELECT 1 AS "HasNull" FROM ${pgDialect.QuoteSchema(schema, tableName)} WHERE ${pgDialect.QuoteIdentifier(columnName)} IS NULL LIMIT 1`;
    }

    /** @inheritdoc */
    public override AlterColumnNullabilitySQL(schema: string, tableName: string, columnName: string, _dataType: string, nullable: boolean): string {
        const table = pgDialect.QuoteSchema(schema, tableName);
        const col = pgDialect.QuoteIdentifier(columnName);
        const nullAction = nullable ? 'DROP NOT NULL' : 'SET NOT NULL';
        return `ALTER TABLE ${table} ALTER COLUMN ${col} ${nullAction}`;
    }

    /** @inheritdoc */
    public override GetUserAuditForeignKeysSQL(
        entities: ReadonlyArray<{ SchemaName: string; BaseTable: string }>,
        mjCoreSchema: string
    ): string {
        const tableFilter = entities
            .map(e => `(ns.nspname = '${EscapeSQLString(e.SchemaName)}' AND rel.relname = '${EscapeSQLString(e.BaseTable)}')`)
            .join(' OR ');
        const escapedCore = EscapeSQLString(mjCoreSchema);
        return `SELECT ns.nspname AS "TABLE_SCHEMA", rel.relname AS "TABLE_NAME", att.attname AS "COLUMN_NAME"
FROM pg_catalog.pg_constraint con
INNER JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
INNER JOIN pg_catalog.pg_namespace ns ON ns.oid = rel.relnamespace
INNER JOIN pg_catalog.pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
INNER JOIN pg_catalog.pg_class rrel ON rrel.oid = con.confrelid
INNER JOIN pg_catalog.pg_namespace rns ON rns.oid = rrel.relnamespace
INNER JOIN pg_catalog.pg_attribute ratt ON ratt.attrelid = con.confrelid AND ratt.attnum = con.confkey[1]
WHERE con.contype = 'f'
  AND array_length(con.conkey, 1) = 1
  AND (${tableFilter})
  AND att.attname IN ('${EntityInfo.CreatedByUserIDFieldName}', '${EntityInfo.UpdatedByUserIDFieldName}')
  AND rns.nspname = '${escapedCore}'
  AND rrel.relname = 'User'
  AND ratt.attname = 'ID'`;
    }
    /** @inheritdoc */
    get Dialect(): SQLDialect {
        return pgDialect;
    }

    /** @inheritdoc */
    get PlatformKey(): DatabasePlatform {
        return 'postgresql';
    }

    /**
     * PostgreSQL implementation of {@link CodeGenDatabaseProvider.SetupDataSource}.
     *
     * Acquires the module-cached `pg.Pool` via {@link PGConnection} (so repeated
     * CodeGen operations reuse the same pool — matching SQL Server's behavior),
     * wires up `PostgreSQLDataProvider`, registers it as the active provider,
     * and loads the audit user.
     *
     * **Env var resolution** — PG_HOST / PG_PORT / PG_DATABASE / PG_USERNAME /
     * PG_PASSWORD now flow through `configInfo.{dbHost,dbPort,dbDatabase,codeGenLogin,codeGenPassword}`
     * via `DEFAULT_CODEGEN_CONFIG` (see `Config/config.ts`). The provider just
     * reads `configInfo`.
     */
    async SetupDataSource(): Promise<DataSourceResult> {
        StartSpinner('Initializing database connection...');
        const pool = await PGConnection();
        const pgConfig = GetPgConfig()!;
        const coreSchema = MjCoreSchema();

        const dpConfig = new PostgreSQLProviderConfigData(
            {
                ...pgConfig,
                Port: pgConfig.Port ?? 5432,
            },
            coreSchema,
            1, // checkRefreshIntervalSeconds: must be > 0 to trigger initial metadata load
        );
        const provider = new PostgreSQLDataProvider();
        await provider.Config(dpConfig);
        SetProvider(provider);

        const conn = new PostgreSQLCodeGenConnection(pool);

        await UserCache.Instance.Refresh(provider);
        const currentUser = GetServerPrincipal();
        if (!currentUser) {
            throw new Error('No active system user or Owner found in PostgreSQL; CodeGen needs one to run as.');
        }

        // Run MJ startup with the same 'task' entry-point default as the SQL Server path
        // (where setupSQLServerClient runs this internally). Previously the PG path skipped
        // Startup() entirely — adding it initializes LocalCacheManager and makes an
        // MJ_STARTUP_MODE=full opt-up actually pre-warm engines on PG too.
        const startupMode = ResolveStartupMode({ configValue: configInfo.startup?.mode, defaultMode: 'task' });
        await StartupManager.Instance.Startup(false, currentUser, provider, { mode: startupMode.mode });

        const connectionInfo = `${pgConfig.Host}:${pgConfig.Port ?? 5432}/${pgConfig.Database}`;
        SucceedSpinner('PostgreSQL connection initialized: ' + connectionInfo);
        return { provider, connection: conn, currentUser, connectionInfo };
    }

    /**
     * @inheritdoc
     *
     * PostgreSQL: NOT supported. PG's strict `CREATE OR REPLACE VIEW` parser
     * resolves view names against the existing catalog state at parse time, so
     * a body that LEFT-JOINs the view-being-created to itself (e.g. for a
     * self-FK's virtual NameField) raises `42P01 undefined_table` on first
     * creation. A `CREATE OR REPLACE` retry against a NULL-typed stub then
     * fails with `cannot change data type of view column ... from text to
     * character varying(N)` because PG enforces strict column-type compat in
     * `CREATE OR REPLACE`.
     *
     * Returning `false` tells `sql_codegen.ts` to skip the self-join entirely
     * for self-FK + virtual-NameField cases. The trade-off: the corresponding
     * virtual column (e.g. `RestoredFrom` on `vwRecordChanges`) is not emitted.
     * Matches the baseline-shipped vwRecordChanges shape, which never had this
     * column either.
     */
    override canSelfJoinViewForVirtualNameField(): boolean {
        return false;
    }

    // ─── DROP GUARDS ─────────────────────────────────────────────────────

    /**
     * Generates a PostgreSQL `DROP ... IF EXISTS ... CASCADE` statement as a guard before
     * creating or replacing a database object. For triggers, PostgreSQL relies on
     * `CREATE OR REPLACE` on the trigger function, so a comment is emitted instead.
     */
    generateDropGuard(objectType: 'VIEW' | 'PROCEDURE' | 'FUNCTION' | 'TRIGGER', schema: string, name: string): string {
        // PostgreSQL uses CREATE OR REPLACE for views and functions, so we mostly
        // just need DROP IF EXISTS for procedures and triggers
        switch (objectType) {
            case 'VIEW':
                return `DROP VIEW IF EXISTS ${pgDialect.QuoteSchema(schema, name)} CASCADE;`;
            case 'FUNCTION':
                return `DROP FUNCTION IF EXISTS ${pgDialect.QuoteSchema(schema, name)} CASCADE;`;
            case 'PROCEDURE':
                return `DROP PROCEDURE IF EXISTS ${pgDialect.QuoteSchema(schema, name)} CASCADE;`;
            case 'TRIGGER':
                // Triggers need table context, but for the guard alone we use the name
                return `-- Trigger ${name} will be dropped via CREATE OR REPLACE on the function`;
            default:
                return `-- Unknown object type: ${objectType}`;
        }
    }

    // ─── BASE VIEWS ──────────────────────────────────────────────────────

    override ComputedColumnChangeSQL(change: ColumnChange): string {
        return PostgreSQLColumnChangeSQL(change);
    }

    override ComputedColumnBlockerSQL(target: ColumnTarget, writtenViews: readonly ViewName[]): string {
        return PostgreSQLColumnBlockerSQL(target, writtenViews);
    }

    override async StoredExpression(pool: CodeGenConnection, expression: ExpressionToStore): Promise<string | null> {
        const transaction = await pool.beginTransaction();
        try {
            return await PostgreSQLStoredExpression(transaction, expression);
        }
        finally {
            await transaction.rollback();
        }
    }

    override GenerateDeclaredViewProbeSQL(context: BaseViewGenerationContext): string | null {
        const alias = context.entity.BaseTableCodeName.charAt(0).toLowerCase();
        const limit = pgDialect.LimitClause(0);
        return `SELECT ${limit.prefix}* FROM (${this.buildBaseViewSelectSQL(context, alias)}) AS probe ${limit.suffix}`;
    }

    /** The SELECT body of the base view: select list, FROM with joins, and the soft-delete filter. */
    private buildBaseViewSelectSQL(context: BaseViewGenerationContext, alias: string): string {
        const { entity } = context;
        return `SELECT
    ${this.buildBaseViewSelectParts(context, alias)}
FROM
    ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} AS ${alias}${this.buildBaseViewFromParts(context, entity, alias)}
${this.buildSoftDeleteWhereClause(entity, alias, Boolean(context.parentJoins))}`;
    }

    /**
     * Generates a PostgreSQL view-regeneration block for an entity's base view.
     *
     * Includes all base table columns, parent/related field joins, and root field lateral
     * joins. Applies a soft-delete `WHERE` filter when the entity uses soft deletes.
     *
     * **Two-path emission (try-then-fallback).** The output wraps `CREATE OR REPLACE VIEW`
     * in a `DO $$ ... EXCEPTION WHEN invalid_table_definition THEN DROP VIEW ... CASCADE;
     * EXECUTE vsql; END $$` block. Why:
     *
     *   - Happy path: `CREATE OR REPLACE VIEW` succeeds (new column list is a prefix of
     *     the existing one plus optional trailing additions). Zero destruction. No
     *     dependent views, functions, triggers, or grants are touched.
     *
     *   - Sad path: PG raises SQLSTATE `42P16 invalid_table_definition` for any column
     *     rename / reorder / type change / removal. The exception handler runs
     *     `DROP VIEW ... CASCADE` and re-executes the CREATE. Dependent codegen-managed
     *     functions (spCreate/spUpdate/spDelete returning `SETOF vwFoo`) and dependent
     *     views are CASCADE-dropped — they are regenerated later in the same codegen
     *     output stream, so by the end of the run all dependents are restored to the new
     *     shape. The GRANTs and comment of the view itself are captured first and put back,
     *     because codegen re-emits only the permissions of the roles it knows.
     *
     * The runtime-apply path also calls this, so the live DB applies the same DO block.
     * `executeWithFallback` (the runtime helper) becomes a no-op for these statements
     * because the DO block handles 42P16 internally — but it still runs as a safety net
     * for any other failure modes.
     *
     * **What this DOES NOT preserve on the sad path:** non-codegen-managed dependent
     * objects (e.g. a hand-written sproc against this view that codegen doesn't know
     * about). Those would be CASCADE-dropped and not restored. MJ codegen-generated
     * sprocs cover all standard CRUD pathways; bespoke sprocs against base views are
     * extremely rare in practice. If a project does have them, they need to be re-applied
     * after a 42P16 fallback fires.
     *
     * This pattern matches the v5.30.x fix migration `V202604282300` — which used the
     * same DO/EXCEPTION construct to recreate `vwEntityPermissions` after the unquoted
     * RoleName alias bug — proving the pattern is production-tested.
     *
     * Permissions are handled separately by sql_codegen.ts via generateViewPermissions().
     */
    generateBaseView(context: BaseViewGenerationContext): string {
        const { entity } = context;
        // The GENERATED view — `GeneratedViewName` is BaseView unless the entity layers a custom view
        // over an inner generated one, in which case CodeGen writes the inner name. The CRUD
        // routines keep using getBaseViewName(): they return rows from the PUBLIC view, so a
        // column added by a custom layer comes back on create/update like any other.
        const viewName = entity.GeneratedViewName;
        const alias = entity.BaseTableCodeName.charAt(0).toLowerCase();
        const quotedView = pgDialect.QuoteSchema(entity.SchemaName, viewName);
        const schemaLit = entity.SchemaName.replace(/'/g, "''");
        const viewNameLit = viewName.replace(/'/g, "''");
        const isUnfilteredWrapper = viewName.toLowerCase().endsWith('_unfiltered');

        // Inner CREATE OR REPLACE statement (no trailing semicolon — embedded inside
        // the DO block via dollar-quoted literal).
        const createOrReplaceSQL = `CREATE OR REPLACE VIEW ${quotedView}
AS
${this.buildBaseViewSelectSQL(context, alias)}`;

        // Helper SQL fragment to restore captured reloptions and enforce
        // (security_invoker = true, security_barrier = true) whenever the view
        // transitively reads any table with ROW LEVEL SECURITY enabled (or
        // previously carried security_invoker/security_barrier options).
        const reassertTargetOptionsSQL = isUnfilteredWrapper
            ? ''
            : `
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '${schemaLit}', '${viewNameLit}', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '${schemaLit}'
        AND vc.relname = '${viewNameLit}'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '${schemaLit}', '${viewNameLit}');
  END IF;`;

        return `
------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      ${entity.Name}
-----               SCHEMA:      ${entity.SchemaName}
-----               BASE TABLE:  ${entity.BaseTable}
-----               PRIMARY KEY: ${entity.PrimaryKeys.map((pk: EntityFieldInfo) => pk.Name).join(', ')}
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$${createOrReplaceSQL}$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '${schemaLit}'
    AND c.relname = '${viewNameLit}'
    AND c.relkind = 'v';

  EXECUTE vsql;${reassertTargetOptionsSQL}
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  CREATE TEMP TABLE _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    relispop    BOOLEAN,
    owner_oid   OID,
    owner_name  TEXT,
    definition  TEXT,
    grants_sql  TEXT[],
    reloptions  TEXT[],
    comment     TEXT,
    depth       INT
  ) ON COMMIT DROP;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '${schemaLit}'
        AND tc.relname = '${viewNameLit}'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
  CREATE TEMP TABLE _vw_regen_fn_deps (
    schema_name   TEXT,
    fn_name       TEXT,
    fn_oid        OID,
    identity_args TEXT,
    prokind       CHAR(1),
    owner_oid     OID,
    owner_name    TEXT,
    definition    TEXT,
    grants_sql    TEXT[]
  ) ON COMMIT DROP;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      dc.relispopulated,
      dc.relowner,
      pg_catalog.pg_get_userbyid(dc.relowner),
      rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \\t\\r\\n'), ';'),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner))) g
        WHERE g.grantee <> dc.relowner
      ), ARRAY[]::TEXT[]),
      dc.reloptions,
      pg_catalog.obj_description(dc.oid, 'pg_class'),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  -- Capture effective target ACL via coalesce(pp.proacl, acldefault('f', pp.proowner))
  -- so both explicit ACLs and proacl IS NULL get an exact target, and after recreate we
  -- revoke all non-owner grantees added by ALTER DEFAULT PRIVILEGES before replaying.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, identity_args, prokind, owner_oid, owner_name, definition, grants_sql)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_catalog.pg_get_function_identity_arguments(pp.oid),
      pp.prokind,
      pp.proowner,
      pg_catalog.pg_get_userbyid(pp.proowner),
      pg_catalog.pg_get_functiondef(pp.oid),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' ||
          (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
          quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
          '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
        WHERE g.grantee <> pp.proowner
          AND g.privilege_type IN ('EXECUTE')
      ), ARRAY[]::TEXT[])
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '${schemaLit}'
                           AND tc.relname = '${viewNameLit}'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  -- Pre-flight ownership check: refuse 42P16 CASCADE before dropping anything if the
  -- target view or any captured dependent view or routine is owned by a role whose
  -- privileges current_user does not inherit (USAGE), so OWNER TO and subsequent
  -- reloptions/REVOKE/GRANT statements succeed cleanly.
  SELECT r.oid INTO v_current_user_oid
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = current_user;

  SELECT string_agg(label, ', ' ORDER BY label)
    INTO v_unrestorable_owners
  FROM (
    SELECT format('view %I.%I (owner %I)', '${schemaLit}', '${viewNameLit}', v_target_owner_name) AS label
    WHERE v_target_owner_oid IS NOT NULL
      AND v_target_owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'USAGE')
    UNION ALL
    SELECT format('view %I.%I (owner %I)', v.schema_name, v.view_name, v.owner_name) AS label
    FROM _vw_regen_deps v
    WHERE v.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')
    UNION ALL
    SELECT format('%s %I.%I(%s) (owner %I)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args, f.owner_name) AS label
    FROM _vw_regen_fn_deps f
    WHERE f.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')
  ) u;

  IF v_unrestorable_owners IS NOT NULL THEN
    DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
    DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
    DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
    RAISE EXCEPTION 'vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %',
      '${schemaLit}', '${viewNameLit}', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS ${quotedView} CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '${schemaLit}', '${viewNameLit}', v_target_owner_name);
  END IF;${reassertTargetOptionsSQL}

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '${schemaLit}'
      AND c.relname = '${viewNameLit}'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '${schemaLit}', '${viewNameLit}');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '${schemaLit}', '${viewNameLit}', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '${schemaLit}', '${viewNameLit}', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        -- When the matview belongs to another role, create it WITH NO DATA first,
        -- restore ownership, then REFRESH MATERIALIZED VIEW so PostgreSQL executes
        -- the matview query under the restored owner rather than current_user.
        EXECUTE format(
          'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
          rec.schema_name,
          rec.view_name,
          rec.definition,
          CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END
        );
      ELSE
        EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER %s %I.%I OWNER TO %I',
        CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
        rec.schema_name,
        rec.view_name,
        rec.owner_name
      );
      IF rec.relkind = 'm' AND rec.relispop THEN
        BEGIN
          EXECUTE format('REFRESH MATERIALIZED VIEW %I.%I', rec.schema_name, rec.view_name);
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort refresh skipped dependent matview %.%: %', rec.schema_name, rec.view_name, SQLERRM;
        END;
      END IF;
    END IF;

    IF rec.relkind = 'v' AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      BEGIN
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%!_Unfiltered' ESCAPE '!' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort reloptions restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
      WHERE n.nspname = rec.schema_name
        AND c.relname = rec.view_name
        AND g.grantee <> c.relowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.view_name);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.view_name, pg_catalog.pg_get_userbyid(v_revoke_grantee));
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent %.% (%): %', rec.schema_name, rec.view_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  -- Ownership restoration runs without swallowing errors; exact ACL replay
  -- revokes all non-owner grantees added by default privileges (including PUBLIC)
  -- before replaying the captured target grants.
  FOR rec IN SELECT schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
    ) THEN
      EXECUTE format(
        'ALTER %s %I.%I(%s) OWNER TO %I',
        CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
        rec.schema_name,
        rec.fn_name,
        rec.identity_args,
        rec.owner_name
      );
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
        AND g.grantee <> pp.proowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args
          );
        ELSE
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM %I',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args,
            pg_catalog.pg_get_userbyid(v_revoke_grantee)
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent function %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent function %.% (%): %', rec.schema_name, rec.fn_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
END $vw_regen$;
`;
    }

    // ─── MATERIALIZATION ─────────────────────────────────────────────────

    /**
     * PostgreSQL materialized-table DDL. The create is **conditional** (`CREATE TABLE IF NOT
     * EXISTS`) so a migration-provided `materialized_<name>` table with bespoke indexing is
     * detected and reused rather than clobbered (plan §12). Emits the single-column surrogate
     * PRIMARY KEY, which is itself the required unique index.
     *
     * PG dialect vs. SQL Server: double-quoted identifiers, `CREATE TABLE IF NOT EXISTS` in
     * place of the `IF OBJECT_ID(...) IS NULL` guard, and the surrogate column carries PG's
     * `GENERATED ALWAYS AS IDENTITY` clause (see {@link getMaterializedSurrogateColumnType}).
     */
    override generateMaterializedTableSQL(schema: string, tableName: string, columns: MaterializedColumnSpec[]): string {
        // MJ entity-field metadata stores CANONICAL (SQL Server-flavored) type names — e.g. 'uniqueidentifier',
        // 'nvarchar(50)' — regardless of the physical DB dialect. Every other PG DDL path maps these via
        // mapSQLType (see spCreate/spUpdate generation); the materialized-table DDL must do the same, or a
        // base-view/query materialization emits `... uniqueidentifier ...` and PG fails the CREATE TABLE with
        // `type "uniqueidentifier" does not exist`, aborting the whole codegen run.
        const colLines = columns.map(
            (c) => `    ${pgDialect.QuoteIdentifier(c.Name)} ${this.mapSQLType(c.SQLType)} ${c.Nullable ? 'NULL' : 'NOT NULL'}`,
        );
        const pkCols = columns.filter((c) => c.IsPrimaryKey).map((c) => c.Name);
        const pkClause = pkCols.length
            ? `,\n    CONSTRAINT ${pgDialect.QuoteIdentifier(`PK_${tableName}`)} PRIMARY KEY (${pkCols
                  .map((n) => pgDialect.QuoteIdentifier(n))
                  .join(', ')})`
            : '';
        return `CREATE TABLE IF NOT EXISTS ${pgDialect.QuoteSchema(schema, tableName)} (
${colLines.join(',\n')}${pkClause}
);`;
    }

    /**
     * PostgreSQL wrapper-view DDL — the stable read contract over the materialized table.
     * Uses `CREATE OR REPLACE VIEW` so the same statement both creates the view and atomically
     * repoints it at a freshly-built table during refresh (plan §11.2). The body is always
     * `SELECT * FROM <table>` and the shadow table shares the column shape, so PG's
     * `CREATE OR REPLACE` column-compatibility rule is satisfied on the swap.
     */
    override generateMaterializedWrapperViewSQL(schema: string, viewName: string, tableName: string): string {
        return `CREATE OR REPLACE VIEW ${pgDialect.QuoteSchema(schema, viewName)}
AS
SELECT * FROM ${pgDialect.QuoteSchema(schema, tableName)};`;
    }

    /**
     * PostgreSQL create-or-replace for a config-declared view.
     *
     * `CREATE OR REPLACE VIEW` alone is not a full equivalent of SQL Server's
     * `CREATE OR ALTER VIEW`: PG raises SQLSTATE `42P16 invalid_table_definition` when the new
     * body renames, reorders, retypes or drops an existing column. So the statement runs inside
     * a `DO` block that, on 42P16 only, drops the view and re-runs the create.
     *
     * The drop is deliberately **not** `CASCADE`. Unlike a base view, nothing CodeGen generates
     * depends on a config-declared view, so any dependent is user-owned and CodeGen could not
     * restore it — PG refuses the drop (`2BP01`) and the run fails loudly rather than silently
     * destroying it. Grants on the view are lost on that path (a NOTICE names the view so an
     * operator can re-apply them); the happy path keeps them.
     *
     * The body travels inside dollar quotes, which `quoteSQLForExecution` skips — it must be
     * valid PostgreSQL as written, with mixed-case identifiers already double-quoted.
     */
    override generateCreateOrReplaceViewSQL(schema: string, viewName: string, selectSQL: string): string {
        // The body sits inside BOTH dollar-quoted strings. PostgreSQL ends a dollar-quoted string at
        // the first reoccurrence of its own tag (no nesting depth), so either tag inside the body
        // would cut the statement short and run the rest as top-level SQL.
        const outerTag = '$mj_create_view$';
        const bodyTag = '$mj_view_sql$';
        for (const tag of [outerTag, bodyTag]) {
            if (selectSQL.includes(tag)) {
                throw new Error(`View body for ${schema}.${viewName} contains the reserved dollar-quote tag ${tag}`);
            }
        }
        const quotedView = pgDialect.QuoteSchema(schema, viewName);
        const viewLiteral = `'${`${schema}.${viewName}`.replace(/'/g, "''")}'`;
        const createSQL = `CREATE OR REPLACE VIEW ${quotedView}
AS
${this.trimStatementTerminator(selectSQL)}`;

        return `DO ${outerTag}
DECLARE
  vsql CONSTANT TEXT := ${bodyTag}${createSQL}${bodyTag};
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: the body changed the column list in a way CREATE OR REPLACE cannot apply.
  -- No CASCADE: dependents are user-owned, so refuse rather than destroy them.
  DROP VIEW ${quotedView};
  EXECUTE vsql;
  RAISE NOTICE 'MJ CodeGen: recreated view % because its column list changed; grants on it were dropped and must be re-applied', ${viewLiteral};
END ${outerTag}`;
    }

    /**
     * PostgreSQL synthetic surrogate key: a SQL-standard auto-assigned identity column
     * (`GENERATED ALWAYS AS IDENTITY`), `bigint` for headroom on large materialized sets.
     * v1 full-rebuild only; the deterministic combined-key hashing in §5 replaces this in Phase 3.
     */
    override getMaterializedSurrogateColumnType(): string {
        return 'bigint GENERATED ALWAYS AS IDENTITY';
    }

    /**
     * PostgreSQL KEYED surrogate key type: the combined-key SHA-256 hash the refresh writes comes from
     * `encode(digest(…), 'hex')`, whose type is `text`, and the full rebuild's `CREATE TABLE AS` infers
     * exactly that. Typing the minted entity's PK column `text` MATCHES the post-refresh physical column,
     * avoiding the int-vs-hash divergence between CodeGen metadata and the rebuilt table.
     */
    override getMaterializedHashSurrogateColumnType(): string {
        return 'text';
    }

    // ─── CRUD CREATE ─────────────────────────────────────────────────────

    /**
     * Emits a `DO` block that drops every existing overload of `<schema>.<fnName>`.
     * Run before each `CREATE OR REPLACE FUNCTION` to prevent PG's "function name is
     * not unique" error when the parameter list grows (e.g. a new column adds a new
     * `DEFAULT NULL` parameter — old + new overloads become call-ambiguous and PG
     * refuses both `CREATE OR REPLACE` and any caller dispatch). Iterating overloads
     * via `pg_proc` is the only way to drop without knowing the exact prior signature.
     */
    private generateDropAllOverloadsBlock(schemaName: string, fnName: string): string {
        // Single quotes inside the DO block need to escape the surrounding quoting.
        // We use dollar-quoted strings to keep the body readable.
        return `DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = '${fnName}'
               AND pronamespace = '${schemaName}'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;
`;
    }

    /**
     * Returns true when this entity should emit JSON-arg sprocs (single `JSONB`
     * parameter, key-presence semantics) for the given CRUD verb instead of the
     * default typed-arg shape. Driven by PostgreSQL's hard 100-arg `FUNC_MAX_ARGS`
     * ceiling — once a typed-arg sproc would project past `POSTGRESQL_PROCEDURE_PARAM_LIMIT`,
     * we switch to JSON-arg.
     *
     * Calls the same `useJsonArgShape` predicate used by the runtime so codegen
     * emit and runtime invocation cannot disagree (see `crudSprocFieldRules`
     * in `@memberjunction/generic-database-provider`).
     */
    private shouldUseJsonArgShape(entity: EntityInfo, sprocType: 'create' | 'update' | 'delete'): boolean {
        return useJsonArgShape(entity, sprocType, POSTGRESQL_PROCEDURE_PARAM_LIMIT);
    }

    /**
     * Returns the per-column JSON cast expression for the JSON-arg sproc body,
     * e.g. `(p_data->>'PromptID')::UUID` or `(p_data->>'Status')` for plain text.
     * The mapping mirrors `mapSQLType` but as JSON-extraction casts; types that
     * don't need a cast (TEXT/VARCHAR) emit just the bare extraction. Binary
     * (BYTEA) decodes from base64 string. JSON-typed columns use `->` (not
     * `->>`) to keep the JSONB structure intact.
     */
    private renderJsonExtractAndCast(field: EntityFieldInfo): string {
        const pgType = this.mapSQLType(field.SQLFullType).toUpperCase();
        const fieldKey = `'${field.Name}'`;

        // JSON / JSONB columns: keep structure via `p_data->'Field'`, no text cast.
        if (pgType === 'JSONB' || pgType === 'JSON') {
            return `(p_data->${fieldKey})::${pgType}`;
        }
        // Binary: caller serializes as base64-encoded string; sproc decodes.
        if (pgType === 'BYTEA') {
            return `decode(p_data->>${fieldKey}, 'base64')`;
        }
        // Plain text — no cast needed; PG returns TEXT from `->>`.
        if (pgType === 'TEXT' || pgType.startsWith('VARCHAR') || pgType.startsWith('CHAR')) {
            return `(p_data->>${fieldKey})`;
        }
        // Everything else (UUID, INTEGER, BIGINT, NUMERIC, BOOLEAN, TIMESTAMP[TZ], DATE, etc.)
        // gets an explicit cast off the text extraction.
        return `(p_data->>${fieldKey})::${pgType}`;
    }

    /**
     * Generates the SET clause body for a JSON-arg UPDATE sproc — one `CASE WHEN
     * p_data ? 'Field' THEN <cast> ELSE "Field" END` per writable column, plus
     * the audit-timestamp assignment.
     */
    private renderJsonArgUpdateSetClause(entity: EntityInfo): string {
        const writableFields = entity.Fields.filter((f) => shouldIncludeFieldInParams(f, 'update') && !f.IsPrimaryKey);
        const setClauses = writableFields.map((field) => {
            const colName = pgDialect.QuoteIdentifier(field.Name);
            const fieldKey = `'${field.Name}'`;
            const cast = this.renderJsonExtractAndCast(field);
            return `${colName} = CASE WHEN p_data ? ${fieldKey} THEN ${cast} ELSE ${colName} END`;
        });
        // __mj_UpdatedAt is always touched on UPDATE, never driven by p_data.
        setClauses.push(`${pgDialect.QuoteIdentifier(EntityInfo.UpdatedAtFieldName)} = NOW()`);
        if (this.IsUserAuditTrackingEnabledForEntity(entity)) {
            const updatedByField = entity.Fields.find(
                (f: EntityFieldInfo) => !f.IsVirtual && f.Name.toLowerCase().trim() === EntityInfo.UpdatedByUserIDFieldName.toLowerCase().trim()
            );
            if (updatedByField) {
                setClauses.push(`${pgDialect.QuoteIdentifier(updatedByField.Name)} = ${this.SessionUserExpression}`);
            }
        }
        return setClauses.join(',\n        ');
    }

    /**
     * Generates the JSON-arg variant of `spUpdate*` for wide entities. Single
     * `p_data JSONB` parameter; per-column `CASE WHEN p_data ? 'Field' THEN
     * <cast> ELSE "Field" END` body. Key-absent leaves the column unchanged;
     * key=null clears it; key=value sets it. Identity column (`ID`) is required
     * in the payload; all other columns are optional.
     */
    private generateCRUDUpdateJsonArg(entity: EntityInfo): string {
        const fnName = this.getCRUDRoutineName(entity, CRUDType.Update);
        const viewName = this.getBaseViewName(entity);
        const permissions = this.generateCRUDPermissions(entity, fnName, CRUDType.Update);
        const setClause = this.renderJsonArgUpdateSetClause(entity);
        const trigger = this.generateTimestampTrigger(entity);

        // PK lookup. Composite-PK entities aren't expected to hit JSON-arg in
        // practice (no current wide entity has a composite PK), but the shape
        // still needs to handle them — extract each PK from p_data and AND the
        // WHERE clause.
        const pkExtractions = entity.PrimaryKeys.map(
            (pk) => `    v_${this.toSnakeCase(pk.CodeName)} ${this.mapSQLType(pk.SQLFullType)} := (p_data->>'${pk.Name}')::${this.mapSQLType(pk.SQLFullType)};`
        ).join('\n');
        const pkValidation = entity.PrimaryKeys.map((pk) => `p_data ? '${pk.Name}'`).join(' AND ');
        const whereClause = entity.PrimaryKeys.map(
            (pk) => `${pgDialect.QuoteIdentifier(pk.Name)} = v_${this.toSnakeCase(pk.CodeName)}`
        ).join(' AND ');

        const returnType = this.buildCRUDReturnType(entity, viewName, false);
        const variableConflictDirective = IsDatestampsOnlyReturnMode(entity.SaveReturnMode, false) ? '\n#variable_conflict use_column' : '';
        const returnSelect = this.buildCRUDReturnSelect(entity, viewName, whereClause, false);

        return `
------------------------------------------------------------
----- UPDATE FUNCTION FOR ${entity.BaseTable} (JSON-arg shape)
------------------------------------------------------------
${this.generateDropAllOverloadsBlock(entity.SchemaName, fnName)}
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(p_data JSONB)
RETURNS ${returnType}
AS $$${variableConflictDirective}
DECLARE
${pkExtractions}
    v_updated_count INTEGER;
BEGIN
    IF p_data IS NULL OR NOT (${pkValidation}) THEN
        RAISE EXCEPTION '${fnName}: p_data must include ${entity.PrimaryKeys.map((pk) => `"${pk.Name}"`).join(', ')}';
    END IF;

    UPDATE ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
    SET
        ${setClause}
    WHERE
        ${whereClause};

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    ${returnSelect};
END;
$$ LANGUAGE plpgsql;
${permissions}

${trigger}
`;
    }

    /**
     * Generates the JSON-arg variant of `spCreate*` for wide entities. Single
     * `p_data JSONB` parameter; uses `EXECUTE format(...)` to build the INSERT
     * dynamically based on which keys are present in `p_data` so absent keys
     * fall back to column DEFAULT (matching the typed-arg sproc's default-
     * substitution behavior). Returns the newly created row from the base view.
     *
     * Single-UUID-PK entities auto-generate the PK if `p_data` doesn't include
     * one (matching `gen_random_uuid()` default). Composite-PK entities require
     * caller-supplied PKs.
     */
    private generateCRUDCreateJsonArg(entity: EntityInfo): string {
        const fnName = this.getCRUDRoutineName(entity, CRUDType.Create);
        const viewName = this.getBaseViewName(entity);
        const permissions = this.generateCRUDPermissions(entity, fnName, CRUDType.Create);

        const isSingleKey = entity.PrimaryKeys.length === 1;
        const firstKey = entity.FirstPrimaryKey; // first-pk-ok: read only for the UUID auto-generation strategy, which is gated on isSingleKey; every declaration, list and predicate below iterates entity.PrimaryKeys
        const pkType = firstKey.Type.toLowerCase().trim();
        const pkIsUuidSingle = (pkType === 'uniqueidentifier' || pkType === 'uuid') && isSingleKey;

        // One plpgsql variable per key column. A single-column key keeps the historical `v_id`
        // name; a composite key gets one variable per column so the INSERT lists every key
        // column and the returning SELECT binds all of them (not just the first).
        const pkVars = entity.PrimaryKeys.map((k: EntityFieldInfo) => ({
            field: k,
            varName: isSingleKey ? 'v_id' : `v_id_${k.CodeName}`,
            pgType: this.mapSQLType(k.SQLFullType),
        }));
        const pkDeclarations = pkVars.map((v) => `    ${v.varName} ${v.pgType};`).join('\n');
        const pkColListInit = pkVars.map((v) => `quote_ident('${v.field.Name.replace(/'/g, "''")}')`).join(" || ', ' || ");
        const pkValListInit = pkVars.map((v) => `quote_literal(${v.varName}) || '::${v.pgType}'`).join(" || ', ' || ");
        const pkWhere = pkVars.map((v) => `${pgDialect.QuoteIdentifier(v.field.Name)} = ${v.varName}`).join(' AND ');

        // Writable fields participating in the INSERT — exclude PK (handled
        // separately so we can supply a generated UUID when key is absent),
        // exclude virtual / special-date / non-API-writable.
        const writableFields = entity.Fields.filter(
            (f) => shouldIncludeFieldInParams(f, 'create') && !f.IsPrimaryKey
        );

        // Per-field cast tokens for the dynamic INSERT. The expressions reference
        // `$1` (a positional parameter) instead of `p_data` because they end up
        // inside a dynamic SQL string passed to `EXECUTE ... USING p_data`. Inside
        // EXECUTE'd SQL only the bound positional parameters are visible — the
        // outer function's local variables (including p_data) are NOT in scope.
        const fieldCastEntries = writableFields
            .map((f) => {
                let cast = this.renderJsonExtractAndCast(f).replace(/p_data/g, '$1');
                // Non-nullable columns with a DB default: a present-but-NULL payload
                // value inserts NULL and violates the NOT NULL constraint (an ABSENT
                // key is fine — the FOREACH omits it so the column DEFAULT applies).
                // Mirror the typed-arg sproc (generateInsertFieldString): coalesce
                // NULL — and, for UUIDs, the empty-UUID sentinel — to the column default.
                if (f.HasDefaultValue && !f.AllowsNull) {
                    const def = this.formatInsertDefaultValue(f);
                    cast = f.IsUniqueIdentifier
                        ? `CASE WHEN ${cast} = '00000000-0000-0000-0000-000000000000'::uuid THEN ${def} ELSE COALESCE(${cast}, ${def}) END`
                        : `COALESCE(${cast}, ${def})`;
                }
                return `        WHEN '${f.Name}' THEN '${cast.replace(/'/g, "''")}'`;
            })
            .join('\n');

        const fieldNamesArrayLiteral = writableFields.map((f) => `'${f.Name}'`).join(', ');

        // ID resolution body: differs by PK strategy. Single-UUID PK is auto-
        // generated when the caller doesn't supply one; everything else (composite,
        // non-UUID) requires the caller to provide every key column explicitly.
        const idResolveBody = pkIsUuidSingle
            ? `    IF p_data ? '${firstKey.Name}' THEN
        v_id := (p_data->>'${firstKey.Name}')::${this.mapSQLType(firstKey.SQLFullType)};
    ELSE
        v_id := gen_random_uuid();
    END IF;`
            : pkVars.map((v) => `    IF NOT (p_data ? '${v.field.Name}') THEN
        RAISE EXCEPTION '${fnName}: p_data must include "${v.field.Name}"';
    END IF;
    ${v.varName} := (p_data->>'${v.field.Name}')::${v.pgType};`).join('\n');

        const returnType = this.buildCRUDReturnType(entity, viewName, true);
        const variableConflictDirective = IsDatestampsOnlyReturnMode(entity.SaveReturnMode, true) ? '\n#variable_conflict use_column' : '';
        const returnSelect = this.buildCRUDReturnSelect(entity, viewName, pkWhere, true);

        return `
------------------------------------------------------------
----- CREATE FUNCTION FOR ${entity.BaseTable} (JSON-arg shape)
------------------------------------------------------------
${this.generateDropAllOverloadsBlock(entity.SchemaName, fnName)}
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(p_data JSONB)
RETURNS ${returnType}
AS $$${variableConflictDirective}
DECLARE
${pkDeclarations}
    v_field_name TEXT;
    v_cast_expr  TEXT;
    v_col_list   TEXT;
    v_val_list   TEXT;
    v_sql        TEXT;
BEGIN
${idResolveBody}

    v_col_list := ${pkColListInit};
    v_val_list := ${pkValListInit};

    -- Build column / value lists from keys present in p_data. Absent keys are
    -- omitted entirely so the column's DEFAULT applies (matching the typed-arg
    -- sproc's default-substitution semantics).
    FOREACH v_field_name IN ARRAY ARRAY[${fieldNamesArrayLiteral}]
    LOOP
        IF p_data ? v_field_name THEN
            v_cast_expr := CASE v_field_name
${fieldCastEntries}
            END;
            v_col_list := v_col_list || ', ' || quote_ident(v_field_name);
            v_val_list := v_val_list || ', ' || v_cast_expr;
        END IF;
    END LOOP;
${this.renderJsonArgCreateUserAuditAppends(entity)}
    v_sql := format(
        'INSERT INTO ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable).replace(/'/g, "''")} (%s) VALUES (%s)',
        v_col_list,
        v_val_list
    );
    -- Pass p_data as a positional parameter so the cast expressions inside
    -- v_val_list (which reference $1) can read the JSONB payload.
    EXECUTE v_sql USING p_data;

    RETURN QUERY
    ${returnSelect};
END;
$$ LANGUAGE plpgsql;
${permissions}
`;
    }

    /**
     * Generates a PostgreSQL `CREATE OR REPLACE FUNCTION` for inserting a new record.
     * The function accepts typed parameters for each writable field, performs an `INSERT`
     * into the base table, and returns the newly created row from the base view via
     * `RETURN QUERY SELECT`. Handles auto-increment PKs (using `RETURNING ... INTO`),
     * UUID PKs (with `COALESCE` to gen_random_uuid()), and composite PKs. Also emits
     * `GRANT EXECUTE` permissions for authorized roles.
     *
     * Prepends a DROP-all-overloads block (see `generateDropAllOverloadsBlock`) so
     * adding/removing a column doesn't trigger PG's overload-ambiguity error.
     *
     * Wide entities (where `useJsonArgShape` returns true) emit a JSON-arg variant
     * via `generateCRUDCreateJsonArg` — single `p_data JSONB` parameter, dynamic
     * INSERT built from keys present in the payload. Same semantics; different
     * wire shape needed because of PostgreSQL's 100-arg function ceiling.
     */
    generateCRUDCreate(entity: EntityInfo): string {
        if (this.shouldUseJsonArgShape(entity, 'create')) {
            return this.generateCRUDCreateJsonArg(entity);
        }

        const fnName = this.getCRUDRoutineName(entity, CRUDType.Create);
        const viewName = this.getBaseViewName(entity);
        const paramString = this.generateCRUDParamString(entity.Fields, false);
        const permissions = this.generateCRUDPermissions(entity, fnName, CRUDType.Create);

        const firstKey = entity.FirstPrimaryKey; // first-pk-ok: drives the single-key UUID strategy (guarded by PrimaryKeys.length === 1 in buildCreateInsertStrategy); identity and composite strategies iterate entity.PrimaryKeys
        // v_new_id receives the database-generated key: the identity/serial column when there is
        // one (which on a composite key need not be the first column), else the single UUID key.
        const generatedKey = entity.PrimaryKeys.find((k: EntityFieldInfo) => k.AutoIncrement) ?? firstKey;
        // For UUID PKs and AutoIncrement PKs, the strategy below adds the PK
        // column manually (with v_new_id or RETURNING). Excluding it from the
        // auto-generated insertColumns/insertValues avoids the column appearing
        // twice in the INSERT statement.
        const pkType = firstKey.Type.toLowerCase().trim();
        const pkHandledByStrategy =
            firstKey.AutoIncrement ||
            ((pkType === 'uniqueidentifier' || pkType === 'uuid') && entity.PrimaryKeys.length === 1) ||
            // Composite PK: buildCreateInsertStrategy prepends every PK column explicitly. The
            // generateInsertFieldString `isCallerSuppliedPK` exception would ALSO emit those same
            // caller-supplied composite-PK columns, producing `column "x" specified more than once`
            // on PostgreSQL (real bug on composite-PK association/junction tables). Exclude the PK
            // from the auto field list so the strategy's prepend is the single source for them.
            entity.PrimaryKeys.length > 1;
        const insertColumns = this.generateInsertFieldString(entity, entity.Fields, '', pkHandledByStrategy);
        const insertValues = this.generateInsertFieldString(entity, entity.Fields, 'p_', pkHandledByStrategy);

        const strategy = this.buildCreateInsertStrategy(
            entity, firstKey, insertColumns, insertValues
        );
        const returnType = this.buildCRUDReturnType(entity, viewName, true);
        const variableConflictDirective = IsDatestampsOnlyReturnMode(entity.SaveReturnMode, true) ? '\n#variable_conflict use_column' : '';

        return `
------------------------------------------------------------
----- CREATE FUNCTION FOR ${entity.BaseTable}
------------------------------------------------------------
${this.generateDropAllOverloadsBlock(entity.SchemaName, fnName)}
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(
    ${paramString}
) RETURNS ${returnType} AS $$${variableConflictDirective}
DECLARE
    v_new_id ${this.mapSQLType(generatedKey.SQLFullType)};
BEGIN
    ${strategy.preInsert}INSERT INTO ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
        (
            ${strategy.finalColumns}
        )
    VALUES
        (
            ${strategy.finalValues}
        )
    ${strategy.returningClause};

    RETURN QUERY
    ${strategy.selectClause};
END;
$$ LANGUAGE plpgsql;
${permissions}
`;
    }

    /**
     * Builds the `RETURNS` clause type for a PostgreSQL CRUD create/update function.
     *
     * - When `entity.SaveReturnMode` is `'full'` (default), returns `SETOF "schema"."vwBaseView"`.
     * - When `entity.SaveReturnMode` is `'datestamps_only'`, returns `TABLE(...)` listing only the
     *   primary key column(s) plus `__mj_CreatedAt` and `__mj_UpdatedAt` (via {@link EntityInfo.DatestampReturnFields}).
     */
    protected buildCRUDReturnType(entity: EntityInfo, viewName: string, isCreate: boolean = true): string {
        if (IsDatestampsOnlyReturnMode(entity.SaveReturnMode, isCreate)) {
            const cols = entity.DatestampReturnFields
                .map((f: EntityFieldInfo) => `${pgDialect.QuoteIdentifier(f.Name)} ${this.mapSQLType(f.SQLFullType)}`)
                .join(', ');
            return `TABLE(${cols})`;
        }
        return `SETOF ${pgDialect.QuoteSchema(entity.SchemaName, viewName)}`;
    }

    /**
     * Builds the post-insert / post-update `SELECT` statement returned by a PostgreSQL CRUD function.
     *
     * - When `entity.SaveReturnMode` is `'full'` (default), queries `SELECT * FROM "schema"."vwBaseView"`.
     * - When `entity.SaveReturnMode` is `'datestamps_only'`, queries only the primary key column(s)
     *   plus `__mj_CreatedAt` and `__mj_UpdatedAt` (via {@link EntityInfo.DatestampReturnFields})
     *   directly from `"schema"."BaseTable"`, avoiding the post-write `BaseView` joins and large
     *   payload columns while still returning DB-generated key and timestamp values.
     */
    protected buildCRUDReturnSelect(entity: EntityInfo, viewName: string, whereClause: string, isCreate: boolean = true): string {
        if (IsDatestampsOnlyReturnMode(entity.SaveReturnMode, isCreate)) {
            const cols = entity.DatestampReturnFields.map((f: EntityFieldInfo) => pgDialect.QuoteIdentifier(f.Name)).join(', ');
            return `SELECT ${cols} FROM ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}\n    WHERE ${whereClause}`;
        }
        return `SELECT * FROM ${pgDialect.QuoteSchema(entity.SchemaName, viewName)}\n    WHERE ${whereClause}`;
    }

    // ─── CRUD UPDATE ─────────────────────────────────────────────────────

    /**
     * Generates a PostgreSQL `CREATE OR REPLACE FUNCTION` for updating an existing record.
     * The function accepts typed parameters for all updatable fields plus primary key(s),
     * performs an `UPDATE ... SET ... WHERE PK = param`, checks `ROW_COUNT` to detect
     * missing rows, and returns the updated record from the base view (or PK + datestamp
     * columns from the base table when `entity.SaveReturnMode === 'datestamps_only'`) via
     * `RETURN QUERY SELECT`. Also generates the `__mj_UpdatedAt` timestamp trigger for the
     * entity and emits `GRANT EXECUTE` permissions.
     */
    generateCRUDUpdate(entity: EntityInfo): string {
        if (this.shouldUseJsonArgShape(entity, 'update')) {
            return this.generateCRUDUpdateJsonArg(entity);
        }

        const fnName = this.getCRUDRoutineName(entity, CRUDType.Update);
        const viewName = this.getBaseViewName(entity);
        const paramString = this.generateCRUDParamString(entity.Fields, true);
        const permissions = this.generateCRUDPermissions(entity, fnName, CRUDType.Update);
        const updateFields = this.generateUpdateFieldString(entity.Fields, entity);
        const whereClause = this.buildPrimaryKeyWhereClause(entity);
        const selectWhereClause = this.buildPrimaryKeyWhereClause(entity);
        const returnType = this.buildCRUDReturnType(entity, viewName, false);
        const variableConflictDirective = IsDatestampsOnlyReturnMode(entity.SaveReturnMode, false) ? '\n#variable_conflict use_column' : '';
        const returnSelect = this.buildCRUDReturnSelect(entity, viewName, selectWhereClause, false);

        const trigger = this.generateTimestampTrigger(entity);

        // PK-only entities (e.g. junction tables with only PK + __mj timestamp columns)
        // have no updatable fields. Generate a no-op function that just returns the
        // existing row rather than emitting an invalid UPDATE with an empty SET clause.
        const hasUpdatableFields = updateFields.trim().length > 0;

        const fnBody = hasUpdatableFields
            ? `    UPDATE ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
    SET
        ${updateFields}
    WHERE
        ${whereClause};

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    ${returnSelect};`
            : `    -- No updatable fields (PK-only entity, e.g. junction table). Return the existing row.
    RETURN QUERY
    ${returnSelect};`;

        // Only declare v_updated_count when we actually perform an UPDATE.
        const declareBlock = hasUpdatableFields ? '\n    v_updated_count INTEGER;' : '';

        return `
------------------------------------------------------------
----- UPDATE FUNCTION FOR ${entity.BaseTable}
------------------------------------------------------------
${this.generateDropAllOverloadsBlock(entity.SchemaName, fnName)}
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(
    ${paramString}
) RETURNS ${returnType} AS $$${variableConflictDirective}
DECLARE${declareBlock}
BEGIN
${fnBody}
END;
$$ LANGUAGE plpgsql;
${permissions}

${trigger}
`;
    }

    // ─── CRUD DELETE ─────────────────────────────────────────────────────

    /**
     * Generates a PostgreSQL `CREATE OR REPLACE FUNCTION` for deleting a record.
     * Supports both hard deletes (`DELETE FROM`) and soft deletes (`UPDATE ... SET
     * __mj_DeletedAt`). Prepends any cascade SQL for dependent records, uses
     * `#variable_conflict use_column` to avoid PL/pgSQL naming conflicts, and returns
     * the affected primary key(s) or NULLs if no row was found. Emits `GRANT EXECUTE`
     * permissions for authorized roles.
     */
    generateCRUDDelete(entity: EntityInfo, cascadeSQL: string): string {
        const fnName = this.getCRUDRoutineName(entity, CRUDType.Delete);
        const permissions = this.generateCRUDPermissions(entity, fnName, CRUDType.Delete);

        const { paramDecl, deleteBody, returnType, returnStatement } = this.buildDeleteStrategy(entity, cascadeSQL);

        const needsRecordVar = cascadeSQL.includes('v_rec');

        return `
------------------------------------------------------------
----- DELETE FUNCTION FOR ${entity.BaseTable}
------------------------------------------------------------
${this.generateDropAllOverloadsBlock(entity.SchemaName, fnName)}
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(
    ${paramDecl}
) RETURNS ${returnType} AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;${needsRecordVar ? '\n    v_rec RECORD;' : ''}
BEGIN
${cascadeSQL}
${deleteBody}

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

${returnStatement}
END;
$$ LANGUAGE plpgsql;
${permissions}
`;
    }

    /**
     * Emits PL/pgSQL statements appending `__mj_CreatedByUserID` / `__mj_UpdatedByUserID`
     * column + `<SessionUserExpression>` entries inside JSON-arg `fn_create_*` when user-audit
     * tracking is enabled for `entity`.
     */
    private renderJsonArgCreateUserAuditAppends(entity: EntityInfo): string {
        if (!this.IsUserAuditTrackingEnabledForEntity(entity)) {
            return '';
        }
        const auditFields = entity.Fields.filter(
            (f: EntityFieldInfo) => !f.IsVirtual && f.IsSpecialUserAuditField
        );
        if (auditFields.length === 0) {
            return '';
        }
        const escapedExpr = this.SessionUserExpression.replace(/'/g, "''");
        const lines: string[] = [''];
        for (const f of auditFields) {
            lines.push(`    v_col_list := v_col_list || ', ' || quote_ident('${f.Name.replace(/'/g, "''")}');`);
            lines.push(`    v_val_list := v_val_list || ', ${escapedExpr}';`);
        }
        return lines.join('\n') + '\n';
    }

    // ─── TIMESTAMP TRIGGER ───────────────────────────────────────────────

    /**
     * Generates a PL/pgSQL trigger function and a `BEFORE UPDATE` trigger that
     * automatically sets `__mj_UpdatedAt` (and `__mj_UpdatedByUserID` when user-audit
     * tracking is enabled for the entity) on every row update. Uses `CREATE OR REPLACE FUNCTION`
     * for the trigger function and `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER` for idempotent
     * trigger creation. Returns an empty string if the entity has neither column enabled.
     */
    generateTimestampTrigger(entity: EntityInfo): string {
        const updatedAtField = entity.Fields.find(
            (f: EntityFieldInfo) => f.Name.toLowerCase().trim() === EntityInfo.UpdatedAtFieldName.toLowerCase().trim()
        );
        const updatedByField = this.IsUserAuditTrackingEnabledForEntity(entity)
            ? entity.Fields.find(
                (f: EntityFieldInfo) => !f.IsVirtual && f.Name.toLowerCase().trim() === EntityInfo.UpdatedByUserIDFieldName.toLowerCase().trim()
            )
            : undefined;
        if (!updatedAtField && !updatedByField) return '';

        const trigFnName = `fn_trg_update_${this.toSnakeCase(entity.BaseTableCodeName)}`;
        const trigName = `trg_update_${this.toSnakeCase(entity.BaseTableCodeName)}`;

        if (updatedAtField && !updatedByField) {
            return `
------------------------------------------------------------
----- TRIGGER FOR ${EntityInfo.UpdatedAtFieldName} field for the ${entity.BaseTable} table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, trigFnName)}()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."${EntityInfo.UpdatedAtFieldName}" IS NOT DISTINCT FROM OLD."${EntityInfo.UpdatedAtFieldName}" THEN
        NEW."${EntityInfo.UpdatedAtFieldName}" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ${pgDialect.QuoteIdentifier(trigName)} ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)};

CREATE TRIGGER ${pgDialect.QuoteIdentifier(trigName)}
BEFORE UPDATE ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
FOR EACH ROW
EXECUTE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, trigFnName)}();
`;
        }

        const assignments: string[] = [];
        const headerFields: string[] = [];
        if (updatedAtField) {
            assignments.push(
                `    IF NEW."${EntityInfo.UpdatedAtFieldName}" IS NOT DISTINCT FROM OLD."${EntityInfo.UpdatedAtFieldName}" THEN\n` +
                `        NEW."${EntityInfo.UpdatedAtFieldName}" := NOW();\n` +
                `    END IF;`
            );
            headerFields.push(EntityInfo.UpdatedAtFieldName);
        }
        if (updatedByField) {
            assignments.push(`    NEW."${EntityInfo.UpdatedByUserIDFieldName}" := ${this.SessionUserExpression};`);
            headerFields.push(EntityInfo.UpdatedByUserIDFieldName);
        }

        return `
------------------------------------------------------------
----- TRIGGER FOR ${headerFields.join(' / ')} field(s) for the ${entity.BaseTable} table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, trigFnName)}()
RETURNS TRIGGER AS $$
BEGIN
${assignments.join('\n')}
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ${pgDialect.QuoteIdentifier(trigName)} ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)};

CREATE TRIGGER ${pgDialect.QuoteIdentifier(trigName)}
BEFORE UPDATE ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
FOR EACH ROW
EXECUTE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, trigFnName)}();
`;
    }

    // ─── INDEXES ─────────────────────────────────────────────────────────

    /**
     * Generates `CREATE INDEX IF NOT EXISTS` statements for each foreign key column
     * on the entity's base table. Index names follow the `idx_auto_mj_fkey_<table>_<column>`
     * convention and are truncated to 63 characters (PostgreSQL's maximum identifier length).
     * Skips primary key columns and virtual fields.
     */
    protected indexPrefix(): string {
        return 'idx_auto_mj_fkey_';
    }

    /** PostgreSQL's maximum identifier length. */
    protected maxIdentifierLength(): number {
        return 63;
    }

    protected tableToken(entity: EntityInfo): string {
        return this.toSnakeCase(entity.BaseTable);
    }

    protected columnToken(f: EntityFieldInfo): string {
        return this.toSnakeCase(f.Name);
    }

    protected formatIndexStatement(entity: EntityInfo, f: EntityFieldInfo, indexName: string): string {
        return this.guardedCreateIndex(
            entity,
            [f],
            `CREATE INDEX IF NOT EXISTS ${pgDialect.QuoteIdentifier(indexName)}\n` +
            `            ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} (${pgDialect.QuoteIdentifier(f.Name)});`
        );
    }

    /**
     * Wraps a generated `CREATE INDEX IF NOT EXISTS` in a `DO` block that skips it when another
     * non-partial index on the table already has `fields` as its leading key columns, in order
     * (#6466). `IF NOT EXISTS` still covers the generated name itself.
     */
    protected guardedCreateIndex(entity: EntityInfo, fields: EntityFieldInfo[], createStatement: string): string {
        const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
        const leading = fields
            .map((f, i) =>
                `              AND ix.indkey[${i}] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = ${literal(f.Name)})`)
            .join('\n');
        return (
            `-- Skipped when another non-partial index already leads with ${fields.length === 1 ? 'the column' : 'these columns'}.\n` +
            `DO $$\n` +
            `BEGIN\n` +
            `    IF NOT EXISTS (\n` +
            `        SELECT 1\n` +
            `        FROM pg_index ix\n` +
            `        INNER JOIN pg_class t ON t.oid = ix.indrelid\n` +
            `        INNER JOIN pg_namespace n ON n.oid = t.relnamespace\n` +
            `        WHERE n.nspname = ${literal(entity.SchemaName)}\n` +
            `          AND t.relname = ${literal(entity.BaseTable)}\n` +
            `          AND ix.indpred IS NULL\n` +
            `          AND ix.indnkeyatts >= ${fields.length}\n` +
            `${leading}\n` +
            `    ) THEN\n` +
            `        ${createStatement}\n` +
            `    END IF;\n` +
            `END\n` +
            `$$;`
        );
    }

    protected softPrimaryKeyIndexPrefix(): string {
        return 'idx_auto_mj_softpk_';
    }

    /**
     * PostgreSQL will happily accept an unbounded `text` column in a btree key and then fail at
     * INSERT time if a value exceeds roughly an eighth of a page — an error that surfaces long
     * after the index was created, on whichever row happens to be too long. Treating unbounded
     * columns as unindexable keeps the failure at generation time, where it names the column.
     */
    protected isIndexableKeyColumn(f: EntityFieldInfo): boolean {
        return f.Length !== -1;
    }

    protected formatCompositeIndexStatement(entity: EntityInfo, fields: EntityFieldInfo[], indexName: string): string {
        const cols = fields.map(f => pgDialect.QuoteIdentifier(f.Name)).join(', ');
        return (
            `-- Index for the soft primary key (${fields.map(f => f.Name).join(', ')}) in table ${entity.BaseTable}.\n` +
            `-- The key is metadata-only — no PRIMARY KEY constraint — so without this the per-record\n` +
            `-- existence check on the create path scans the whole table.\n` +
            this.guardedCreateIndex(
                entity,
                fields,
                `CREATE INDEX IF NOT EXISTS ${pgDialect.QuoteIdentifier(indexName)}\n` +
                `            ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} (${cols});`
            )
        );
    }

    // ─── FULL-TEXT SEARCH ────────────────────────────────────────────────

    /**
     * Generates a complete PostgreSQL full-text search infrastructure for an entity.
     * This includes:
     * 1. A `tsvector` column (`__mj_fts_vector`) added via conditional `ALTER TABLE`
     * 2. A PL/pgSQL trigger function that concatenates search fields into a `tsvector`
     * 3. A `BEFORE INSERT OR UPDATE` trigger to keep the vector column in sync
     * 4. A GIN index on the `tsvector` column for fast lookups
     * 5. A SQL `STABLE` search function that joins the base view with a `plainto_tsquery` match
     * 6. A backfill `UPDATE` to populate existing rows where the vector is NULL
     *
     * @returns A {@link FullTextSearchResult} with the generated SQL and the search function name.
     */
    /**
     * PostgreSQL charges full-text search on the WRITE path, not the read path: the emitted objects
     * include a row-level `BEFORE INSERT OR UPDATE OF <fields>` trigger that recomputes
     * `to_tsvector` for the row, a GIN index that is maintained on every one of those writes, and a
     * one-off backfill `UPDATE` across the existing table at apply time. None of that is reversed by
     * clearing the entity's full-text flags later — the column, trigger and index stay until someone
     * drops them.
     */
    FullTextSearchCostDisclosure(entity: EntityInfo, searchFields: EntityFieldInfo[]): string | null {
        const trigName = `trg_fts_${this.toSnakeCase(entity.BaseTable)}`;
        const indexName = `idx_fts_${this.toSnakeCase(entity.BaseTable)}`;
        const fields = searchFields.map((f: EntityFieldInfo) => f.Name).join(', ');
        return `Full-text search on ${entity.SchemaName}.${entity.BaseTable} adds a PERMANENT per-write cost: `
            + `trigger ${trigName} recomputes to_tsvector on every INSERT and on every UPDATE of (${fields}), `
            + `GIN index ${indexName} is maintained on each of those writes, and a one-off backfill UPDATE `
            + `rewrites every existing row when this script is applied. Clearing the entity's full-text flags `
            + `later does not drop the column, trigger or index.`;
    }

    generateFullTextSearch(entity: EntityInfo, searchFields: EntityFieldInfo[], _primaryKeyIndexName: string): FullTextSearchResult {
        const ftsColName = '__mj_fts_vector';
        const trigName = `trg_fts_${this.toSnakeCase(entity.BaseTable)}`;
        const indexName = `idx_fts_${this.toSnakeCase(entity.BaseTable)}`;
        const fnName = `fn_search_${this.toSnakeCase(entity.BaseTable)}`;
        const viewName = this.getBaseViewName(entity);

        const fieldNames = searchFields.map((f: EntityFieldInfo) => pgDialect.QuoteIdentifier(f.Name));
        const fieldList = fieldNames.join(', ');

        const sql = `
------------------------------------------------------------
----- FULL-TEXT SEARCH FOR ${entity.BaseTable}
------------------------------------------------------------
-- Add tsvector column if it doesn't exist
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = '${entity.SchemaName}'
        AND table_name = '${entity.BaseTable}'
        AND column_name = '${ftsColName}'
    ) THEN
        ALTER TABLE ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
        ADD COLUMN ${ftsColName} TSVECTOR;
    END IF;
END $$;

-- Create trigger to keep tsvector updated
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, `fn_${trigName}`)}()
RETURNS TRIGGER AS $$
BEGIN
    NEW.${ftsColName} := to_tsvector('english', ${fieldNames.map((n: string) => `COALESCE(NEW.${n}::TEXT, '')`).join(" || ' ' || ")});
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ${pgDialect.QuoteIdentifier(trigName)} ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)};

CREATE TRIGGER ${pgDialect.QuoteIdentifier(trigName)}
BEFORE INSERT OR UPDATE OF ${fieldList}
ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
FOR EACH ROW
EXECUTE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, `fn_${trigName}`)}();

-- Create GIN index for fast full-text search
CREATE INDEX IF NOT EXISTS ${pgDialect.QuoteIdentifier(indexName)}
    ON ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} USING GIN(${ftsColName});

-- Create search function
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(
    p_search_term TEXT
) RETURNS SETOF ${pgDialect.QuoteSchema(entity.SchemaName, viewName)} AS $$
    SELECT v.*
    FROM ${pgDialect.QuoteSchema(entity.SchemaName, viewName)} v
    JOIN ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} t
        ON ${entity.PrimaryKeys.map((pk: EntityFieldInfo) => `v.${pgDialect.QuoteIdentifier(pk.Name)} = t.${pgDialect.QuoteIdentifier(pk.Name)}`).join(' AND ')}
    WHERE t.${ftsColName} @@ plainto_tsquery('english', p_search_term);
$$ LANGUAGE sql STABLE;

-- Backfill existing rows
UPDATE ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
SET ${ftsColName} = to_tsvector('english', ${fieldNames.map((n: string) => `COALESCE(${n}::TEXT, '')`).join(" || ' ' || ")})
WHERE ${ftsColName} IS NULL;
`;

        return { sql, functionName: fnName };
    }

    // ─── RECURSIVE ROOT ID FUNCTIONS ─────────────────────────────────────

    /**
     * Generates a PostgreSQL SQL `STABLE` function that walks a self-referencing hierarchy
     * (e.g., ParentCategoryID) using a recursive CTE to find the root ancestor record.
     * The CTE starts from `COALESCE(p_parent_id, p_record_id)` as the anchor and follows
     * the parent FK upward, capped at 100 levels to prevent infinite loops. Returns the
     * root record's primary key value.
     */
    // ─── RECURSIVE HIERARCHY FUNCTIONS ──────────────────────────────────

    /**
     * Generates a PostgreSQL function returning a table of hierarchy metadata
     * (RootID, Depth, Path, IsLeaf, ChildCount) for a self-referencing foreign key.
     */
    generateHierarchyMetaFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`[Hierarchy] Entity '${entity.Name}' has ${entity.PrimaryKeys.length} primary key fields. MemberJunction hierarchy TVF generation requires a single-column primary key.`);
        }
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const primaryKeyType = this.mapSQLType(entity.FirstPrimaryKey.SQLFullType); // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const fieldName = field.Name;
        const fnName = this.getHierarchyMetaFunctionName(entity, field);

        return `
------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: ${entity.BaseTable}.${fieldName}
------------------------------------------------------------
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(
    p_record_id ${primaryKeyType},
    p_parent_id ${primaryKeyType}
) RETURNS TABLE (
    "RootID" ${primaryKeyType},
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            ${pgDialect.QuoteIdentifier(primaryKey)},
            ${pgDialect.QuoteIdentifier(fieldName)},
            0 AS depth,
            '/' || ${pgDialect.QuoteIdentifier(primaryKey)}::TEXT || '/' AS path
        FROM
            ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
        WHERE
            ${pgDialect.QuoteIdentifier(primaryKey)} = p_record_id

        UNION ALL

        SELECT
            p.${pgDialect.QuoteIdentifier(primaryKey)},
            p.${pgDialect.QuoteIdentifier(fieldName)},
            c.depth + 1 AS depth,
            '/' || p.${pgDialect.QuoteIdentifier(primaryKey)}::TEXT || c.path AS path
        FROM
            ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} p
        INNER JOIN
            cte_ancestors c ON p.${pgDialect.QuoteIdentifier(primaryKey)} = c.${pgDialect.QuoteIdentifier(fieldName)}
        WHERE
            c.depth < 100
    )
    SELECT
        a.${pgDialect.QuoteIdentifier(primaryKey)} AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
        WHERE ${pgDialect.QuoteIdentifier(fieldName)} = p_record_id
    ) ch
    WHERE
        a.${pgDialect.QuoteIdentifier(fieldName)} IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;
`;
    }

    /**
     * Generates a PostgreSQL table-valued function returning all descendant records of a root node.
     */
    generateDescendantsFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`[Hierarchy] Entity '${entity.Name}' has ${entity.PrimaryKeys.length} primary key fields. MemberJunction hierarchy TVF generation requires a single-column primary key.`);
        }
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const primaryKeyType = this.mapSQLType(entity.FirstPrimaryKey.SQLFullType); // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const fieldName = field.Name;
        const fnName = this.getDescendantsFunctionName(entity, field);

        return `
------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: ${entity.BaseTable}.${fieldName}
------------------------------------------------------------
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(
    p_root_id ${primaryKeyType},
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" ${primaryKeyType},
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            ${pgDialect.QuoteIdentifier(primaryKey)},
            ${pgDialect.QuoteIdentifier(fieldName)},
            0 AS relative_depth,
            '/' || ${pgDialect.QuoteIdentifier(primaryKey)}::TEXT || '/' AS path
        FROM
            ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
        WHERE
            ${pgDialect.QuoteIdentifier(primaryKey)} = p_root_id

        UNION ALL

        SELECT
            c.${pgDialect.QuoteIdentifier(primaryKey)},
            c.${pgDialect.QuoteIdentifier(fieldName)},
            p.relative_depth + 1 AS relative_depth,
            p.path || c.${pgDialect.QuoteIdentifier(primaryKey)}::TEXT || '/' AS path
        FROM
            ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} c
        INNER JOIN
            cte_descendants p ON c.${pgDialect.QuoteIdentifier(fieldName)} = p.${pgDialect.QuoteIdentifier(primaryKey)}
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d.${pgDialect.QuoteIdentifier(primaryKey)} AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} WHERE ${pgDialect.QuoteIdentifier(fieldName)} = d.${pgDialect.QuoteIdentifier(primaryKey)}))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} WHERE ${pgDialect.QuoteIdentifier(fieldName)} = d.${pgDialect.QuoteIdentifier(primaryKey)}) AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;
`;
    }

    /**
     * Generates a PostgreSQL table-valued function returning all ancestors of a node walking upward.
     */
    generateAncestorsFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`[Hierarchy] Entity '${entity.Name}' has ${entity.PrimaryKeys.length} primary key fields. MemberJunction hierarchy TVF generation requires a single-column primary key.`);
        }
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const primaryKeyType = this.mapSQLType(entity.FirstPrimaryKey.SQLFullType); // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const fieldName = field.Name;
        const fnName = this.getAncestorsFunctionName(entity, field);

        return `
------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: ${entity.BaseTable}.${fieldName}
------------------------------------------------------------
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(
    p_record_id ${primaryKeyType}
) RETURNS TABLE (
    "ID" ${primaryKeyType},
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            ${pgDialect.QuoteIdentifier(primaryKey)},
            ${pgDialect.QuoteIdentifier(fieldName)},
            0 AS level_up,
            '/' || ${pgDialect.QuoteIdentifier(primaryKey)}::TEXT || '/' AS path
        FROM
            ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
        WHERE
            ${pgDialect.QuoteIdentifier(primaryKey)} = p_record_id

        UNION ALL

        SELECT
            p.${pgDialect.QuoteIdentifier(primaryKey)},
            p.${pgDialect.QuoteIdentifier(fieldName)},
            c.level_up + 1 AS level_up,
            '/' || p.${pgDialect.QuoteIdentifier(primaryKey)}::TEXT || c.path AS path
        FROM
            ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} p
        INNER JOIN
            cte_ancestors c ON p.${pgDialect.QuoteIdentifier(primaryKey)} = c.${pgDialect.QuoteIdentifier(fieldName)}
        WHERE
            c.level_up < 100
    )
    SELECT
        a.${pgDialect.QuoteIdentifier(primaryKey)} AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;
`;
    }

    public getHierarchyMetaFunctionName(entity: EntityInfo, field: EntityFieldInfo): string {
        return FitPGIdentifier(this.HierarchyFunctionPrefix(entity, field), '_get_hierarchy_meta');
    }

    public getDescendantsFunctionName(entity: EntityInfo, field: EntityFieldInfo): string {
        return FitPGIdentifier(this.HierarchyFunctionPrefix(entity, field), '_get_descendants');
    }

    public getAncestorsFunctionName(entity: EntityInfo, field: EntityFieldInfo): string {
        return FitPGIdentifier(this.HierarchyFunctionPrefix(entity, field), '_get_ancestors');
    }

    /** `fn_<table>_<field>`, the shared stem of an entity field's hierarchy function names. */
    protected HierarchyFunctionPrefix(entity: EntityInfo, field: EntityFieldInfo): string {
        return `fn_${this.toSnakeCase(entity.BaseTable)}_${this.toSnakeCase(field.Name)}`;
    }

    /** @inheritdoc */
    generateHierarchyFieldSelect(_entity: EntityInfo, field: EntityFieldInfo, alias: string): string {
        const rootFieldName = `Root${field.Name}`;
        const depthFieldName = `${field.Name}Depth`;
        const pathFieldName = `${field.Name}Path`;
        const isLeafFieldName = `${field.Name}IsLeaf`;
        const childCountFieldName = `${field.Name}ChildCount`;
        return `${alias}."RootID" AS ${pgDialect.QuoteIdentifier(rootFieldName)},
    ${alias}."Depth" AS ${pgDialect.QuoteIdentifier(depthFieldName)},
    ${alias}."Path" AS ${pgDialect.QuoteIdentifier(pathFieldName)},
    ${alias}."IsLeaf" AS ${pgDialect.QuoteIdentifier(isLeafFieldName)},
    ${alias}."ChildCount" AS ${pgDialect.QuoteIdentifier(childCountFieldName)}`;
    }

    /**
     * Generates a `LEFT JOIN LATERAL` clause that invokes the hierarchy metadata function
     * for a self-referencing field.
     */
    generateHierarchyFieldJoin(entity: EntityInfo, field: EntityFieldInfo, alias: string): string {
        const fnName = this.getHierarchyMetaFunctionName(entity, field);
        const tableAlias = entity.BaseTableCodeName.charAt(0).toLowerCase();
        return `LEFT JOIN LATERAL ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(${tableAlias}.${pgDialect.QuoteIdentifier(entity.FirstPrimaryKey.Name)}, ${tableAlias}.${pgDialect.QuoteIdentifier(field.Name)}) AS ${alias} ON true`; // first-pk-ok: hierarchy TVF argument; sql_codegen.getHierarchyFKs skips composite-key entities and the TVF generator throws for them
    }

    /**
     * Generates a PostgreSQL function that recursively calculates the root record ID for a
     * self-referencing foreign key.
     */
    generateRootIDFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`[Hierarchy] Entity '${entity.Name}' has ${entity.PrimaryKeys.length} primary key fields. MemberJunction hierarchy TVF generation requires a single-column primary key.`);
        }
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const primaryKeyType = this.mapSQLType(entity.FirstPrimaryKey.SQLFullType); // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const fieldName = field.Name;
        const fnName = this.getRootIDFunctionName(entity, field);

        return `
------------------------------------------------------------
----- ROOT ID FUNCTION FOR: ${entity.BaseTable}.${fieldName}
------------------------------------------------------------
CREATE OR REPLACE FUNCTION ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(
    p_record_id ${primaryKeyType},
    p_parent_id ${primaryKeyType}
) RETURNS ${primaryKeyType} AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            ${pgDialect.QuoteIdentifier(primaryKey)},
            ${pgDialect.QuoteIdentifier(fieldName)},
            ${pgDialect.QuoteIdentifier(primaryKey)} AS root_parent_id,
            0 AS depth
        FROM
            ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
        WHERE
            ${pgDialect.QuoteIdentifier(primaryKey)} = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c.${pgDialect.QuoteIdentifier(primaryKey)},
            c.${pgDialect.QuoteIdentifier(fieldName)},
            c.${pgDialect.QuoteIdentifier(primaryKey)} AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)} c
        INNER JOIN
            cte_root_parent p ON c.${pgDialect.QuoteIdentifier(primaryKey)} = p.${pgDialect.QuoteIdentifier(fieldName)}
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE ${pgDialect.QuoteIdentifier(fieldName)} IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;
`;
    }

    /**
     * Produces the canonical name for the recursive root-finder helper function
     * generated for self-referencing fields. The function definition and the
     * view's LATERAL-JOIN reference must agree on this name (caller side calls
     * via `generateRootFieldJoin`, definition via `generateRootIDFunction`).
     *
     * Note: this intentionally does NOT match the baseline-shipped PascalCase
     * `fn{Table}{Field}_GetRootID` form, because the baseline returns
     * `TABLE("RootID" type)` and the view callers expect a scalar — using the
     * baseline name would clash with `cannot change return type of existing
     * function`. The snake_case scalar form is codegen's own naming space and
     * is consistent with how downstream views are emitted.
     */
    public getRootIDFunctionName(entity: EntityInfo, field: EntityFieldInfo): string {
        return FitPGIdentifier(this.HierarchyFunctionPrefix(entity, field), '_get_root_id');
    }

    /** @inheritdoc */
    generateRootFieldSelect(_entity: EntityInfo, field: EntityFieldInfo, alias: string): string {
        const rootFieldName = `Root${field.Name}`;
        return `${alias}.root_id AS ${pgDialect.QuoteIdentifier(rootFieldName)}`;
    }

    /**
     * Generates a `LEFT JOIN LATERAL` clause that invokes the root ID function for a
     * self-referencing field. PostgreSQL uses `LATERAL` joins (rather than SQL Server's
     * `OUTER APPLY`) to call scalar functions inline within a view definition.
     */
    generateRootFieldJoin(entity: EntityInfo, field: EntityFieldInfo, alias: string): string {
        const fnName = this.getRootIDFunctionName(entity, field);
        const tableAlias = entity.BaseTableCodeName.charAt(0).toLowerCase();
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: hierarchy TVF argument; sql_codegen.getHierarchyFKs skips composite-key entities and the TVF generator throws for them
        return `LEFT JOIN LATERAL (
    SELECT ${pgDialect.QuoteSchema(entity.SchemaName, fnName)}(${tableAlias}.${pgDialect.QuoteIdentifier(primaryKey)}, ${tableAlias}.${pgDialect.QuoteIdentifier(field.Name)}) AS root_id
) AS ${alias} ON true`;
    }

    // ─── PERMISSIONS ─────────────────────────────────────────────────────

    /** @inheritdoc */
    override GenerateViewPermissionsForTarget(
        entity: EntityInfo,
        targetSchemaName: string,
        targetViewName: string,
    ): string {
        const target = pgDialect.QuoteSchema(targetSchemaName, targetViewName);
        const { allowedRoles, disallowedRoles } = this.partitionRolesByPermission(
            entity,
            (ep: EntityPermissionInfo) => (ep.IsDeny ? ep.CanRead === true : ep.CanRead !== false),
        );
        const lines: string[] = [
            `REVOKE SELECT, INSERT, UPDATE, DELETE ON ${target} FROM PUBLIC;`,
        ];
        const guardedViewRevokes: Array<{ role: string; sql: string }> = [
            ...disallowedRoles.map((role) => ({
                role,
                sql: `REVOKE SELECT, INSERT, UPDATE, DELETE ON ${target} FROM ${pgDialect.QuoteIdentifier(role)}`,
            })),
            ...allowedRoles.map((role) => ({
                role,
                sql: `REVOKE INSERT, UPDATE, DELETE ON ${target} FROM ${pgDialect.QuoteIdentifier(role)}`,
            })),
        ];
        const viewRevokeBlock = this.emitRoleGuardedStatements(guardedViewRevokes);
        if (viewRevokeBlock.length > 0) {
            lines.push(viewRevokeBlock);
        }
        const viewGrantBlock = this.emitRoleGuardedStatements(
            allowedRoles.map((role) => ({
                role,
                sql: `GRANT SELECT ON ${target} TO ${pgDialect.QuoteIdentifier(role)}`,
            })),
        );
        if (viewGrantBlock.length > 0) {
            lines.push(viewGrantBlock);
        }

        // Revoke PUBLIC and disallowed base-table SELECT whenever targeting a non-virtual entity's
        // primary base view (V202605040300 granted SELECT ON ALL TABLES TO cdp_*), and grant
        // base-table SELECT to authorized roles ONLY when the target view carries
        // security_invoker = true so owner-rights views never expose soft-deleted/filtered rows via
        // direct base-table reads by custom permission roles.
        if (this.isBaseViewTarget(entity, targetSchemaName, targetViewName)) {
            const table = pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable);
            lines.push(`REVOKE SELECT ON TABLE ${table} FROM PUBLIC;`);
            const tableRevokeBlock = this.emitRoleGuardedStatements([
                ...disallowedRoles.map((role) => ({
                    role,
                    sql: `REVOKE SELECT ON TABLE ${table} FROM ${pgDialect.QuoteIdentifier(role)}`,
                })),
                ...this.collectRoleCRUDSelectGrants(entity, disallowedRoles, table),
            ]);
            if (tableRevokeBlock.length > 0) {
                lines.push(tableRevokeBlock);
            }
            const tableGrantBlock = this.emitSecurityInvokerTableGrants(
                entity,
                targetSchemaName,
                targetViewName,
                table,
                allowedRoles,
            );
            if (tableGrantBlock.length > 0) {
                lines.push(tableGrantBlock);
            }
        }
        return lines.join('\n');
    }

    /** @inheritdoc */
    override GenerateDisabledViewRevokePermissionsForTarget(
        entity: EntityInfo,
        targetSchemaName: string,
        targetViewName: string,
    ): string {
        const target = pgDialect.QuoteSchema(targetSchemaName, targetViewName);
        const permissionRoles = this.collectPermissionRoles(entity.Permissions);
        const allRoles = this.mergeRoleNames(permissionRoles, DEFAULT_PRIVILEGED_PG_ROLES);
        const lines: string[] = [
            `REVOKE SELECT, INSERT, UPDATE, DELETE ON ${target} FROM PUBLIC;`,
        ];
        const viewRevokeBlock = this.emitRoleGuardedStatements([
            ...allRoles.map((role) => ({
                role,
                sql: `REVOKE SELECT ON ${target} FROM ${pgDialect.QuoteIdentifier(role)}`,
            })),
            ...allRoles.map((role) => ({
                role,
                sql: `REVOKE INSERT, UPDATE, DELETE ON ${target} FROM ${pgDialect.QuoteIdentifier(role)}`,
            })),
        ]);
        if (viewRevokeBlock.length > 0) {
            lines.push(viewRevokeBlock);
        }

        // Only revoke base-table SELECT when disabling the entity's primary base view itself
        // (never when disabling an alternate base view while the entity's main view stays active).
        if (this.isBaseViewTarget(entity, targetSchemaName, targetViewName)) {
            const table = pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable);
            lines.push(`REVOKE SELECT ON TABLE ${table} FROM PUBLIC;`);
            const tableRevokeBlock = this.emitRoleGuardedStatements(
                allRoles.map((role) => ({
                    role,
                    sql: `REVOKE SELECT ON TABLE ${table} FROM ${pgDialect.QuoteIdentifier(role)}`,
                })),
            );
            if (tableRevokeBlock.length > 0) {
                lines.push(tableRevokeBlock);
            }
        }
        return lines.join('\n');
    }

    /** @inheritdoc */
    override GenerateDisabledCRUDRevokePermissions(entity: EntityInfo, type: CRUDType): string {
        if (entity.VirtualEntity || !entity.BaseTable) {
            return '';
        }
        const table = pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable);
        const dmlPrivilege = this.dmlPrivilegeForCRUDType(type);
        const isSoftDelete = type === CRUDType.Delete && entity.DeleteType !== 'Hard';
        const deletedAtCol = pgDialect.QuoteIdentifier(EntityInfo.DeletedAtFieldName);
        const permissionRoles = this.collectPermissionRoles(entity.Permissions);
        const allRoles = this.mergeRoleNames(permissionRoles, DEFAULT_PRIVILEGED_PG_ROLES);
        const lines: string[] = [
            `REVOKE ${dmlPrivilege} ON TABLE ${table} FROM PUBLIC;`,
        ];
        if (isSoftDelete) {
            lines.push(`REVOKE UPDATE (${deletedAtCol}) ON TABLE ${table} FROM PUBLIC;`);
        }
        const roleRevokes: Array<{ role: string; sql: string }> = allRoles.map((role) => ({
            role,
            sql: `REVOKE ${dmlPrivilege} ON TABLE ${table} FROM ${pgDialect.QuoteIdentifier(role)}`,
        }));
        if (isSoftDelete) {
            for (const role of allRoles) {
                roleRevokes.push({
                    role,
                    sql: `REVOKE UPDATE (${deletedAtCol}) ON TABLE ${table} FROM ${pgDialect.QuoteIdentifier(role)}`,
                });
            }
        }
        const tableRevokeBlock = this.emitRoleGuardedStatements(roleRevokes);
        if (tableRevokeBlock.length > 0) {
            lines.push(tableRevokeBlock);
        }
        return lines.join('\n');
    }

    /** @inheritdoc */
    generateViewPermissions(entity: EntityInfo): string {
        const viewName = this.getBaseViewName(entity);
        return this.GenerateViewPermissionsForTarget(entity, entity.SchemaName, viewName);
    }

    /**
     * Generates catalog/role-guarded `REVOKE EXECUTE` and base-table DML `REVOKE`/`GRANT` statements
     * for `PUBLIC`, default-privileged `cdp_*` roles, and configured `EntityPermission` roles,
     * followed by role-guarded `GRANT EXECUTE ON FUNCTION`, matching base-table DML `GRANT`, and
     * narrow column-level `GRANT SELECT (<cols>)` statements for authorized roles (so `SECURITY INVOKER`
     * routines work for all granted roles including custom non-`cdp_*` roles on owner-rights views
     * without exposing table-wide `SELECT *` or failing when any role is absent).
     */
    generateCRUDPermissions(entity: EntityInfo, routineName: string, type: CRUDType): string {
        const fn = pgDialect.QuoteSchema(entity.SchemaName, routineName);
        const dmlPrivilege = this.dmlPrivilegeForCRUDType(type);
        const isSoftDelete = type === CRUDType.Delete && entity.DeleteType !== 'Hard';
        const deletedAtCol = pgDialect.QuoteIdentifier(EntityInfo.DeletedAtFieldName);
        const { allowedRoles, disallowedRoles } = this.partitionRolesByPermission(
            entity,
            (ep: EntityPermissionInfo) =>
                (type === CRUDType.Create && Boolean(ep.CanCreate)) ||
                (type === CRUDType.Update && Boolean(ep.CanUpdate)) ||
                (type === CRUDType.Delete && Boolean(ep.CanDelete)),
        );

        const lines: string[] = [
            this.emitRoutineGuardedRevokes(entity.SchemaName, routineName, disallowedRoles),
        ];
        const hasBaseTable = !entity.VirtualEntity && Boolean(entity.BaseTable);
        const table = hasBaseTable ? pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable) : '';
        if (hasBaseTable) {
            lines.push(`REVOKE ${dmlPrivilege} ON TABLE ${table} FROM PUBLIC;`);
            if (isSoftDelete) {
                lines.push(`REVOKE UPDATE (${deletedAtCol}) ON TABLE ${table} FROM PUBLIC;`);
            }
            const revokeStatements: Array<{ role: string; sql: string }> = disallowedRoles.map((role) => ({
                role,
                sql: `REVOKE ${dmlPrivilege} ON TABLE ${table} FROM ${pgDialect.QuoteIdentifier(role)}`,
            }));
            if (isSoftDelete) {
                for (const role of disallowedRoles) {
                    revokeStatements.push({
                        role,
                        sql: `REVOKE UPDATE (${deletedAtCol}) ON TABLE ${table} FROM ${pgDialect.QuoteIdentifier(role)}`,
                    });
                }
            }
            // Standalone spUpdate regen on a soft-delete entity revokes table-level UPDATE from
            // CanUpdate=false roles; re-grant column-level UPDATE ("__mj_DeletedAt") for any such
            // role that still holds CanDelete so soft-delete routines remain order-independent.
            if (type === CRUDType.Update && entity.DeleteType !== 'Hard' && entity.AllowDeleteAPI) {
                const softDeleteAllowed = new Set(
                    this.partitionRolesByPermission(entity, (ep: EntityPermissionInfo) => Boolean(ep.CanDelete))
                        .allowedRoles.map((r) => r.toLowerCase()),
                );
                for (const role of disallowedRoles) {
                    if (softDeleteAllowed.has(role.toLowerCase())) {
                        revokeStatements.push({
                            role,
                            sql: `GRANT UPDATE (${deletedAtCol}) ON TABLE ${table} TO ${pgDialect.QuoteIdentifier(role)}`,
                        });
                    }
                }
            }
            const tableRevokeBlock = this.emitRoleGuardedStatements(revokeStatements);
            if (tableRevokeBlock.length > 0) {
                lines.push(tableRevokeBlock);
            }
        }
        const selectCols = hasBaseTable ? this.getCRUDSelectColumns(entity, type) : [];
        const quotedSelectCols = selectCols.map((c) => pgDialect.QuoteIdentifier(c)).join(', ');
        const grantStatements: Array<{ role: string; sql: string }> = [];
        for (const role of allowedRoles) {
            const quotedRole = pgDialect.QuoteIdentifier(role);
            grantStatements.push({
                role,
                sql: `GRANT EXECUTE ON FUNCTION ${fn} TO ${quotedRole}`,
            });
            if (hasBaseTable) {
                if (isSoftDelete) {
                    grantStatements.push({
                        role,
                        sql: `GRANT UPDATE (${deletedAtCol}) ON TABLE ${table} TO ${quotedRole}`,
                    });
                } else {
                    grantStatements.push({
                        role,
                        sql: `GRANT ${dmlPrivilege} ON TABLE ${table} TO ${quotedRole}`,
                    });
                }
                if (quotedSelectCols.length > 0) {
                    grantStatements.push({
                        role,
                        sql: `GRANT SELECT (${quotedSelectCols}) ON TABLE ${table} TO ${quotedRole}`,
                    });
                }
            }
        }
        const grantBlock = this.emitRoleGuardedStatements(grantStatements);
        if (grantBlock.length > 0) {
            lines.push(grantBlock);
        }
        return lines.join('\n');
    }

    /** @inheritdoc */
    generateFullTextSearchPermissions(entity: EntityInfo, functionName: string): string {
        const { allowedRoles, disallowedRoles } = this.partitionRolesByPermission(
            entity,
            (ep: EntityPermissionInfo) => (ep.IsDeny ? ep.CanRead === true : ep.CanRead !== false),
        );
        // Guard both REVOKE (missing/overloaded routines + absent roles via `$mjfts_revoke$`)
        // and GRANT (`$mjfts$`: missing FTS function + absent roles) against 42883/42704.
        const revokeBlock = this.emitRoutineGuardedRevokes(
            entity.SchemaName,
            functionName,
            disallowedRoles,
            '$mjfts_revoke$',
        );
        const schemaLiteral = entity.SchemaName.replace(/'/g, "''");
        const functionLiteral = functionName.replace(/'/g, "''");
        const quotedFunction = pgDialect.QuoteSchema(entity.SchemaName, functionName);
        const grantBlocks = allowedRoles.map((role: string) => {
            const grantBody = this.renderRoleGuardedStatementsBody(
                [
                    {
                        role,
                        sql: `GRANT EXECUTE ON FUNCTION ${quotedFunction} TO ${pgDialect.QuoteIdentifier(role)}`,
                    },
                ],
                '        ',
            );
            return `DO $mjfts$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '${schemaLiteral}' AND p.proname = '${functionLiteral}'
    ) THEN
${grantBody}
    ELSE
        RAISE NOTICE 'Skipping GRANT on missing full-text search function %.%', '${schemaLiteral}', '${functionLiteral}';
    END IF;
END $mjfts$;`;
        });
        return [revokeBlock, ...grantBlocks].join('\n');
    }

    // ─── CASCADE DELETES ─────────────────────────────────────────────────

    /** @inheritdoc */
    generateSingleCascadeOperation(context: CascadeDeleteContext): string {
        const { parentEntity, relatedEntity, fkField, operation } = context;

        // Use the operation type from the orchestrator's decision
        if (operation === 'update') {
            return this.generateCascadeUpdateToNull(parentEntity, relatedEntity, fkField);
        }
        return this.generateCascadeCursorDelete(parentEntity, relatedEntity, fkField);
    }

    // ─── TIMESTAMP COLUMNS ───────────────────────────────────────────────

    /**
     * Generates a PL/pgSQL `DO $$` block that conditionally adds `__mj_CreatedAt` and
     * `__mj_UpdatedAt` columns to a table using `TIMESTAMPTZ` type with a UTC default.
     * Uses `information_schema` checks to skip columns that already exist.
     */
    generateTimestampColumns(schema: string, tableName: string): string {
        return `
-- Add timestamp columns to ${tableName}
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = '${tableName}' AND column_name = '__mj_CreatedAt') THEN
        ALTER TABLE ${pgDialect.QuoteSchema(schema, tableName)}
        ADD COLUMN __mj_CreatedAt TIMESTAMPTZ NOT NULL DEFAULT NOW();
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = '${tableName}' AND column_name = '__mj_UpdatedAt') THEN
        ALTER TABLE ${pgDialect.QuoteSchema(schema, tableName)}
        ADD COLUMN __mj_UpdatedAt TIMESTAMPTZ NOT NULL DEFAULT NOW();
    END IF;
END $$;
`;
    }

    // ─── PARAMETER / FIELD HELPERS ───────────────────────────────────────

    /**
     * Builds the parameter declaration list for a PostgreSQL CRUD function signature.
     * Each parameter is prefixed with `p_` and uses the PostgreSQL-mapped type. For
     * CREATE functions, parameters with default values or primary keys get `DEFAULT NULL`
     * to allow optional arguments, and PostgreSQL's requirement that all subsequent
     * parameters also have defaults once the first default appears is respected.
     */
    /**
     * PostgreSQL parameter types are mapped from the entity field's
     * T-SQL `SQLFullType` (the metadata is canonically T-SQL) into the
     * equivalent PostgreSQL type. SQL Server's base-class default would
     * pass the type through unchanged, which would emit invalid PG
     * function signatures.
     */
    protected renderParameterType(ef: EntityFieldInfo): string {
        return this.mapSQLType(ef.SQLFullType);
    }

    /**
     * PostgreSQL override: same tolerant-SP shape as the base class, but
     * with PG's "all params after the first DEFAULT must also have DEFAULTs"
     * rule enforced. Once any parameter becomes optional (or a `_Clear`
     * companion is emitted), every subsequent parameter is forced to
     * `DEFAULT NULL` even if it would otherwise be required, because PG
     * function signatures don't allow gaps between defaulted params.
     *
     * All decision logic and dialect-syntax bits route through the same
     * base-class helpers / dialect methods used by SQL Server — the only
     * thing that differs is the sticky-defaults walk.
     */
    generateCRUDParamString(entityFields: EntityFieldInfo[], isUpdate: boolean): string {
        const dialect = this.Dialect;
        const nullDefault = dialect.ParameterDefault(dialect.NullLiteral);
        const parts: string[] = [];
        let foundDefault = false;
        for (const ef of entityFields) {
            if (!this.shouldIncludeFieldInParams(ef, isUpdate)) continue;

            // _Clear companion is emitted immediately before its main parameter
            // for nullable columns whose database default is non-NULL.
            //
            // Type was historically `bit DEFAULT 0` (a copy-paste from the
            // SQL Server emitter). PG has no implicit cast from integer to
            // its `bit` type, and `bit` here was meant to mean a boolean
            // anyway — so the function compiles but every caller that passes
            // `0`/`false` fails type-checking. Emit native PG `boolean DEFAULT FALSE`.
            if (!ef.IsPrimaryKey && this.needsClearCompanion(ef)) {
                parts.push(`${dialect.ParameterRef(ef.CodeName + '_Clear')} ${dialect.BooleanParameterType()}${dialect.ParameterDefault(dialect.BooleanLiteral(false))}`);
                foundDefault = true;
            }

            const isOptional = !this.isParamRequired(ef, isUpdate);
            // Sticky-defaults: once any param has a default, all subsequent params
            // must also be defaulted in PG. We default them to NULL.
            const needsStickyDefault = foundDefault && !isOptional;
            const defaultClause = isOptional || needsStickyDefault ? nullDefault : '';
            if (defaultClause) foundDefault = true;

            parts.push(`${dialect.ParameterRef(ef.CodeName)} ${this.renderParameterType(ef)}${defaultClause}`);
        }
        return parts.join(',\n    ');
    }

    /**
     * PostgreSQL override of the INSERT default-value renderer to handle
     * the BIT→BOOLEAN type-strictness gap. The base implementation passes
     * the SQL Server-style default through unchanged, but PG's strict
     * typing means `COALESCE(boolean_param, 0)` fails with "operator does
     * not exist: boolean = integer". This override remaps `BIT` defaults
     * (`0`/`1`) to `BOOLEAN` literals (`FALSE`/`TRUE`) when the field's
     * underlying type is bit/boolean.
     */
    protected formatInsertDefaultValue(ef: EntityFieldInfo): string {
        return this.formatBooleanCompatibleDefault(ef);
    }

    // ─── ROUTINE NAMING ──────────────────────────────────────────────────

    /** @inheritdoc */
    getCRUDRoutineName(entity: EntityInfo, type: CRUDType): string {
        // Match the baseline-ported `sp{Verb}{TableCodeName}` convention (SQL Server
        // names ported verbatim into PG). The runtime PostgreSQLDataProvider calls
        // these names directly — diverging here (e.g. `fn_create_<snake>`) means new
        // CodeGen runs leave functions the runtime can never find.
        const tableCodeName = entity.BaseTableCodeName;
        switch (type) {
            case CRUDType.Create:
                return entity.spCreate || `spCreate${tableCodeName}`;
            case CRUDType.Update:
                return entity.spUpdate || `spUpdate${tableCodeName}`;
            case CRUDType.Delete:
                return entity.spDelete || `spDelete${tableCodeName}`;
        }
    }

    // ─── SQL HEADERS ─────────────────────────────────────────────────────

    /** @inheritdoc */
    generateSQLFileHeader(entity: EntityInfo, itemName: string): string {
        return `-- ============================================================
-- PostgreSQL Generated SQL for Entity: ${entity.Name}
-- Item: ${itemName}
-- Generated at: ${new Date().toISOString()}
-- ============================================================
`;
    }

    /** @inheritdoc */
    generateAllEntitiesSQLFileHeader(): string {
        return `-- ============================================================
-- PostgreSQL Generated SQL for All Entities
-- Generated at: ${new Date().toISOString()}
-- ============================================================
`;
    }

    // ─── UTILITY ─────────────────────────────────────────────────────────

    /**
     * SQL Server built-in functions (e.g., `NEWID()` to `gen_random_uuid()`,
     * `GETUTCDATE()` to `NOW()`), strips outer parentheses and
     * surrounding single quotes, and re-applies quoting based on the {@link needsQuotes}
     * flag. Returns `'NULL'` for empty or whitespace-only input.
     */
    formatDefaultValue(defaultValue: string, needsQuotes: boolean): string {
        if (!defaultValue || defaultValue.trim().length === 0) return 'NULL';

        let trimmedValue = defaultValue.trim();
        const lowerValue = trimmedValue.toLowerCase();

        // Map SQL Server and PostgreSQL functions to canonical PostgreSQL equivalents.
        // TIMESTAMPTZ defaults/timestamps must use bare NOW() rather than NOW() AT TIME ZONE 'UTC'
        // (which strips the offset into timestamp without time zone and shifts non-UTC sessions).
        const functionMap: Record<string, string> = {
            'newid()': 'gen_random_uuid()',
            'newsequentialid()': 'gen_random_uuid()',
            'gen_random_uuid()': 'gen_random_uuid()',
            'getdate()': 'NOW()',
            'getutcdate()': 'NOW()',
            'sysdatetime()': 'NOW()',
            'sysdatetimeoffset()': 'NOW()',
            'sysutcdatetime()': 'NOW()',
            'now()': 'NOW()',
            'current_timestamp': 'CURRENT_TIMESTAMP',
            'user_name()': 'CURRENT_USER',
            'suser_name()': 'SESSION_USER',
            'system_user': 'CURRENT_USER',
        };

        for (const [sqlFunc, pgFunc] of Object.entries(functionMap)) {
            if (lowerValue.includes(sqlFunc)) {
                return pgFunc;
            }
        }

        // Remove outer parentheses if present
        if (trimmedValue.startsWith('(') && trimmedValue.endsWith(')')) {
            trimmedValue = trimmedValue.substring(1, trimmedValue.length - 1);
        }

        // PG default values can come back as typed literals like
        // `'Pending'::character varying` or `'Active'::text`. The cast
        // suffix means the value is already a fully-formed PG expression —
        // stripping the leading-and-trailing quotes (line 14721 bug:
        // `'Pending'::character varying` → cleanValue = `Pending'::character varying`
        // → re-wrap → `'Pending'::character varying'` which is invalid SQL)
        // is wrong here. Detect this shape and pass through verbatim.
        if (/^'.*'::\w+(\s*\(\s*\d+\s*\))?(\s*\[\s*\])?$/.test(trimmedValue)) {
            return trimmedValue;
        }

        // Remove surrounding quotes for clean value
        let cleanValue = trimmedValue;
        if (cleanValue.startsWith("'") && cleanValue.endsWith("'")) {
            cleanValue = cleanValue.substring(1, cleanValue.length - 1);
        }

        if (needsQuotes) {
            // Single-quote-escape the cleaned value (SQL standard: '' → ').
            // Without this, a default of `O'Brien` would re-emit as `'O'Brien'`
            // which closes the literal at the apostrophe and then fails parsing.
            const escaped = cleanValue.replace(/'/g, "''");
            return `'${escaped}'`;
        }
        return cleanValue;
    }

    /**
     * Builds a set of PL/pgSQL components for working with an entity's primary key(s)
     * in cascade operations: variable declarations, SELECT field list, FETCH INTO
     * variable list, and named routine parameter assignments. Used by cascade delete
     * and update-to-NULL generators to construct cursor-based loops.
     */
    buildPrimaryKeyComponents(entity: EntityInfo, prefix?: string): {
        varDeclarations: string;
        selectFields: string;
        fetchInto: string;
        routineParams: string;
    } {
        const varPrefix = prefix || 'v_related_';
        const varDecls: string[] = [];
        const selectFlds: string[] = [];
        const fetchVars: string[] = [];
        const routineParamParts: string[] = [];

        for (const pk of entity.PrimaryKeys) {
            const varName = `${varPrefix}${this.toSnakeCase(pk.CodeName)}`;
            const sqlType = this.mapSQLType(pk.SQLFullType);

            varDecls.push(`${varName} ${sqlType}`);
            selectFlds.push(pgDialect.QuoteIdentifier(pk.Name));
            fetchVars.push(varName);
            // Param NAME must use the canonical flat builder (ParameterRef → `p_<lower>`) so it
            // matches the CRUD routine's declared signature; only the local VARIABLE (v_…) uses
            // snake_case. Using toSnakeCase here produced `p_record_key` for a multi-word PK while
            // the routine declared `p_recordkey`, breaking cascade delete/update-to-NULL on PG.
            routineParamParts.push(`${pgDialect.ParameterRef(pk.CodeName)} := ${varName}`);
        }

        return {
            varDeclarations: varDecls.join(', '),
            selectFields: selectFlds.join(', '),
            fetchInto: fetchVars.join(', '),
            routineParams: routineParamParts.join(', '),
        };
    }

    // ─── METADATA MANAGEMENT: STORED PROCEDURE CALLS ─────────────────

    /** @inheritdoc */
    callRoutineSQL(schema: string, routineName: string, params: string[], paramNames?: string[], discardResult?: boolean): string {
        const qualifiedName = pgDialect.QuoteSchema(schema, routineName);
        let paramList: string;
        if (paramNames && paramNames.length === params.length) {
            paramList = params.map((p, i) => `p_${paramNames[i]} => ${p}`).join(', ');
        } else {
            paramList = params.join(', ');
        }
        if (discardResult) {
            // `SELECT * FROM routine(...)` is not universally valid on PostgreSQL: a function
            // declared `RETURNS SETOF record` — which spDeleteEntityWithCoreDependencies is — is
            // rejected with "a column definition list is required for functions returning record",
            // and a work-performing routine has no column list to supply. PERFORM runs the function
            // and discards whatever it returns, which is exactly what these callers want.
            //
            // Left broken, this fails in a way that points somewhere else entirely: the
            // entity-pruning pass throws per entity, CodeGen logs "Error removing metadata for
            // entity undefined" and continues, and the run reports success having pruned nothing.
            return `DO $$ BEGIN PERFORM ${qualifiedName}(${paramList}); END $$`;
        }
        return `SELECT * FROM ${qualifiedName}(${paramList})`;
    }

    // ─── METADATA MANAGEMENT: CONDITIONAL INSERT ─────────────────────

    /** @inheritdoc */
    conditionalInsertSQL(checkQuery: string, insertSQL: string): string {
        return `DO $$ BEGIN\n   IF NOT EXISTS (${checkQuery}) THEN\n      ${insertSQL};\n   END IF;\nEND $$`;
    }

    /** @inheritdoc */
    wrapInsertWithConflictGuard(_conflictCheckSQL: string): { prefix: string; suffix: string } {
        return { prefix: '', suffix: 'ON CONFLICT DO NOTHING' };
    }

    // ─── METADATA MANAGEMENT: DDL OPERATIONS ─────────────────────────

    /** @inheritdoc */
    addColumnSQL(schema: string, tableName: string, columnName: string, dataType: string, nullable: boolean, defaultExpression?: string): string {
        const table = pgDialect.QuoteSchema(schema, tableName);
        const col = pgDialect.QuoteIdentifier(columnName);
        const nullClause = nullable ? 'NULL' : 'NOT NULL';
        const defaultClause = defaultExpression ? ` DEFAULT ${defaultExpression}` : '';
        return `ALTER TABLE ${table} ADD COLUMN ${col} ${dataType} ${nullClause}${defaultClause}`;
    }

    /** @inheritdoc */
    alterColumnTypeAndNullabilitySQL(schema: string, tableName: string, columnName: string, dataType: string, nullable: boolean): string {
        const table = pgDialect.QuoteSchema(schema, tableName);
        const col = pgDialect.QuoteIdentifier(columnName);
        const nullAction = nullable ? 'DROP NOT NULL' : 'SET NOT NULL';
        return `ALTER TABLE ${table} ALTER COLUMN ${col} TYPE ${dataType}, ALTER COLUMN ${col} ${nullAction}`;
    }

    /** @inheritdoc */
    addDefaultConstraintSQL(schema: string, tableName: string, columnName: string, defaultExpression: string): string {
        const table = pgDialect.QuoteSchema(schema, tableName);
        const col = pgDialect.QuoteIdentifier(columnName);
        // Prepend SET CONSTRAINTS ALL IMMEDIATE so any deferred constraint
        // trigger events queued by earlier INSERTs in the same migration
        // transaction fire NOW, freeing the target table for ALTER. Without
        // this, mid-migration ALTER TABLE on a table that received earlier
        // INSERTs fails with `cannot ALTER TABLE because it has pending
        // trigger events` — codegen interleaves INSERTs (data sync) and
        // ALTER TABLE (default refresh) within a single Skyway-wrapped
        // transaction so the queue must be flushed at the boundary.
        return `SET CONSTRAINTS ALL IMMEDIATE;\nALTER TABLE ${table} ALTER COLUMN ${col} SET DEFAULT ${defaultExpression}`;
    }

    /**
     * Generates a PL/pgSQL `DO $$` block that drops both a named CHECK constraint (if one
     * exists on the column, found via `pg_catalog.pg_constraint`) and the column's default
     * value. Uses dynamic SQL (`EXECUTE format(...)`) to drop the constraint by name,
     * then unconditionally runs `ALTER COLUMN ... DROP DEFAULT`.
     */
    dropDefaultConstraintSQL(schema: string, tableName: string, columnName: string): string {
        const table = pgDialect.QuoteSchema(schema, tableName);
        const col = pgDialect.QuoteIdentifier(columnName);
        // SET CONSTRAINTS ALL IMMEDIATE outside the DO block so it executes
        // first; any deferred trigger events from earlier INSERTs in the
        // same transaction fire NOW, clearing the queue before the ALTER
        // TABLE inside this DO block runs. See addDefaultConstraintSQL for
        // the rationale on why this is needed.
        return `SET CONSTRAINTS ALL IMMEDIATE;
DO $$
DECLARE
   v_constraint_name TEXT;
BEGIN
   SELECT con.conname INTO v_constraint_name
   FROM pg_catalog.pg_constraint con
   JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
   JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
   JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
   WHERE nsp.nspname = '${schema}'
     AND rel.relname = '${tableName}'
     AND att.attname = '${columnName}'
     AND con.contype = 'c';

   IF v_constraint_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', '${schema}', '${tableName}', v_constraint_name);
   END IF;

   -- Also drop any column default
   ALTER TABLE ${table} ALTER COLUMN ${col} DROP DEFAULT;
END $$`;
    }

    /** @inheritdoc */
    dropObjectSQL(objectType: 'VIEW' | 'PROCEDURE' | 'FUNCTION', schema: string, name: string): string {
        // PostgreSQL uses FUNCTION for both procedures and functions in DROP statements
        const typeStr = objectType === 'PROCEDURE' ? 'FUNCTION' : objectType;
        const qualifiedName = pgDialect.QuoteSchema(schema, name);
        const cascade = (objectType === 'PROCEDURE' || objectType === 'FUNCTION') ? ' CASCADE' : '';
        return `DROP ${typeStr} IF EXISTS ${qualifiedName}${cascade}`;
    }

    // ─── METADATA MANAGEMENT: VIEW INTROSPECTION ─────────────────────

    /** @inheritdoc */
    getViewExistsSQL(): string {
        // Query pg_catalog so both regular views ('v') and materialized views ('m') are recognized,
        // matching getViewColumnsSQL() which introspects both relation kinds.
        return `SELECT 1
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = @SchemaName
  AND c.relname = @ViewName
  AND c.relkind IN ('v', 'm')`;
    }

    /** @inheritdoc */
    get ViewColumnsReportNullability(): boolean {
        return false;
    }

    /** @inheritdoc */
    getViewColumnsSQL(schema: string, viewName: string): string {
        const safeSchema = schema.replace(/'/g, "''");
        const safeView = viewName.replace(/'/g, "''");
        // Query pg_catalog using the exact same MJ-canonical Type/Length/Precision/Scale mapping as
        // vwSQLColumnsAndEntityFields so virtual entities keep cross-platform SQL-Server-compatible
        // EntityField metadata (e.g. 'uniqueidentifier' length 16, 'nvarchar', 'datetimeoffset', 'bit')
        // instead of raw PostgreSQL information_schema names ('uuid', 'character varying', etc.).
        // M13: Recursively unwind domain-over-domain chains (typtype = 'd') carrying forward the first
        // non-default typmod down to the root non-domain base type.
        // L3: Decode PostgreSQL's signed 11-bit numeric scale so negative scales (e.g. numeric(3,-2))
        // map to -2 rather than unsigned 2046.
        return `WITH RECURSIVE domain_chain AS (
    SELECT
        t.oid AS orig_oid,
        t.oid AS cur_oid,
        t.typname AS cur_typname,
        t.typtype AS cur_typtype,
        t.typbasetype AS next_oid,
        t.typtypmod AS eff_typmod
    FROM pg_catalog.pg_type t
    UNION ALL
    SELECT
        dc.orig_oid,
        parent.oid AS cur_oid,
        parent.typname AS cur_typname,
        parent.typtype AS cur_typtype,
        parent.typbasetype AS next_oid,
        COALESCE(NULLIF(dc.eff_typmod, -1), parent.typtypmod) AS eff_typmod
    FROM domain_chain dc
    JOIN pg_catalog.pg_type parent ON parent.oid = dc.next_oid
    WHERE dc.cur_typtype = 'd'
      AND dc.next_oid <> 0
),
resolved_types AS (
    SELECT
        orig_oid,
        cur_typname AS base_typname,
        eff_typmod AS domain_typmod
    FROM domain_chain
    WHERE cur_typtype <> 'd' OR next_oid = 0
)
SELECT
    a.attname AS "FieldName",
    CASE rt.base_typname
        WHEN 'varchar'     THEN 'nvarchar'
        WHEN 'text'        THEN 'nvarchar'
        WHEN 'bpchar'      THEN 'nchar'
        WHEN 'char'        THEN 'nchar'
        WHEN 'uuid'        THEN 'uniqueidentifier'
        WHEN 'bool'        THEN 'bit'
        WHEN 'timestamptz' THEN 'datetimeoffset'
        WHEN 'timestamp'   THEN 'datetime'
        WHEN 'int4'        THEN 'int'
        WHEN 'int2'        THEN 'smallint'
        WHEN 'int8'        THEN 'bigint'
        WHEN 'numeric'     THEN 'decimal'
        WHEN 'float8'      THEN 'float'
        WHEN 'float4'      THEN 'real'
        WHEN 'bytea'       THEN 'varbinary'
        WHEN 'jsonb'       THEN 'nvarchar'
        WHEN 'json'        THEN 'nvarchar'
        ELSE rt.base_typname::text
    END AS "Type",
    CASE
        WHEN rt.base_typname IN ('varchar', 'bpchar', 'char') THEN
            CASE WHEN tm.eff_typmod = -1 THEN -1 ELSE (tm.eff_typmod - 4) * 2 END
        WHEN rt.base_typname IN ('text', 'bytea', 'jsonb', 'json') THEN -1
        WHEN rt.base_typname = 'uuid'        THEN 16
        WHEN rt.base_typname = 'bool'        THEN 1
        WHEN rt.base_typname = 'timestamptz' THEN 10
        WHEN rt.base_typname = 'timestamp'   THEN 8
        WHEN rt.base_typname = 'numeric' THEN
            CASE
                WHEN tm.eff_typmod = -1 THEN 17
                WHEN (((tm.eff_typmod - 4) >> 16) & 65535) <= 9  THEN 5
                WHEN (((tm.eff_typmod - 4) >> 16) & 65535) <= 19 THEN 9
                WHEN (((tm.eff_typmod - 4) >> 16) & 65535) <= 28 THEN 13
                ELSE 17
            END
        ELSE a.attlen::integer
    END AS "Length",
    CASE
        WHEN rt.base_typname = 'numeric' AND tm.eff_typmod <> -1 THEN ((tm.eff_typmod - 4) >> 16) & 65535
        WHEN rt.base_typname = 'numeric'     THEN 38
        WHEN rt.base_typname = 'int4'        THEN 10
        WHEN rt.base_typname = 'int2'        THEN 5
        WHEN rt.base_typname = 'int8'        THEN 19
        WHEN rt.base_typname = 'timestamptz' THEN 34
        WHEN rt.base_typname = 'timestamp'   THEN 23
        WHEN rt.base_typname = 'bool'        THEN 1
        WHEN rt.base_typname = 'float8'      THEN 53
        WHEN rt.base_typname = 'float4'      THEN 24
        ELSE 0
    END AS "Precision",
    CASE
        WHEN rt.base_typname = 'numeric' AND tm.eff_typmod <> -1 THEN
            CASE WHEN ((tm.eff_typmod - 4) & 2047) >= 1024
                THEN ((tm.eff_typmod - 4) & 2047) - 2048
                ELSE (tm.eff_typmod - 4) & 2047
            END
        WHEN rt.base_typname = 'timestamptz' THEN 7
        WHEN rt.base_typname = 'timestamp'   THEN 3
        ELSE 0
    END AS "Scale",
    NOT a.attnotnull AS "AllowsNull"
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
JOIN resolved_types rt ON rt.orig_oid = a.atttypid
CROSS JOIN LATERAL (
    SELECT COALESCE(NULLIF(a.atttypmod, -1), rt.domain_typmod) AS eff_typmod
) tm
WHERE n.nspname = '${safeSchema}'
  AND c.relname = '${safeView}'
  AND c.relkind IN ('v', 'm', 'r', 'p', 'f')
ORDER BY a.attnum`;
    }

    // ─── METADATA MANAGEMENT: TYPE SYSTEM ────────────────────────────

    /** @inheritdoc */
    get TimestampType(): string {
        return 'TIMESTAMPTZ';
    }

    /**
     * Compares two PostgreSQL data type strings for equivalence, accounting for common
     * aliases. For example, `'timestamptz'` and `'timestamp with time zone'` are
     * considered equal. Returns `true` if the types match directly or via alias lookup.
     */
    compareDataTypes(reported: string, expected: string): boolean {
        if (reported === expected) return true;
        const aliases: Record<string, string> = {
            'timestamptz': 'timestamp with time zone',
            'timestamp with time zone': 'timestamptz',
        };
        return aliases[reported] === expected;
    }

    // ─── METADATA MANAGEMENT: PLATFORM CONFIGURATION ─────────────────

    /** @inheritdoc */
    getSystemSchemasToExclude(): string[] {
        return ['information_schema', 'pg_catalog', 'pg_toast', 'pg_temp_1', 'pg_toast_temp_1'];
    }

    /**
     * PostgreSQL has no `sp_refreshview`. Generated views are re-issued with
     * `CREATE OR REPLACE` (or the 42P16 capture/DROP CASCADE path) every run, so
     * they do not need a separate refresh step. Layered *outer* views are rebound
     * via {@link generateLayeredOuterRebindSQL}, not this flag.
     */
    get NeedsViewRefresh(): boolean {
        return false;
    }

    /** @inheritdoc */
    generateViewRefreshSQL(_schema: string, _viewName: string): string {
        return '';
    }

    /**
     * Restar `g.*` on the application-owned outer view. Invokes the catalog
     * function shipped by the PG layered-views migration; no-op if the function
     * is not installed yet (bootstrap before that migration).
     */
    override generateLayeredOuterRebindSQL(entity: EntityInfo): string {
        if (!entity.HasLayeredBaseView) {
            return '';
        }
        return this.GenerateAlternateBaseViewRebindSQL(
            entity,
            entity.SchemaName,
            entity.BaseView,
            entity.GeneratedViewName,
        );
    }

    /** @inheritdoc */
    override GenerateAlternateBaseViewRebindSQL(
        _entity: EntityInfo,
        altViewSchema: string,
        altViewName: string,
        innerViewName: string,
    ): string {
        let core = '__mj';
        try {
            core = (MjCoreSchema() || '__mj').replace(/"/g, '""');
        } catch {
            core = '__mj';
        }
        const schema = altViewSchema.replace(/'/g, "''");
        const outer = altViewName.replace(/'/g, "''");
        const inner = innerViewName.replace(/'/g, "''");
        return `SELECT "${core}"."spRebindLayeredOuterView"('${schema}', '${outer}', '${inner}');`;
    }

    /** @inheritdoc */
    override getViewDependenciesSQL(schema: string, viewName: string): string {
        const escapedSchema = EscapeSQLString(schema);
        const escapedView = EscapeSQLString(viewName);
        return `SELECT DISTINCT
    ns.nspname AS "ReferencedSchema",
    cl.relname AS "ReferencedObject",
    cl.relkind AS "ReferencedType"
FROM pg_depend d
JOIN pg_rewrite r ON r.oid = d.objid
JOIN pg_class v ON v.oid = r.ev_class
JOIN pg_namespace vns ON vns.oid = v.relnamespace
JOIN pg_class cl ON cl.oid = d.refobjid
JOIN pg_namespace ns ON ns.oid = cl.relnamespace
WHERE vns.nspname = '${escapedSchema}'
  AND v.relname = '${escapedView}'
  AND cl.oid <> v.oid
  AND cl.relkind IN ('r', 'v', 'm', 'f', 'p')`;
    }

    /**
     * After the inner generated view is current, restar the application-owned
     * outer wrapper so `g.*` re-expands. No-op when the entity is not layered
     * or the outer view does not exist yet (bootstrap pass).
     */
    private async rebindLayeredOuterIfPresent(
        client: PGQueryable,
        entity: EntityInfo,
        willRegenerate?: Set<string>,
    ): Promise<void> {
        if (!entity.HasLayeredBaseView) {
            return;
        }
        await this.rebindOuterViewAgainstInnerIfPresent(
            client,
            entity.SchemaName,
            entity.BaseView,
            entity.SchemaName,
            entity.GeneratedViewName,
            willRegenerate,
        );
    }

    /**
     * Rebinds each registered alternate base view on `entity` in topological
     * `ParentID` order so `SELECT *` / `alias.*` re-expands after the entity's
     * `BaseView` (or parent alternate view) is regenerated. Wrapped per-view in
     * `try/catch` so a single broken alternate view logs a warning without
     * failing the owning entity's view phase.
     */
    private async rebindAlternateBaseViewsIfPresent(
        client: PGQueryable,
        entity: EntityInfo,
        willRegenerate?: Set<string>,
    ): Promise<void> {
        const orderedAltViews = OrderAlternateBaseViewsTopologically(entity.AlternateBaseViews ?? []);
        if (orderedAltViews.length === 0) {
            return;
        }
        const defaultInnerName = this.getBaseViewName(entity);
        for (const altView of orderedAltViews) {
            if (!IsValidSQLIdentifier(altView.EffectiveSchemaName) || !IsValidSQLIdentifier(altView.ViewName)) {
                logError(
                    `[AlternateBaseView] Skipping rebind for alternate view '${altView.Name}' on '${entity.Name}': invalid SQL identifier '${altView.EffectiveSchemaName}.${altView.ViewName}'.`
                );
                continue;
            }
            const parentView = altView.ParentView;
            const innerSchema = parentView ? parentView.EffectiveSchemaName : entity.SchemaName;
            const innerName = parentView ? parentView.ViewName : defaultInnerName;
            try {
                await this.rebindOuterViewAgainstInnerIfPresent(
                    client,
                    altView.EffectiveSchemaName,
                    altView.ViewName,
                    innerSchema,
                    innerName,
                    willRegenerate,
                );
            } catch (e) {
                LogWarning(
                    `   ⚠️  [AlternateBaseView] Failed to rebind alternate view '${altView.Name}' (${altView.EffectiveSchemaName}.${altView.ViewName}) on '${entity.Name}': ${
                        e instanceof Error ? e.message : String(e)
                    }`,
                );
            }
        }
    }

    private async rebindOuterViewAgainstInnerIfPresent(
        client: PGQueryable,
        outerSchema: string,
        outerViewName: string,
        innerSchema: string,
        innerViewName: string,
        willRegenerate?: Set<string>,
    ): Promise<void> {
        const outerSchemaLit = outerSchema.replace(/'/g, "''").replace(/"/g, '""');
        const outerLit = outerViewName.replace(/'/g, "''").replace(/"/g, '""');
        const innerSchemaLit = innerSchema.replace(/'/g, "''").replace(/"/g, '""');
        const innerLit = innerViewName.replace(/'/g, "''").replace(/"/g, '""');
        const existsResult = await client.query(
            `SELECT to_regclass('"${outerSchemaLit}"."${outerLit}"') IS NOT NULL AS present`,
        );
        if (!existsResult.rows?.[0]?.['present']) {
            return;
        }

        const defResult = await client.query(this.getViewDefinitionSQL(outerSchema, outerViewName));
        const viewDefinition = String(defResult.rows?.[0]?.['ViewDefinition'] ?? defResult.rows?.[0]?.['viewdefinition'] ?? '');
        if (!viewDefinition) {
            throw new LayeredOuterRestarError(
                `Could not read pg_get_viewdef for layered outer view ${outerSchema}.${outerViewName}`,
            );
        }

        const colResult = await client.query(
            `SELECT a.attname AS "Name"
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = '${innerSchemaLit}'
               AND c.relname = '${innerLit}'
               AND a.attnum > 0
               AND NOT a.attisdropped
             ORDER BY a.attnum`,
        );
        const innerColumns = (colResult.rows ?? []).map((r) => String(r['Name'] ?? r['name'] ?? ''));
        const restarred = restarLayeredOuterView({
            viewDefinition,
            innerViewName,
            innerColumns,
        });
        const createSQL = buildCreateOrReplaceLayeredOuterViewSQL(outerSchema, outerViewName, restarred);
        await ExecuteWithFallback({
            Client: client,
            schema: outerSchema,
            ViewName: outerViewName,
            CreateOrReplaceSQL: createSQL,
            WillRegenerate: willRegenerate,
        });
    }

    /** @inheritdoc */
    generateIfViewExistsSQL(schema: string, viewName: string, innerSQL: string): string {
        // The outer view of a layered entity does not exist on the bootstrap pass.
        const escaped = innerSQL.replace(/'/g, "''");
        const regclass = `"${schema.replace(/"/g, '""')}"."${viewName.replace(/"/g, '""')}"`.replace(/'/g, "''");
        return `DO $if_view_exists$
BEGIN
  IF to_regclass('${regclass}') IS NOT NULL THEN
    EXECUTE '${escaped}';
  END IF;
END
$if_view_exists$;
`;
    }

    /** @inheritdoc */
    generateViewTestQuerySQL(schema: string, viewName: string): string {
        return `SELECT * FROM ${pgDialect.QuoteSchema(schema, viewName)} LIMIT 1`;
    }

    /**
     * PostgreSQL requires a nullability fix for virtual (computed) fields in views.
     * View columns derived from expressions may report incorrect nullability in
     * `information_schema.columns`, so CodeGen must correct these after view creation.
     */
    get NeedsVirtualFieldNullabilityFix(): boolean {
        return true;
    }

    // ─── METADATA MANAGEMENT: SQL QUOTING ────────────────────────────

    /**
     * Quotes mixed-case identifiers in a SQL string for PostgreSQL compatibility.
     *
     * The tokenizer lives in `@memberjunction/sql-dialect` and is shared with
     * `PostgreSQLDataProvider.autoQuoteIdentifiers`, so codegen-time and runtime SQL are
     * quoted by one implementation rather than two hand-synced copies. See
     * {@link AutoQuotePostgreSQLIdentifiers} for the quoting rule and its rationale.
     *
     * @inheritdoc
     */
    quoteSQLForExecution(sql: string): string {
        return AutoQuotePostgreSQLIdentifiers(sql);
    }

    // ─── METADATA MANAGEMENT: DEFAULT VALUE PARSING ──────────────────

    /**
     * Parses a PostgreSQL column default value by stripping PG-specific type cast syntax
     * (e.g., `'2024-01-01'::timestamp` becomes `'2024-01-01'`). Returns `null` for
     * auto-increment sequences (`nextval(...)`) and for null/undefined input, indicating
     * no meaningful default.
     */
    parseColumnDefaultValue(sqlDefaultValue: string): string | null {
        if (sqlDefaultValue === null || sqlDefaultValue === undefined) {
            return null;
        }

        let sResult = sqlDefaultValue;

        // Strip type casts like '2024-01-01'::timestamp, 'value'::character varying
        const castMatch = sResult.match(/^'(.*)'::.*$/);
        if (castMatch) {
            sResult = castMatch[1];
        }

        // Strip nextval('...') for auto-increment sequences - treated as no default
        if (sResult.match(/^nextval\(/i)) {
            return null;
        }

        return sResult;
    }

    // ─── METADATA MANAGEMENT: COMPLEX SQL GENERATION ─────────────────

    /** @inheritdoc */
    getPendingEntityFieldsSQL(mjCoreSchema: string, entityIDs?: string[], excludeSchemas?: string[]): string {
        const qs = pgDialect.QuoteSchema.bind(pgDialect);
        return this.buildPendingEntityFieldsQuery(mjCoreSchema, qs, entityIDs, excludeSchemas);
    }

    /** @inheritdoc */
    getCheckConstraintsSchemaFilter(_excludeSchemas: string[]): string {
        // PostgreSQL view already handles schema filtering
        return '';
    }

    /** @inheritdoc */
    getEntitiesWithMissingBaseTablesFilter(): string {
        // PostgreSQL query doesn't need this filter
        return '';
    }

    /** @inheritdoc */
    getFixVirtualFieldNullabilitySQL(mjCoreSchema: string, excludeSchemas?: string[]): string {
        const qs = pgDialect.QuoteSchema.bind(pgDialect);
        return this.buildFixVirtualFieldNullabilityUpdateSQL(mjCoreSchema, qs, excludeSchemas);
    }

    /** @inheritdoc */
    getMetadataSupportObjectsSQL(mjCoreSchema: string): string | null {
        return BuildMetadataSupportObjectsSQL(mjCoreSchema);
    }

    // ─── METADATA MANAGEMENT: SQL FILE EXECUTION ─────────────────────

    /**
     * Executes a SQL file against the PostgreSQL database using an in-process `pg` client.
     * Mirrors the SQL Server provider's in-process approach so CodeGen does not depend on
     * the `psql` CLI being installed on the host. Reads connection parameters from
     * environment variables (`PG_HOST`, `PG_PORT`, `PG_DATABASE`, `PG_USERNAME`,
     * `PG_PASSWORD`) with fallback to `configInfo` values.
     */
    async executeSQLFileViaShell(filePath: string): Promise<boolean> {
        const absoluteFilePath = path.resolve(process.cwd(), filePath);
        let sql: string;
        try {
            sql = fs.readFileSync(absoluteFilePath, 'utf-8');
        } catch (e) {
            logError(`[CodeGen] Failed to read SQL file ${absoluteFilePath}: ${e instanceof Error ? e.message : e}`);
            return false;
        }
        if (!sql.trim()) return true;

        // [Large Schema Series] pooled client (was `new pg.Client()` per file) —
        // reuses a physical connection instead of a fresh handshake every call.
        let client: Awaited<ReturnType<typeof this.acquireCodeGenClient>> | undefined;
        try {
            client = await this.acquireCodeGenClient();
            // Postgres executes a multi-statement script in a single query call. A single
            // statement error aborts the rest of the batch server-side (simple query
            // protocol) — so silently converting that to `return true` hid real data loss:
            // CodeGen-generated DROP VIEW CASCADE would succeed, the follow-up CREATE
            // would fail, and the caller would believe everything was fine. Return false
            // on error and log it as an error, not a warning, so the per-entity batching
            // loops can aggregate and (in strict mode) halt the install.
            try {
                await client.query(sql);
                return true;
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                logError(`[CodeGen] SQL execution failed in ${path.basename(absoluteFilePath)}: ${msg.substring(0, 400)}`);
                return false;
            }
        } catch (e) {
            logError(`[CodeGen] Failed to execute SQL file ${absoluteFilePath}: ${e instanceof Error ? e.message : e}`);
            return false;
        } finally {
            if (client) client.release();
        }
    }

    /** @inheritdoc */
    getRoutineNamesBySchemaSQL(schemas: string[]): string {
        if (schemas.length === 0) return '';
        // pg_proc holds every function (PL/pgSQL, SQL, C, etc.). prokind filters:
        //   'f' = normal function, 'p' = procedure, 'a' = aggregate, 'w' = window.
        // CodeGen emits 'f' (CRUD functions, root-ID TVFs, FTS functions) and 'p'
        // is unused on PG today but cheap to include in case we add procedures later.
        const inList = schemas.map(s => `'${s.replace(/'/g, "''")}'`).join(', ');
        return `SELECT n.nspname AS schema_name, p.proname AS routine_name
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.prokind IN ('f', 'p')
  AND n.nspname IN (${inList});`;
    }

    /** @inheritdoc */
    public override GetIndexNamesBySchemaSQL(schemas: string[]): string {
        if (schemas.length === 0) return '';
        const inList = schemas.map(s => `'${s.replace(/'/g, "''")}'`).join(', ');
        return `SELECT n.nspname AS schema_name,
       t.relname AS table_name,
       i.relname AS index_name,
       (ix.indpred IS NOT NULL) AS has_filter,
       (NOT ix.indisready) AS is_disabled,
       false AS is_hypothetical,
       k.ord::int AS key_ordinal,
       a.attname::text AS column_name
FROM pg_index ix
JOIN pg_class i ON i.oid = ix.indexrelid
JOIN pg_class t ON t.oid = ix.indrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
LEFT JOIN LATERAL unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
       ON k.ord <= ix.indnkeyatts
LEFT JOIN pg_attribute a
       ON a.attrelid = ix.indrelid
      AND a.attnum = k.attnum
      AND k.attnum > 0
WHERE ix.indisvalid
  AND n.nspname IN (${inList})
ORDER BY n.nspname, t.relname, i.relname, k.ord;`;
    }

    /**
     * PG-specific base-view regeneration with 42P16 recovery.
     *
     * Runs the provided `CREATE OR REPLACE VIEW` SQL through `executeWithFallback`
     * on a dedicated connection: happy path issues the CREATE OR REPLACE directly,
     * and only on SQLSTATE 42P16 does the capture/drop/recreate/restore dance fire
     * inside a transaction that preserves every dependent view, function, grant,
     * comment, and owner. See `viewFallback.ts` for the contract.
     *
     * `willRegenerate` is passed through so dependents CodeGen is about to rebuild
     * in the same run are skipped at restore time (avoids restoring a stale
     * captured definition against a newly-regenerated target).
     */
    override async regenerateBaseView(
        entity: EntityInfo,
        viewSQL: string,
        willRegenerate?: Set<string>
    ): Promise<void> {
        // [Large Schema Series] pooled client (was `new pg.Client()` per entity).
        const client = await this.acquireCodeGenClient();
        try {
            // PG-only: emit recursive-FK root-ID helpers ahead of the view.
            //
            // PG codegen intentionally uses snake_case scalar
            // `fn_<table>_<field>_get_root_id` rather than the SS baseline's
            // PascalCase table-returning `fn<Table><Field>_GetRootID` — see
            // `getRootIDFunctionName`. The two names CAN'T coexist as the
            // same function (different return type), so codegen owns its
            // own snake_case namespace.
            //
            // Consequence: on a fresh PG database, the snake_case helpers
            // don't exist until codegen has run successfully at least once.
            // The `recompileAllBaseViews` → `regenerateFailedBaseViews`
            // recovery path used to call `generateBaseView` directly with
            // no helper emission, so customer first-run codegen against a
            // managed PG (where only baseline PascalCase functions exist)
            // hit `function fn_ai_agent_run_parent_run_id_get_root_id does
            // not exist` when LATERAL JOINs in the regenerated view body
            // resolved to the snake_case scalar form.
            //
            // SS doesn't have this problem because its codegen-generated
            // helper name matches the baseline name — the baseline always
            // satisfies the LATERAL JOIN. Hence the fix lives here, not
            // in the dialect-agnostic recovery loop.
            const recursiveFKs = entity.Fields.filter(f =>
                f.RelatedEntityID != null && UUIDsEqual(f.RelatedEntityID, entity.ID)
            );
            for (const field of recursiveFKs) {
                const metaSQL = this.generateHierarchyMetaFunction(entity, field);
                if (metaSQL && metaSQL.trim().length > 0) {
                    await client.query(metaSQL);
                }
                const descSQL = this.generateDescendantsFunction(entity, field);
                if (descSQL && descSQL.trim().length > 0) {
                    await client.query(descSQL);
                }
                const ancSQL = this.generateAncestorsFunction(entity, field);
                if (ancSQL && ancSQL.trim().length > 0) {
                    await client.query(ancSQL);
                }
                const fnSQL = this.generateRootIDFunction(entity, field);
                if (fnSQL && fnSQL.trim().length > 0) {
                    await client.query(fnSQL);
                }
            }

            await ExecuteWithFallback({
                Client: client,
                schema: entity.SchemaName,
                ViewName: entity.GeneratedViewName,
                CreateOrReplaceSQL: viewSQL,
                WillRegenerate: willRegenerate,
                // Pass the base table so viewFallback can materialize a stub
                // first if the view body has a self-reference and the view
                // doesn't yet exist (e.g. vwRecordChanges joins to itself for
                // parent lookup; if it was CASCADE-dropped earlier in the
                // same codegen run, CREATE OR REPLACE can't resolve the
                // self-reference until a placeholder exists).
                BaseTableQualified: pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable),
            });
            await this.rebindLayeredOuterIfPresent(client, entity, willRegenerate);
            await this.rebindAlternateBaseViewsIfPresent(client, entity, willRegenerate);
        } finally {
            client.release();
        }
    }

    /**
     * Phased per-entity execution for PG. Runs view → CRUD functions →
     * full-text search → view permissions against the target DB, guaranteeing
     * phase 2 is skipped if phase 1 failed (so we never leave `fn_create_*`
     * functions pointing at a missing or stale view's rowtype).
     *
     * Phase 1 routes through `executeWithFallback` so a 42P16 triggers the
     * capture/drop/recreate/restore flow rather than blowing up. Phase 2 runs
     * each CRUD function's CREATE individually — we do NOT concatenate them
     * because node-pg's simple query protocol would then abort the whole
     * batch on the first failure; running them separately gives a per-routine
     * error signal. Phase 3 installs the full-text objects, whose search
     * Phase 3 installs the full-text objects, whose search function returns
     * the base view's rowtype and so depends on phase 1. Phase 4 creates the
     * entity's foreign-key and soft-PK indexes, one statement at a time;
     * ownership/privilege errors log a warning and continue, while other failed
     * indexes are reported (phase `indexes`) without skipping phase 5, the
     * view-level GRANTs.
     */
    override async executeEntityPhased(opts: {
        entity: EntityInfo;
        tvfSQL: string;
        viewSQL: string;
        crudCreateSQL: string;
        crudUpdateSQL: string;
        crudDeleteSQL: string;
        ftsSQL: string;
        indexStatements?: ReadonlyArray<string>;
        viewPermSQL: string;
        viewProbeSQL?: string | null;
        willRegenerate?: Set<string>;
        OnDependentViewUnrestored?: (schema: string, viewName: string) => void;
    }): Promise<PhasedExecutionResult> {
        // [Large Schema Series] pooled client (was `new pg.Client()` per entity —
        // the per-entity handshake that dominated manageSQLScriptsAndExecution).
        const client = await this.acquireCodeGenClient();
        try {
            // ── Phase 0: root-ID TVFs ────────────────────────────────────
            // The base view references these helper functions; PG rejects
            // CREATE VIEW with `function does not exist` if they aren't
            // installed first. Run as a single batch — these are independent
            // CREATE OR REPLACE FUNCTION statements separated by GO.
            if (opts.tvfSQL && opts.tvfSQL.trim()) {
                try {
                    await client.query(opts.tvfSQL);
                } catch (e) {
                    return {
                        success: false,
                        phase: 'tvf',
                        error: e instanceof Error ? e : new Error(String(e)),
                    };
                }
            }

            // A view holding declared SQL is first run as a zero-row probe; when it fails the
            // view is not touched.
            if (opts.viewProbeSQL) {
                try {
                    await client.query(opts.viewProbeSQL);
                } catch (e) {
                    return { success: false, phase: 'view-probe', error: e instanceof Error ? e : new Error(String(e)) };
                }
            }

            // ── Phase 1: base view (fallback-aware for 42P16) ────────────
            if (opts.viewSQL && opts.viewSQL.trim()) {
                try {
                    await ExecuteWithFallback({
                        Client: client,
                        schema: opts.entity.SchemaName,
                        ViewName: opts.entity.GeneratedViewName,
                        CreateOrReplaceSQL: opts.viewSQL,
                        WillRegenerate: opts.willRegenerate,
                        BaseTableQualified: pgDialect.QuoteSchema(opts.entity.SchemaName, opts.entity.BaseTable),
                        OnDependentViewUnrestored: opts.OnDependentViewUnrestored,
                    });
                    await this.rebindLayeredOuterIfPresent(client, opts.entity, opts.willRegenerate);
                    await this.rebindAlternateBaseViewsIfPresent(client, opts.entity, opts.willRegenerate);
                } catch (e) {
                    return {
                        success: false,
                        phase: 'view',
                        error: e instanceof Error ? e : new Error(String(e)),
                    };
                }
            }

            // ── Phase 2: CRUD functions (skipped if phase 1 failed) ──────
            // Run each CREATE FUNCTION separately so per-function errors
            // don't abort the others via simple-query-protocol semantics.
            for (const crudSQL of [opts.crudCreateSQL, opts.crudUpdateSQL, opts.crudDeleteSQL]) {
                if (!crudSQL || !crudSQL.trim()) continue;
                try {
                    await client.query(crudSQL);
                } catch (e) {
                    return {
                        success: false,
                        phase: 'functions',
                        error: e instanceof Error ? e : new Error(String(e)),
                    };
                }
            }

            // ── Phase 3: full-text search DDL ────────────────────────────
            // The search function is declared `RETURNS SETOF <baseview>`, so it
            // can only be created once phase 1 has put the view in place — and it
            // must be created before the permissions replay, which GRANTs EXECUTE
            // on it. Before this phase existed the generated full-text SQL was
            // written to a file and never executed on PostgreSQL at all.
            if (opts.ftsSQL && opts.ftsSQL.trim()) {
                try {
                    await client.query(opts.ftsSQL);
                } catch (e) {
                    return {
                        success: false,
                        phase: 'fulltext',
                        error: e instanceof Error ? e : new Error(String(e)),
                    };
                }
            }

            // ── Phase 4: indexes ─────────────────────────────────────────
            // CodeGen generated these and wrote them to the index file, but no
            // phase ran them on PostgreSQL, so FK and soft-PK indexes were never
            // created (#5217). Each statement runs on its own so one bad index
            // does not stop the rest. Ownership/privilege errors on tables owned
            // by another role (e.g. Open App installers) warn and continue; other
            // failures are reported without skipping the permissions phase.
            const indexFailure = await this.RunIndexPhase(client, opts.entity, opts.indexStatements ?? []);

            // ── Phase 5: view permissions ────────────────────────────────
            if (opts.viewPermSQL && opts.viewPermSQL.trim()) {
                try {
                    await client.query(opts.viewPermSQL);
                } catch (e) {
                    return {
                        success: false,
                        phase: 'permissions',
                        error: e instanceof Error ? e : new Error(String(e)),
                    };
                }
            }

            if (indexFailure) {
                return { success: false, phase: 'indexes', error: indexFailure };
            }
            return { success: true, phase: null };
        } finally {
            client.release();
        }
    }

    /**
     * Runs the entity's index statements one at a time (`CREATE INDEX IF NOT EXISTS`, so a rerun is
     * a no-op), then reports any index on the entity's table that PostgreSQL marks invalid
     * (`pg_index.indisvalid = false`, left behind by an interrupted build): `IF NOT EXISTS` skips
     * such an index forever, so it needs a manual `REINDEX`.
     *
     * PostgreSQL requires table ownership to run `CREATE INDEX` (even with `IF NOT EXISTS`), so on
     * installer-owned Open App tables a privilege error (`42501` / `must be owner of`) is logged as
     * a warning rather than failing the entity. Returns an error only for non-privilege failures.
     */
    protected async RunIndexPhase(client: PGQueryable, entity: EntityInfo, statements: ReadonlyArray<string>): Promise<Error | null> {
        const runnable = statements.filter(statement => statement.trim().length > 0);
        if (runnable.length === 0) {
            return null;
        }
        const failures: string[] = [];
        for (const statement of runnable) {
            try {
                await client.query(statement);
            } catch (e) {
                const message = e instanceof Error ? e.message : String(e);
                if (this.isIndexPrivilegeError(e, message)) {
                    LogWarning(
                        `Skipped index creation on ${entity.SchemaName}.${entity.BaseTable} due to table ownership/privileges: ${message}`
                    );
                } else {
                    failures.push(message);
                }
            }
        }
        await this.ReportInvalidIndexes(client, entity);
        if (failures.length === 0) {
            return null;
        }
        return new Error(
            `${failures.length} of ${runnable.length} index statement(s) failed on ${entity.SchemaName}.${entity.BaseTable}: ${failures.join('; ')}`
        );
    }

    /** Returns true when a PostgreSQL error indicates insufficient table ownership/privileges (`42501`). */
    private isIndexPrivilegeError(error: unknown, message: string): boolean {
        const pgCode = typeof error === 'object' && error !== null && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined;
        return pgCode === '42501' || /must be owner of|permission denied/i.test(message);
    }

    /** Logs a warning naming each invalid index on the entity's table. Never throws. */
    protected async ReportInvalidIndexes(client: PGQueryable, entity: EntityInfo): Promise<void> {
        try {
            const result = await client.query(
                `SELECT c.relname AS "IndexName"
                   FROM pg_index i
                   JOIN pg_class c ON c.oid = i.indexrelid
                   JOIN pg_class t ON t.oid = i.indrelid
                   JOIN pg_namespace n ON n.oid = t.relnamespace
                  WHERE n.nspname = '${EscapeSQLString(entity.SchemaName)}'
                    AND t.relname = '${EscapeSQLString(entity.BaseTable)}'
                    AND i.indisvalid = false`
            );
            const names = (result.rows ?? []).map(row => String((row as { IndexName?: unknown }).IndexName));
            if (names.length > 0) {
                LogWarning(
                    `Invalid index(es) on ${entity.SchemaName}.${entity.BaseTable}: ${names.join(', ')}. ` +
                    `CREATE INDEX IF NOT EXISTS skips an existing invalid index; run REINDEX INDEX on each to rebuild it.`
                );
            }
        } catch (e) {
            LogWarning(`Could not check for invalid indexes on ${entity.SchemaName}.${entity.BaseTable}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // PRIVATE HELPERS
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * [Large Schema Series] Acquire a POOLED PG client for a per-entity codegen
     * operation, replacing the previous `new pg.Client()` + connect + end that
     * ran once PER ENTITY. On a large-schema run that was ~one full connection
     * handshake per entity (≈2,000 on a 2k-table install) — a dominant cost of
     * the manageSQLScriptsAndExecution phase. The module-cached pool (via
     * {@link PGConnection}) hands back a reused physical connection AND applies
     * the codegen `statement_timeout` GUC that the ad-hoc clients never set.
     *
     * Callers MUST `release()` the returned client in a `finally`. The connection
     * is always transaction-clean at release time: `executeWithFallback` issues
     * its own BEGIN/COMMIT and rolls back internally on error, and the other
     * callers only run autonomous simple-query statements that never open a
     * transaction — so a normal `release()` (not `release(err)`) is correct on
     * every path and no poisoned connection is returned to the pool.
     *
     * Env-var precedence is already resolved into `configInfo` upstream (see
     * CLAUDE.md — PG_* wins on the PostgreSQL platform, resolved once in
     * Config/config.ts), so the pool targets the same host/db the per-entity
     * clients did; the previous `process.env.PG_* ?? configInfo.*` reads here
     * were redundant.
     */
    private async acquireCodeGenClient() {
        const pool = await PGConnection();
        return pool.connect();
    }

    /**
     * Converts a PascalCase or camelCase string to snake_case.
     * Handles consecutive uppercase letters (e.g., "ID" → "id", "HTMLParser" → "html_parser").
     */
    private toSnakeCase(name: string): string {
        return name
            // Insert underscore between a lowercase letter and an uppercase letter
            .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
            // Insert underscore between consecutive uppercase letters followed by a lowercase letter
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
            .toLowerCase()
            .replace(/__+/g, '_');
    }

    /**
     * Maps a SQL Server type string to its PostgreSQL equivalent.
     */
    private mapSQLType(sqlType: string): string {
        const lower = sqlType.toLowerCase().trim();
        if (lower.startsWith('uniqueidentifier')) return 'UUID';
        if (lower.startsWith('nvarchar(max)') || lower.startsWith('varchar(max)')) return 'TEXT';
        if (lower.startsWith('nvarchar') || lower.startsWith('nchar')) return sqlType.replace(/^n/i, '');
        if (lower === 'bit') return 'BOOLEAN';
        if (lower === 'datetime' || lower === 'datetime2') return 'TIMESTAMP';
        if (lower === 'datetimeoffset') return 'TIMESTAMPTZ';
        if (lower === 'money' || lower === 'smallmoney') return 'NUMERIC(19,4)';
        if (lower === 'tinyint') return 'SMALLINT';
        if (lower.startsWith('image') || lower.startsWith('varbinary')) return 'BYTEA';
        if (lower === 'xml') return 'XML';
        if (lower === 'sql_variant') return 'TEXT';
        return sqlType; // Pass through INT, BIGINT, etc.
    }

    /** Gets the base view name for an entity */
    private getBaseViewName(entity: EntityInfo): string {
        return entity.BaseView || `vw_${this.toSnakeCase(entity.CodeName)}`;
    }

    /** Assembles the SELECT parts for a base view */
    private buildBaseViewSelectParts(context: BaseViewGenerationContext, alias: string): string {
        // parentFieldsSelect and rootFieldsSelect have leading commas (e.g. ",\n    Field AS Alias").
        // relatedFieldsSelect does NOT have a leading comma for the first field (starts with "\n    Field...").
        // `alias.*` unless the view leaves out a column of the base table, in which case the others
        // are enumerated instead. See baseTableSelectList / OmittedTableColumns.
        let select = this.baseTableSelectList(
            context.entity,
            alias,
            OmittedTableColumns(context, configInfo?.baseViewExcludedFields ?? []),
            context.extraBaseTableColumns
        );
        if (context.parentFieldsSelect) select += context.parentFieldsSelect;
        if (context.relatedFieldsSelect) select += `,${context.relatedFieldsSelect}`;
        if (context.rootFieldsSelect) select += context.rootFieldsSelect;
        return select;
    }

    /** Assembles the FROM/JOIN parts for a base view */
    private buildBaseViewFromParts(context: BaseViewGenerationContext, entity: EntityInfo, _alias: string): string {
        const joins: string[] = [];
        if (context.parentJoins) joins.push(context.parentJoins);
        if (context.relatedFieldsJoins) joins.push(context.relatedFieldsJoins);
        if (context.rootJoins) joins.push(context.rootJoins);
        return joins.length > 0 ? '\n' + joins.join('\n') : '';
    }

    /**
     * Like formatDefaultValue, but maps SQL Server BIT defaults (0/1) to PG
     * BOOLEAN literals (FALSE/TRUE) when the field type is bit/boolean.
     * COALESCE() in PG is type-strict — passing `COALESCE(boolean_param, 0)`
     * fails with "types boolean and integer cannot be matched".
     */
    private formatBooleanCompatibleDefault(ef: EntityFieldInfo): string {
        const formatted = this.formatDefaultValue(ef.DefaultValue, ef.NeedsQuotes);
        const fieldType = ef.Type.toLowerCase().trim();
        if (fieldType === 'bit' || fieldType === 'boolean' || fieldType === 'bool') {
            const t = formatted.trim().toLowerCase();
            if (t === '0' || t === "'0'") return 'FALSE';
            if (t === '1' || t === "'1'") return 'TRUE';
        }
        return formatted;
    }

    /** Builds a WHERE clause using primary key fields with a parameter prefix */
    private buildPrimaryKeyWhereClause(entity: EntityInfo): string {
        // Param name via the canonical flat builder (ParameterRef → `p_<lower>`), NOT toSnakeCase,
        // so the WHERE matches the CRUD function's declared parameter. A `p_${toSnakeCase}` here
        // emitted `p_record_key` for a multi-word PK while the signature declared `p_recordkey`,
        // so every UPDATE failed on PostgreSQL with `column "p_record_key" does not exist`.
        return entity.PrimaryKeys.map((k: EntityFieldInfo) =>
            `${pgDialect.QuoteIdentifier(k.Name)} = ${pgDialect.ParameterRef(k.CodeName)}`
        ).join(' AND ');
    }

    /** Builds the INSERT strategy for CREATE function based on PK type */
    private buildCreateInsertStrategy(
        entity: EntityInfo,
        firstKey: EntityFieldInfo,
        insertColumns: string,
        insertValues: string
    ): { preInsert: string; returningClause: string; selectClause: string; finalColumns: string; finalValues: string } {
        const viewName = this.getBaseViewName(entity);
        const pkCol = pgDialect.QuoteIdentifier(firstKey.Name);

        const identityKey = entity.PrimaryKeys.find((k: EntityFieldInfo) => k.AutoIncrement);
        if (identityKey) {
            // Identity/serial key. On a composite key such as (TenantID, ID serial) the remaining key
            // columns are caller-supplied: they must be inserted and included in the row lookup. For a
            // single-column identity key callerSuppliedKeys is empty and nothing is added.
            const identityCol = pgDialect.QuoteIdentifier(identityKey.Name);
            const callerSuppliedKeys = entity.PrimaryKeys.filter((k: EntityFieldInfo) => !k.AutoIncrement);
            const keyColumns = callerSuppliedKeys.map((k: EntityFieldInfo) => pgDialect.QuoteIdentifier(k.Name)).join(',\n            ');
            const keyValues = callerSuppliedKeys.map((k: EntityFieldInfo) => pgDialect.ParameterRef(k.CodeName)).join(',\n            ');
            const keyPredicates = callerSuppliedKeys
                .map((k: EntityFieldInfo) => ` AND ${pgDialect.QuoteIdentifier(k.Name)} = ${pgDialect.ParameterRef(k.CodeName)}`)
                .join('');
            const hasNonPkColumns = insertColumns.trim().length > 0;
            return {
                preInsert: '',
                returningClause: `RETURNING ${identityCol} INTO v_new_id`,
                selectClause: this.buildCRUDReturnSelect(entity, viewName, `${identityCol} = v_new_id${keyPredicates}`),
                finalColumns: callerSuppliedKeys.length === 0 ? insertColumns : (hasNonPkColumns ? `${keyColumns},\n            ${insertColumns}` : keyColumns),
                finalValues: callerSuppliedKeys.length === 0 ? insertValues : (hasNonPkColumns ? `${keyValues},\n            ${insertValues}` : keyValues),
            };
        }

        if ((firstKey.Type.toLowerCase().trim() === 'uniqueidentifier' || firstKey.Type.toLowerCase().trim() === 'uuid') && entity.PrimaryKeys.length === 1) {
            const paramName = pgDialect.ParameterRef(firstKey.CodeName);
            const hasNonPkFields = insertColumns.trim().length > 0;
            return {
                preInsert: `v_new_id := COALESCE(${paramName}, gen_random_uuid());\n    `,
                returningClause: '',
                selectClause: this.buildCRUDReturnSelect(entity, viewName, `${pkCol} = v_new_id`),
                // Include the PK column in the INSERT so caller-provided IDs are respected.
                // When there are no non-PK columns, omit the trailing comma.
                finalColumns: hasNonPkFields ? `${pkCol},\n            ${insertColumns}` : pkCol,
                finalValues: hasNonPkFields ? `v_new_id,\n            ${insertValues}` : 'v_new_id',
            };
        }

        // Composite keys or non-auto, non-UUID PKs. #3526: a key column that allows NULL is matched
        // NULL-safely (IS NOT DISTINCT FROM would not use a btree index).
        const selectWhere = entity.PrimaryKeys.map((k: EntityFieldInfo) => {
            const col = pgDialect.QuoteIdentifier(k.Name);
            const param = pgDialect.ParameterRef(k.CodeName);
            return k.AllowsNull ? `(${col} = ${param} OR (${col} IS NULL AND ${param} IS NULL))` : `${col} = ${param}`;
        }).join(' AND ');

        // Composite-PK tables: every PK column has AllowUpdateAPI=0, so generateInsertFieldString
        // filters them all out. Prepend them to finalColumns/finalValues so the INSERT is valid.
        // (The single-PK uniqueidentifier case is already handled above via v_new_id.)
        // When insertColumns is empty (PK-only entities like junction tables), we must not
        // emit a trailing comma after the PK columns.
        let finalColumns = insertColumns;
        let finalValues = insertValues;
        if (entity.PrimaryKeys.length > 1) {
            const pkColumns = entity.PrimaryKeys
                .map((k: EntityFieldInfo) => pgDialect.QuoteIdentifier(k.Name))
                .join(',\n            ');
            const pkValues = entity.PrimaryKeys
                .map((k: EntityFieldInfo) => pgDialect.ParameterRef(k.CodeName))
                .join(',\n            ');
            const hasNonPkColumns = insertColumns.trim().length > 0;
            finalColumns = hasNonPkColumns ? `${pkColumns},\n            ${insertColumns}` : pkColumns;
            finalValues = hasNonPkColumns ? `${pkValues},\n            ${insertValues}` : pkValues;
        }

        return {
            preInsert: '',
            returningClause: '',
            selectClause: this.buildCRUDReturnSelect(entity, viewName, selectWhere),
            finalColumns,
            finalValues,
        };
    }

    /** Builds the DELETE body and return type based on entity delete type */
    private buildDeleteStrategy(entity: EntityInfo, cascadeSQL: string): {
        paramDecl: string;
        deleteBody: string;
        returnType: string;
        returnStatement: string;
    } {
        const paramParts: string[] = [];
        const selectParts: string[] = [];
        const nullParts: string[] = [];

        for (const k of entity.PrimaryKeys) {
            const paramName = pgDialect.ParameterRef(k.CodeName);
            paramParts.push(`${paramName} ${this.mapSQLType(k.SQLFullType)}`);
            selectParts.push(`${paramName} AS ${pgDialect.QuoteIdentifier(k.Name)}`);
            nullParts.push(`NULL::${this.mapSQLType(k.SQLFullType)} AS ${pgDialect.QuoteIdentifier(k.Name)}`);
        }

        const whereClause = entity.PrimaryKeys.map((k: EntityFieldInfo) =>
            `${pgDialect.QuoteIdentifier(k.Name)} = ${pgDialect.ParameterRef(k.CodeName)}`
        ).join(' AND ');

        let deleteBody: string;
        if (entity.DeleteType === 'Hard') {
            const softISADescendants = this.getSoftISADescendantsBottomUp(entity);
            const softDescendantPurgeSQL = softISADescendants.map(desc => {
                return `    -- Mixed IS-A family (Hard parent -> Soft child): purge soft-deleted child row so Hard parent delete wins (#6805)\n    DELETE FROM ${pgDialect.QuoteSchema(desc.SchemaName, desc.BaseTable)}\n    WHERE ${whereClause}\n        AND ${pgDialect.QuoteIdentifier(EntityInfo.DeletedAtFieldName)} IS NOT NULL;\n`;
            }).join('');
            deleteBody = `${softDescendantPurgeSQL}    DELETE FROM ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}\n    WHERE ${whereClause};`;
        } else {
            deleteBody = `    UPDATE ${pgDialect.QuoteSchema(entity.SchemaName, entity.BaseTable)}
    SET ${pgDialect.QuoteIdentifier(EntityInfo.DeletedAtFieldName)} = NOW()
    WHERE ${whereClause}
        AND ${pgDialect.QuoteIdentifier(EntityInfo.DeletedAtFieldName)} IS NULL;`;
        }

        // Return type is a TABLE with PK columns
        const returnCols = entity.PrimaryKeys.map((k: EntityFieldInfo) =>
            `${pgDialect.QuoteIdentifier(k.Name)} ${this.mapSQLType(k.SQLFullType)}`
        ).join(', ');

        const returnStatement = `    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT ${nullParts.join(', ')};
    ELSE
        RETURN QUERY SELECT ${selectParts.join(', ')};
    END IF;`;

        return {
            paramDecl: paramParts.join(',\n    '),
            deleteBody,
            returnType: `TABLE(${returnCols})`,
            returnStatement,
        };
    }

    /** Generates cascade update-to-NULL SQL for nullable FK */
    private generateCascadeUpdateToNull(parentEntity: EntityInfo, relatedEntity: EntityInfo, fkField: EntityFieldInfo): string {
        if (!relatedEntity.AllowUpdateAPI) {
            return `    -- WARNING: Cannot cascade update ${relatedEntity.Name}.${fkField.Name} to NULL - entity does not allow updates`;
        }

        const updateFnName = this.getCRUDRoutineName(relatedEntity, CRUDType.Update);
        const parentKey = this.resolveCascadeParentKeyField(parentEntity, fkField);
        if (!parentKey) {
            const warning = this.unresolvedCascadeKeyComment(parentEntity, relatedEntity, fkField);
            LogWarning(`WARNING in ${this.getCRUDRoutineName(parentEntity, CRUDType.Delete)} generation: ${warning.trim()}`);
            return warning;
        }
        const whereClause = `${pgDialect.QuoteIdentifier(fkField.Name)} = ${pgDialect.ParameterRef(parentKey.CodeName)}`;

        return `    -- Cascade: Set ${relatedEntity.Name}.${fkField.Name} to NULL
    FOR v_rec IN
        SELECT ${relatedEntity.PrimaryKeys.map((pk: EntityFieldInfo) => pgDialect.QuoteIdentifier(pk.Name)).join(', ')}
        FROM ${pgDialect.QuoteSchema(relatedEntity.SchemaName, relatedEntity.BaseTable)}
        WHERE ${whereClause}
    LOOP
        -- Update related record to set FK to NULL
        UPDATE ${pgDialect.QuoteSchema(relatedEntity.SchemaName, relatedEntity.BaseTable)}
        SET ${pgDialect.QuoteIdentifier(fkField.Name)} = NULL
        WHERE ${relatedEntity.PrimaryKeys.map((pk: EntityFieldInfo) => `${pgDialect.QuoteIdentifier(pk.Name)} = v_rec.${pgDialect.QuoteIdentifier(pk.Name)}`).join(' AND ')};
    END LOOP;
`;
    }

    /** Generates cascade cursor-based DELETE SQL for non-nullable FK */
    private generateCascadeCursorDelete(parentEntity: EntityInfo, relatedEntity: EntityInfo, fkField: EntityFieldInfo): string {
        if (!relatedEntity.AllowDeleteAPI) {
            return `    -- WARNING: Cannot cascade delete ${relatedEntity.Name} records - entity does not allow deletes`;
        }

        const deleteFnName = this.getCRUDRoutineName(relatedEntity, CRUDType.Delete);
        const parentKey = this.resolveCascadeParentKeyField(parentEntity, fkField);
        if (!parentKey) {
            const warning = this.unresolvedCascadeKeyComment(parentEntity, relatedEntity, fkField);
            LogWarning(`WARNING in ${this.getCRUDRoutineName(parentEntity, CRUDType.Delete)} generation: ${warning.trim()}`);
            return warning;
        }
        const whereClause = `${pgDialect.QuoteIdentifier(fkField.Name)} = ${pgDialect.ParameterRef(parentKey.CodeName)}`;

        return `    -- Cascade: Delete ${relatedEntity.Name} records via ${fkField.Name}
    FOR v_rec IN
        SELECT ${relatedEntity.PrimaryKeys.map((pk: EntityFieldInfo) => pgDialect.QuoteIdentifier(pk.Name)).join(', ')}
        FROM ${pgDialect.QuoteSchema(relatedEntity.SchemaName, relatedEntity.BaseTable)}
        WHERE ${whereClause}
    LOOP
        PERFORM ${pgDialect.QuoteSchema(relatedEntity.SchemaName, deleteFnName)}(${relatedEntity.PrimaryKeys.map((pk: EntityFieldInfo) => `v_rec.${pgDialect.QuoteIdentifier(pk.Name)}`).join(', ')});
    END LOOP;
`;
    }

    /** Returns true when `roleName` is PostgreSQL's built-in `PUBLIC` pseudo-role (which must never be double-quoted or looked up in `pg_roles`). */
    private isPublicRoleName(roleName: string): boolean {
        return roleName.trim().toLowerCase() === 'public';
    }

    /** Returns true when `(targetSchemaName, targetViewName)` refers to a non-virtual entity's primary base view rather than an alternate base view. */
    private isBaseViewTarget(entity: EntityInfo, targetSchemaName: string, targetViewName: string): boolean {
        return (
            !entity.VirtualEntity &&
            Boolean(entity.BaseTable) &&
            targetSchemaName.toLowerCase() === entity.SchemaName.toLowerCase() &&
            targetViewName.toLowerCase() === this.getBaseViewName(entity).toLowerCase()
        );
    }

    /** Maps a CodeGen CRUD verb to its PostgreSQL base-table DML privilege keyword. */
    private dmlPrivilegeForCRUDType(type: CRUDType): 'INSERT' | 'UPDATE' | 'DELETE' {
        return type === CRUDType.Create ? 'INSERT' : type === CRUDType.Update ? 'UPDATE' : 'DELETE';
    }

    /**
     * Renders indented `IF EXISTS (... pg_roles ...) THEN EXECUTE '...'; END IF;` guards grouped
     * by exact PostgreSQL role name (quoted identifiers in `pg_roles.rolname` are case-sensitive)
     * so clusters missing/renaming any `cdp_*` or custom role never fail `42704`.
     */
    private renderRoleGuardedStatementsBody(
        statements: ReadonlyArray<{ role: string; sql: string }>,
        indent: string = '    ',
    ): string {
        const grouped = new Map<string, string[]>();
        for (const { role, sql } of statements) {
            let sqls = grouped.get(role);
            if (!sqls) {
                sqls = [];
                grouped.set(role, sqls);
            }
            sqls.push(sql);
        }
        return Array.from(grouped.entries())
            .map(([role, sqls]) => {
                const roleLit = role.replace(/'/g, "''");
                const execLines = sqls.map((s) => `${indent}    EXECUTE '${s.replace(/'/g, "''")}';`);
                return `${indent}IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${roleLit}') THEN\n${execLines.join('\n')}\n${indent}END IF;`;
            })
            .join('\n');
    }

    /**
     * Wraps per-role `REVOKE` or `GRANT` statements in a PL/pgSQL `DO $$` `pg_catalog.pg_roles`
     * existence guard so clusters that omitted or renamed default `cdp_*` (or custom) roles never
     * fail with `role "..." does not exist`.
     */
    private emitRoleGuardedStatements(statements: ReadonlyArray<{ role: string; sql: string }>): string {
        if (statements.length === 0) {
            return '';
        }
        return `DO $$\nBEGIN\n${this.renderRoleGuardedStatementsBody(statements, '    ')}\nEND $$;`;
    }

    /**
     * Returns the exact base-table columns read (via `WHERE`, `RETURNING`, `CASE ... ELSE`, or
     * `datestamps_only` return `SELECT`) by a PostgreSQL `SECURITY INVOKER` CRUD routine so
     * column-level `GRANT SELECT (<cols>)` lets authorized write roles execute `spCreate*`/
     * `spUpdate*`/`spDelete*` on owner-rights views without granting table-wide `SELECT *`.
     */
    private getCRUDSelectColumns(entity: EntityInfo, type: CRUDType): string[] {
        const cols = new Set<string>();
        for (const pk of entity.PrimaryKeys) {
            cols.add(pk.Name);
        }
        const isCreateOrUpdateDatestamps =
            (type === CRUDType.Create && IsDatestampsOnlyReturnMode(entity.SaveReturnMode, true)) ||
            (type === CRUDType.Update && IsDatestampsOnlyReturnMode(entity.SaveReturnMode, false));
        if (isCreateOrUpdateDatestamps) {
            for (const f of entity.DatestampReturnFields) {
                cols.add(f.Name);
            }
        }
        if (type === CRUDType.Update) {
            // Both typed-arg (COALESCE(p_col, "Col")) and JSON-arg (CASE WHEN p_data ? 'Col' THEN ... ELSE "Col" END)
            // read every updatable non-PK column on the RHS of SET, so PostgreSQL requires column-level SELECT on each.
            for (const f of entity.Fields) {
                if (
                    !f.IsPrimaryKey &&
                    !f.IsVirtual &&
                    !f.IsComputed &&
                    f.AllowUpdateAPI &&
                    !f.AutoIncrement &&
                    !f.IsSpecialDateField &&
                    !f.IsSpecialUserAuditField
                ) {
                    cols.add(f.Name);
                }
            }
        }
        if (type === CRUDType.Delete && entity.DeleteType !== 'Hard') {
            cols.add(EntityInfo.DeletedAtFieldName);
        }
        return Array.from(cols);
    }

    /**
     * Builds narrow column-level `GRANT SELECT (<cols>) ON TABLE` statements for any role in `roles`
     * that holds an enabled CRUD write permission (`AllowCreateAPI`/`AllowUpdateAPI`/`AllowDeleteAPI`),
     * so table-level `REVOKE SELECT ON TABLE` (on owner-rights views or `CanRead=false` roles) never
     * breaks `SECURITY INVOKER` CRUD `WHERE`/`RETURNING` predicates regardless of view vs CRUD regen order.
     */
    private collectRoleCRUDSelectGrants(
        entity: EntityInfo,
        roles: readonly string[],
        quotedTable: string,
    ): Array<{ role: string; sql: string }> {
        if (roles.length === 0) {
            return [];
        }
        const ops: Array<{ type: CRUDType; allowedLower: Set<string>; cols: string[] }> = [];
        const registerOp = (type: CRUDType, enabled: boolean, predicate: (ep: EntityPermissionInfo) => boolean): void => {
            if (!enabled) {
                return;
            }
            const cols = this.getCRUDSelectColumns(entity, type);
            if (cols.length === 0) {
                return;
            }
            const allowedLower = new Set(
                this.partitionRolesByPermission(entity, predicate).allowedRoles.map((r) => r.toLowerCase()),
            );
            if (allowedLower.size > 0) {
                ops.push({ type, allowedLower, cols });
            }
        };
        registerOp(CRUDType.Create, Boolean(entity.AllowCreateAPI), (ep) => Boolean(ep.CanCreate));
        registerOp(CRUDType.Update, Boolean(entity.AllowUpdateAPI), (ep) => Boolean(ep.CanUpdate));
        registerOp(CRUDType.Delete, Boolean(entity.AllowDeleteAPI), (ep) => Boolean(ep.CanDelete));
        if (ops.length === 0) {
            return [];
        }

        const grants: Array<{ role: string; sql: string }> = [];
        for (const role of roles) {
            const lower = role.toLowerCase();
            const unionCols = new Set<string>();
            for (const op of ops) {
                if (op.allowedLower.has(lower)) {
                    for (const col of op.cols) {
                        unionCols.add(col);
                    }
                }
            }
            if (unionCols.size > 0) {
                const colList = Array.from(unionCols).map((c) => pgDialect.QuoteIdentifier(c)).join(', ');
                grants.push({
                    role,
                    sql: `GRANT SELECT (${colList}) ON TABLE ${quotedTable} TO ${pgDialect.QuoteIdentifier(role)}`,
                });
            }
        }
        return grants;
    }

    /**
     * Emits base-table `GRANT SELECT ON TABLE` guarded by BOTH `security_invoker = true` on the
     * target view (`pg_class.reloptions`) and `pg_catalog.pg_roles` role existence, ensuring
     * owner-rights views never leak direct table read (bypassing soft-delete filters) to custom roles.
     * In the `ELSE` branch (view does not carry `security_invoker = true`, including after a view
     * later drops `security_invoker`), revokes table-level `SELECT` from allowed custom (non-`cdp_*`)
     * roles while (a) re-granting only narrow column-level `SELECT (<cols>)` required by enabled
     * `SECURITY INVOKER` CRUD routines and (b) preserving `cdp_*` default base-table `SELECT`.
     */
    private emitSecurityInvokerTableGrants(
        entity: EntityInfo,
        targetSchemaName: string,
        targetViewName: string,
        quotedTable: string,
        allowedRoles: readonly string[],
    ): string {
        if (allowedRoles.length === 0) {
            return '';
        }
        const schemaLit = targetSchemaName.replace(/'/g, "''");
        const viewLit = targetViewName.replace(/'/g, "''");
        const grantBody = this.renderRoleGuardedStatementsBody(
            allowedRoles.map((role) => ({
                role,
                sql: `GRANT SELECT ON TABLE ${quotedTable} TO ${pgDialect.QuoteIdentifier(role)}`,
            })),
            '        ',
        );
        const defaultRoleSet = new Set(DEFAULT_PRIVILEGED_PG_ROLES);
        const customAllowedRoles = allowedRoles.filter((role) => !defaultRoleSet.has(role));
        const elseBranch = customAllowedRoles.length > 0
            ? `\n    ELSE\n${this.renderRoleGuardedStatementsBody(
                [
                    ...customAllowedRoles.map((role) => ({
                        role,
                        sql: `REVOKE SELECT ON TABLE ${quotedTable} FROM ${pgDialect.QuoteIdentifier(role)}`,
                    })),
                    ...this.collectRoleCRUDSelectGrants(entity, customAllowedRoles, quotedTable),
                ],
                '        ',
            )}`
            : '';
        return `DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '${schemaLit}'
          AND vc.relname = '${viewLit}'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
${grantBody}${elseBranch}
    END IF;
END $$;`;
    }

    /**
     * Emits a `pg_proc` + `pg_roles`-guarded `REVOKE EXECUTE ON ROUTINE` block for `PUBLIC` and
     * all `disallowedRoles`, handling overloaded signatures (`oid::regprocedure`), custom
     * `PROCEDURE`s (`prokind IN ('f', 'p')`), absent routines, and missing roles without erroring.
     */
    private emitRoutineGuardedRevokes(
        schemaName: string,
        routineName: string,
        disallowedRoles: readonly string[],
        dollarTag: string = '$$',
    ): string {
        const schemaLit = schemaName.replace(/'/g, "''");
        const routineLit = routineName.replace(/'/g, "''");
        const roleBranches = disallowedRoles.map((role) => {
            const roleLit = role.replace(/'/g, "''");
            return `        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${roleLit}') THEN\n            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, '${roleLit}');\n        END IF;`;
        });
        return [
            `DO ${dollarTag}`,
            `DECLARE`,
            `    r RECORD;`,
            `BEGIN`,
            `    FOR r IN`,
            `        SELECT p.oid::regprocedure AS sig`,
            `        FROM pg_catalog.pg_proc p`,
            `        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace`,
            `        WHERE n.nspname = '${schemaLit}'`,
            `          AND p.proname = '${routineLit}'`,
            `          AND p.prokind IN ('f', 'p')`,
            `    LOOP`,
            `        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);`,
            ...roleBranches,
            `    END LOOP;`,
            `END ${dollarTag};`,
        ].join('\n');
    }

    /**
     * Partitions database roles into `allowedRoles` and `disallowedRoles` for a single operation.
     * Includes `DEFAULT_PRIVILEGED_PG_ROLES` (`cdp_UI`, `cdp_Developer`, `cdp_Integration`) so any
     * default-privileged role omitted from or lacking `EntityPermission` is explicitly revoked.
     */
    private partitionRolesByPermission(
        entity: EntityInfo,
        hasPermission: (ep: EntityPermissionInfo) => boolean,
    ): { allowedRoles: string[]; disallowedRoles: string[] } {
        const allowSet = new Map<string, string>();
        const denySet = new Set<string>();
        const seenPermissionRoles = new Map<string, string>();

        for (const ep of entity.Permissions) {
            const roleName = (ep.RoleSQLName ?? '').trim();
            if (roleName.length === 0) {
                this.logAppTierOnlyRoleSkip(ep.Role);
                continue;
            }
            if (this.isPublicRoleName(roleName)) {
                continue;
            }
            const lower = roleName.toLowerCase();
            if (!seenPermissionRoles.has(lower)) {
                seenPermissionRoles.set(lower, roleName);
            }
            if (ep.IsDeny) {
                if (hasPermission(ep)) {
                    denySet.add(lower);
                }
            } else if (hasPermission(ep) && !allowSet.has(lower)) {
                allowSet.set(lower, roleName);
            }
        }

        const allowedRoles: string[] = [];
        for (const [lower, roleName] of allowSet.entries()) {
            if (!denySet.has(lower)) {
                allowedRoles.push(roleName);
            }
        }

        const allowedLower = new Set(allowedRoles.map((r) => r.toLowerCase()));
        const disallowedMap = new Map<string, string>();
        for (const stdRole of DEFAULT_PRIVILEGED_PG_ROLES) {
            const lower = stdRole.toLowerCase();
            if (!allowedLower.has(lower)) {
                disallowedMap.set(lower, stdRole);
            }
        }
        for (const [lower, roleName] of seenPermissionRoles.entries()) {
            if (!allowedLower.has(lower) && !disallowedMap.has(lower)) {
                disallowedMap.set(lower, roleName);
            }
        }
        return {
            allowedRoles,
            disallowedRoles: Array.from(disallowedMap.values()),
        };
    }

    /** Merges two lists of SQL role names case-insensitively while preserving order and excluding `PUBLIC`. */
    private mergeRoleNames(primary: readonly string[], secondary: readonly string[]): string[] {
        const merged = new Map<string, string>();
        for (const role of [...primary, ...secondary]) {
            const trimmed = role.trim();
            if (trimmed.length === 0 || this.isPublicRoleName(trimmed)) continue;
            const lower = trimmed.toLowerCase();
            if (!merged.has(lower)) {
                merged.set(lower, trimmed);
            }
        }
        return Array.from(merged.values());
    }

    /** Collects trimmed, case-insensitively deduplicated role SQL names from permissions, excluding `PUBLIC`. */
    private collectPermissionRoles(permissions: EntityPermissionInfo[]): string[] {
        const roles = new Map<string, string>();
        for (const ep of permissions) {
            const trimmed = (ep.RoleSQLName ?? '').trim();
            if (trimmed.length === 0) {
                this.logAppTierOnlyRoleSkip(ep.Role);
                continue;
            }
            if (this.isPublicRoleName(trimmed)) {
                continue;
            }
            const lower = trimmed.toLowerCase();
            if (!roles.has(lower)) {
                roles.set(lower, trimmed);
            }
        }
        return Array.from(roles.values());
    }

    /**
     * B3: roles with a blank `SQLName` are app-tier-only BY DESIGN (decision D3a) — the grant
     * emitters skip them, and this makes the skip visible: one INFO line per role per run.
     * (PostgreSQL additionally emits NO field-security DENYs at all, per decision D2 — PG has
     * no DENY primitive, so MJ's Deny-wins semantics cannot be expressed in its DB tier.)
     */
    private _appTierOnlyRolesLogged = new Set<string>();
    private logAppTierOnlyRoleSkip(roleName: string | null | undefined): void {
        const name = (roleName ?? '').trim();
        if (!name || this._appTierOnlyRolesLogged.has(name)) return;
        this._appTierOnlyRolesLogged.add(name);
        logStatus(`   ℹ️  Role '${name}' is app-tier-only (no SQLName); no DB grants emitted.`);
    }

    // ─── DATABASE INTROSPECTION ──────────────────────────────────────────

    /** @inheritdoc */
    getViewDefinitionSQL(schema: string, viewName: string): string {
        return `SELECT pg_get_viewdef('"${schema}"."${viewName}"'::regclass, true) AS "ViewDefinition"`;
    }

    /**
     * Generates a query against `pg_index`, `pg_class`, and `pg_namespace` to retrieve
     * the index name for a table's primary key constraint. Used by CodeGen to reference
     * the PK index in full-text search and other operations.
     */
    getPrimaryKeyIndexNameSQL(schema: string, tableName: string): string {
        return `SELECT
        i.relname AS "IndexName"
    FROM
        pg_index ix
    INNER JOIN
        pg_class t ON t.oid = ix.indrelid
    INNER JOIN
        pg_class i ON i.oid = ix.indexrelid
    INNER JOIN
        pg_namespace n ON n.oid = t.relnamespace
    WHERE
        ix.indisprimary = true
        AND t.relname = '${tableName}'
        AND n.nspname = '${schema}'`;
    }

    /**
     * Generates a query against `pg_index`, `pg_class`, `pg_namespace`, and `pg_attribute`
     * to check whether a column participates in a multi-column unique constraint. Returns
     * rows only when the unique index contains more than one column and includes the
     * specified column.
     */
    getCompositeUniqueConstraintCheckSQL(schema: string, tableName: string, columnName: string): string {
        return `SELECT ix.indexrelid AS index_id
    FROM pg_index ix
    INNER JOIN pg_class t ON t.oid = ix.indrelid
    INNER JOIN pg_namespace n ON n.oid = t.relnamespace
    INNER JOIN pg_class i ON i.oid = ix.indexrelid
    WHERE ix.indisunique = true
      AND ix.indisprimary = false
      AND n.nspname = '${schema}'
      AND t.relname = '${tableName}'
      AND EXISTS (
          SELECT 1
          FROM pg_attribute a
          WHERE a.attrelid = t.oid
            AND a.attnum = ANY(ix.indkey)
            AND a.attname = '${columnName}'
      )
      AND array_length(ix.indkey, 1) > 1`;
    }

    /**
     * @inheritdoc
     * `indkey` lists the key columns first, then the INCLUDE columns; `indnkeyatts` is how many are keys.
     */
    public override GetUniqueIndexMembershipSQL(schema: string, tableName: string, columnName: string): string | null {
        return `SELECT
        NOT EXISTS (
            SELECT 1 FROM generate_series(0, ix.indnkeyatts - 1) AS k(pos)
            WHERE ix.indkey[k.pos] = a.attnum
        ) AS "IsIncludedColumn",
        ix.indnkeyatts AS "KeyColumnCount"
    FROM pg_catalog.pg_index ix
    INNER JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid
    INNER JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    INNER JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
    WHERE ix.indisunique
      AND NOT ix.indisprimary
      AND n.nspname = '${EscapeSQLString(schema)}'
      AND t.relname = '${EscapeSQLString(tableName)}'
      AND a.attname = '${EscapeSQLString(columnName)}'`;
    }

    /** @inheritdoc */
    getForeignKeyIndexExistsSQL(schema: string, tableName: string, indexName: string): string {
        return `SELECT 1
    FROM pg_indexes
    WHERE schemaname = '${schema}'
      AND tablename = '${tableName}'
      AND indexname = '${indexName}'`;
    }

    // ─── COMPLEX SQL GENERATION HELPERS ──────────────────────────────

    /**
     * Builds the full pending entity fields query for PostgreSQL.
     * Uses CTEs for FK, PK, and UK caches, then joins against entity metadata
     * to find fields that exist in the database but not in MJ metadata.
     */
    private buildPendingEntityFieldsQuery(
        schema: string,
        qs: (schema: string, name: string) => string,
        entityIDs?: string[],
        excludeSchemas?: string[]
    ): string {
        // PG uses lowercase UUIDs; entity IDs from the metadata cache are already
        // normalized so direct string interpolation is safe (internal IDs, not user input).
        const scopeFilter = entityIDs && entityIDs.length > 0
            ? `AND sf."EntityID" IN (${entityIDs.map(id => `'${id}'`).join(',')})`
            : '';
        // H13/M9: Match excludeSchemas case-insensitively and honor `%` wildcards (with literal `_` escaped)
        // via the shared schema exclusion predicate builder.
        const schemaFilter = BuildExcludeSchemasSQLPredicate('e."SchemaName"', excludeSchemas, true).trimStart();
        return `
WITH fk_all AS (
   SELECT "column", "table", "schema_name", "referenced_table", "referenced_column", "referenced_schema",
          COUNT(*) OVER (PARTITION BY "FK_NAME", "schema_name", "table") AS "ComponentCount"
   FROM ${qs(schema, 'vwForeignKeys')}
),
-- "KeyColumnCount": a column of a composite primary key is not unique on its own (#4536)
pk_cache AS (
   SELECT "TableName", "ColumnName", "SchemaName",
          COUNT(*) OVER (PARTITION BY "SchemaName", "TableName") AS "KeyColumnCount"
   FROM ${qs(schema, 'vwTablePrimaryKeys')}
),
-- Only columns that are, alone, the key of a non-partial unique index or constraint (#4536).
-- Composite unique keys are recorded as key sets in EntityUniqueKey, not on their columns.
uk_cache AS (
   SELECT DISTINCT "TableName", "ColumnName", "SchemaName"
   FROM ${qs(schema, 'vwTableUniqueKeys')}
   WHERE "KeyColumnCount" = 1
     AND NOT "IsFiltered"
),
-- A column of a multi-column foreign key is a usable single-column reference only when the column
-- it references is unique on its own. Joined alone, any other component matches many referenced
-- rows and the base view's label join multiplies rows, so it gets no related entity.
fk_cache AS (
   SELECT fk.*
   FROM fk_all fk
   WHERE fk."ComponentCount" = 1
      OR EXISTS (
            SELECT 1 FROM pk_cache pk
            WHERE pk."SchemaName" = fk."referenced_schema" AND pk."TableName" = fk."referenced_table"
              AND pk."ColumnName" = fk."referenced_column" AND pk."KeyColumnCount" = 1
         )
      OR EXISTS (
            SELECT 1 FROM uk_cache uk
            WHERE uk."SchemaName" = fk."referenced_schema" AND uk."TableName" = fk."referenced_table"
              AND uk."ColumnName" = fk."referenced_column"
         )
),
max_sequences AS (
   SELECT
      "EntityID",
      COALESCE(MAX("Sequence"), 0) AS "MaxSequence"
   FROM
      ${qs(schema, 'EntityField')}
   GROUP BY
      "EntityID"
),
numbered_rows AS (
   SELECT
      sf."EntityID",
      COALESCE(ms."MaxSequence", 0) + 100000 + sf."Sequence" AS "Sequence",
      -- The RAW schema ordinal. The INSERT emitter uses it for DefaultInView only; the emitted
      -- Sequence is an apply-time MAX()+1 subquery. (Sequence above is only this query's ORDER BY
      -- key — never inserted — and the renumber pass overwrites every row from the schema.)
      sf."Sequence" AS "SourceOrdinal",
      sf."FieldName",
      sf."Description",
      sf."Type",
      sf."Length",
      sf."Precision",
      sf."Scale",
      sf."AllowsNull",
      sf."DefaultValue",
      sf."AutoIncrement",
      ${this.buildAllowUpdateAPICase()},
      sf."IsVirtual",
      sf."IsComputed",
      e."RelationshipDefaultDisplayType",
      e."Name" AS "EntityName",
      re."ID" AS "RelatedEntityID",
      fk."referenced_column" AS "RelatedEntityFieldName",
      CASE WHEN sf."FieldName" = 'Name' THEN TRUE ELSE FALSE END AS "IsNameField",
      CASE WHEN pk."ColumnName" IS NOT NULL THEN TRUE ELSE FALSE END AS "IsPrimaryKey",
      CASE
            WHEN pk."ColumnName" IS NOT NULL AND pk."KeyColumnCount" = 1 THEN TRUE
            WHEN uk."ColumnName" IS NOT NULL THEN TRUE
            ELSE FALSE
      END AS "IsUnique",
      ROW_NUMBER() OVER (PARTITION BY sf."EntityID", sf."FieldName" ORDER BY (SELECT NULL)) AS rn
   FROM
      ${qs(schema, 'vwSQLColumnsAndEntityFields')} sf
   LEFT OUTER JOIN
      max_sequences ms ON sf."EntityID" = ms."EntityID"
   LEFT OUTER JOIN
      ${qs(schema, 'Entity')} e ON sf."EntityID" = e."ID"
   LEFT OUTER JOIN
      fk_cache fk ON sf."FieldName" = fk."column" AND e."BaseTable" = fk."table" AND e."SchemaName" = fk."schema_name"
   LEFT OUTER JOIN
      ${qs(schema, 'Entity')} re ON re."BaseTable" = fk."referenced_table" AND re."SchemaName" = fk."referenced_schema"
   LEFT OUTER JOIN
      pk_cache pk ON e."BaseTable" = pk."TableName" AND sf."FieldName" = pk."ColumnName" AND e."SchemaName" = pk."SchemaName"
   LEFT OUTER JOIN
      uk_cache uk ON e."BaseTable" = uk."TableName" AND sf."FieldName" = uk."ColumnName" AND e."SchemaName" = uk."SchemaName"
   WHERE
      "EntityFieldID" IS NULL
      ${scopeFilter}
      ${schemaFilter}
)
SELECT *
FROM numbered_rows
WHERE rn = 1
ORDER BY "EntityID", "Sequence";
`;
    }

    /**
     * Builds the CASE expression for AllowUpdateAPI in the pending entity fields query.
     */
    private buildAllowUpdateAPICase(): string {
        // sf is the schema view (vwSQLColumnsAndEntityFields), whose "IsVirtual"
        // is an INTEGER 1/0 (not the EntityField table's BOOLEAN). Compare with
        // <> 0, not `= true`, or PG raises `operator does not exist: integer = boolean`.
        return `CASE WHEN sf."IsVirtual" <> 0 OR sf."IsComputed" <> 0 THEN FALSE
           WHEN sf."FieldName" = '${EntityInfo.CreatedAtFieldName}' THEN FALSE
           WHEN sf."FieldName" = '${EntityInfo.UpdatedAtFieldName}' THEN FALSE
           WHEN sf."FieldName" = '${EntityInfo.DeletedAtFieldName}' THEN FALSE
           WHEN sf."FieldName" = '${EntityInfo.CreatedByUserIDFieldName}' THEN FALSE
           WHEN sf."FieldName" = '${EntityInfo.UpdatedByUserIDFieldName}' THEN FALSE
           WHEN pk."ColumnName" IS NOT NULL THEN FALSE
           ELSE TRUE
      END AS "AllowUpdateAPI"`;
    }

    /**
     * Builds the UPDATE SQL to fix virtual field nullability.
     * Updates AllowsNull for virtual fields based on the FK column's nullability. The field of a
     * declared column takes it from the view, whatever the column is named.
     */
    private buildFixVirtualFieldNullabilityUpdateSQL(
        mjCoreSchema: string,
        qs: (schema: string, name: string) => string,
        excludeSchemas?: string[]
    ): string {
        const excludePredicate = BuildExcludeSchemasSQLPredicate('e."SchemaName"', excludeSchemas, true);
        const schemaFilter = excludePredicate
            ? `\n  AND EXISTS (SELECT 1 FROM ${qs(mjCoreSchema, 'Entity')} e WHERE e."ID" = vf."EntityID"${excludePredicate})`
            : '';
        return `
UPDATE ${qs(mjCoreSchema, 'EntityField')} vf
SET "AllowsNull" = fk."AllowsNull"
FROM ${qs(mjCoreSchema, 'EntityField')} fk
WHERE vf."IsVirtual" = true
  AND fk."IsVirtual" = false
  AND vf."EntityID" = fk."EntityID"
  AND COALESCE(vf."Configuration", '') NOT LIKE '%"Declaration"%'
  AND fk."RelatedEntityID" IS NOT NULL
  AND (
     (LENGTH(fk."Name") > 2
      AND LOWER(vf."Name") = LOWER(LEFT(fk."Name", LENGTH(fk."Name") - 2)))
     OR
     (LENGTH(fk."Name") > 2
      AND LOWER(vf."Name") = LOWER(LEFT(fk."Name", LENGTH(fk."Name") - 2) || '_Virtual'))
     OR
     (fk."RelatedEntityNameFieldMap" IS NOT NULL
      AND fk."RelatedEntityNameFieldMap" != ''
      AND LOWER(vf."Name") = LOWER(fk."RelatedEntityNameFieldMap"))
  )
  AND vf."AllowsNull" != fk."AllowsNull"${schemaFilter};
`;
    }

}

/** PostgreSQL's identifier limit (NAMEDATALEN - 1). Longer names are silently truncated. */
export const PG_MAX_IDENTIFIER_LENGTH = 63;

/**
 * `prefix + suffix` when it fits PostgreSQL's 63-character identifier limit; otherwise the suffix is
 * kept whole and the prefix's tail is replaced with `_` plus the first 8 hex characters of a SHA-256
 * of the full name. PostgreSQL truncates a longer name silently, so `fn_<long table>_<field>_get_descendants`
 * and `..._get_ancestors` could truncate to the same name and overwrite each other (#5541). The hash
 * keeps each fitted name distinct and stable across runs; a name that already fits is unchanged.
 */
export function FitPGIdentifier(prefix: string, suffix: string): string {
    const full = `${prefix}${suffix}`;
    if (full.length <= PG_MAX_IDENTIFIER_LENGTH) {
        return full;
    }
    const hash = createHash('sha256').update(full).digest('hex').substring(0, 8);
    const keep = Math.max(0, PG_MAX_IDENTIFIER_LENGTH - suffix.length - hash.length - 1);
    return `${prefix.substring(0, keep)}_${hash}${suffix}`;
}
