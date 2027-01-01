import pg from 'pg';
import {
    DatabasePlatform,
    ExecuteSQLOptions,
    UserInfo,
    EntityInfo,
    EntityFieldInfo,
    GetAlwaysHiddenSnapshotFields,
    EntityFieldTSType,
    ProviderType,
    CompositeKey,
    EntityDependency,
    GetRecordDependenciesOptions,
    BaseEntity,
    BaseEntityResult,
    SaveSQLResult,
    DeleteSQLResult,
    LogError,
    TransactionGroupBase,
    IMetadataProvider,
    RunQuerySQLFilterManager,
    RestoreContext,
    CloneContext,
    SyncContext,
    RecordChangeSource,
    RecordChangePayload,
    EntityDeleteOptions,
    EntitySaveOptions,
    GetDiagnosticContext,
    IsDiagnosticCaptureSuppressed,
    RunViewWithCacheCheckParams,
    Metadata,
    LocalCacheManager,
    GetInternalRLSSessionStampSkipMode,
    MarkInternalRLSSessionStampSkip,
    WellKnownUserSource,
    type RLSSessionStamp,
    type RLSStampAttachment,
    type RLSStampScope,
    type RLSStampSQLParts,
    type RLSStatementClassification,
    type RLSTransactionLocalClient,
    type DeclaredQueryRelation,
} from '@memberjunction/core';


import {
    GenericDatabaseProvider,
    ShouldApplyLightweightUserAuditStamp,
    SaveCoercedValue,
    SaveCallBinding,
    SaveSQLFragment,
    SaveReturnContext,
    DescribeStatementFailure,
    SummarizeSqlParameters,
    FormatSqlParameterTypesForError,
    ExecuteSQLBatchOptions,
    NamedQueryParameter,
    RowFilterBoundParameter,
    RecordChangeSnapshotColumnKindOf,
    DoomedTransactionError,
    ExtractRLSRuleHashFromSQL,
    ExtractRLSExprMd5FromSQL,
    ParseDeclaredRelationReferenceRows,
} from '@memberjunction/generic-database-provider';
import type {
    DatabasePoolStats,
    DeclaredRelationReference,
    DeclaredRelationReferenceRow,
    DescribeStatementResult,
    RLSIntrospectionQueryRunner,
    RLSLiveEnforcementState,
    RLSLiveIntrospectionOptions,
} from '@memberjunction/generic-database-provider';
import { WithRLSDigestSearchPath } from './rlsDigestSearchPath.js';
import { BuildPostgreSQLDeclaredRelationReferencesSQL } from './declaredRelationReferenceSQL.js';
import { BuildPostgreSQLRLSCatalogStampSQL, BuildPostgreSQLRLSViewGraphSQL } from './rlsViewGraphSQL.js';
import {
    DescribeCatalogParameters, DescribeWrapperSQL, FieldDescriptionOf, MapPostgreSQLDescribeFields, POSTGRESQL_DESCRIBE_CATALOG_SQL, POSTGRESQL_DESCRIBE_TIMEOUT_MS,
    type PostgreSQLDescribeCatalogRow,
} from './statementDescription.js';
import type { IColocatedVectorHost } from '@memberjunction/ai-vectordb';
import { BytesToBase64, EscapeSQLString, IsByteArray, ScanSQLForScreening, SQLScreeningToken, TryBase64ToBytes } from '@memberjunction/global';
import { PostgreSQLDialect, AutoQuotePostgreSQLIdentifiers } from '@memberjunction/sql-dialect';
import { PGConnectionManager, type PGConnectionConfig } from './pgConnectionManager.js';
import { PGQueryParameterProcessor } from './queryParameterProcessor.js';
import { PostgreSQLProviderConfigData } from './types.js';
import { PostgreSQLTransactionGroup } from './PostgreSQLTransactionGroup.js';
import {
    BuildFoldedPostgreSQLBeginAndStampSQL,
    BuildFoldedPostgreSQLBeginAndUserAuditStampSQL,
    BuildPostgreSQLSessionStampQuery,
    BuildPostgreSQLUserAuditStampQuery,
    IsPostgreSQLNonTransactionalDDL,
} from './rlsSessionStamping.js';

const pgDialect = new PostgreSQLDialect();

/**
 * `pg_class c` / `pg_roles r` predicate for an object the current login owns (directly or through
 * role membership) that row security depends on: a table with RLS enabled or an MJ `pol_rls_*`
 * policy attached, or an MJ view-layer RLS wrapper (a view `X` with a sibling `X_Unfiltered`).
 * The owner of such a table can `ALTER TABLE ... DISABLE / NO FORCE ROW LEVEL SECURITY`, and the
 * owner of a wrapper view can replace it without the filter. Owning unrelated tables or views does
 * not weaken RLS, so it is not reported as an elevated login.
 */
const PG_RLS_PROTECTED_OWNED_OBJECT_PREDICATE = `(r.rolname = current_user OR pg_has_role(current_user, r.rolname, 'MEMBER'))
                      AND (
                          (
                              c.relkind IN ('r', 'p')
                              AND (
                                  c.relrowsecurity
                                  OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid AND p.polname LIKE 'pol_rls_%')
                              )
                          )
                          OR (
                              c.relkind = 'v'
                              AND EXISTS (
                                  SELECT 1 FROM pg_catalog.pg_class u
                                  WHERE u.relnamespace = c.relnamespace
                                    AND u.relkind = 'v'
                                    AND u.relname = c.relname || '_Unfiltered'
                              )
                          )
                      )`;

/**
 * Escape every regex metacharacter in `literal` so it can be interpolated into a
 * `RegExp` and match itself. PostgreSQL identifiers may legally contain `$`, `.`
 * and parentheses; injecting one raw silently changes the pattern's meaning
 * (a `$` becomes an end-anchor and the pattern then matches nothing).
 */
function escapeRegExp(literal: string): string {
    return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Soft ceiling on PostgreSQL CRUD sproc parameter counts. PG's hard
 * `FUNC_MAX_ARGS` is 100 (compiled into the server, not adjustable on managed
 * services). 90 leaves 10 args of headroom so adding a column to an entity
 * near the limit doesn't unexpectedly flip its sproc shape between releases.
 *
 * Single source of truth for both runtime (`PostgreSQLDataProvider.ProcedureParamLimit`)
 * and CodeGen (which doesn't have a live provider instance to query at codegen
 * time). Bumping this value should regenerate sprocs for any entity newly
 * crossing the threshold.
 *
 * Lives in the PG provider package because it's a PG-specific platform
 * constant; consumers in other packages (CodeGenLib's PG provider, the rules
 * module via callers passing it as a `paramLimit` arg) import it from here.
 */
export const POSTGRESQL_PROCEDURE_PARAM_LIMIT = 90;

/**
 * PostgreSQL data provider for MemberJunction.
 *
 * Implements the full DatabaseProviderBase interface using the `pg` driver.
 * Key differences from SQL Server:
 * - Uses LIMIT/OFFSET instead of TOP/OFFSET-FETCH
 * - Uses $1, $2 positional parameters instead of @p0, @p1
 * - Calls functions (SELECT * FROM fn_name()) instead of EXEC sp_name
 * - Boolean columns use true/false instead of 1/0
 * - Identifier quoting uses "double quotes" instead of [brackets]
 */
/**
 * Optional `ChangeContext` and `IntegrationID` columns and their `$n` placeholders for a Record Change
 * insert, or nothing when neither is set. Only clones and sync operations set them, so every other
 * tracked write keeps working on a database whose RecordChange table doesn't have the columns yet.
 */
function changeContextSQL(
    changeContext: string | null | undefined,
    placeholder: number,
    integrationID?: string | null,
): { column: string; value: string; parameters: string[] } {
    let column = '';
    let value = '';
    const parameters: string[] = [];
    let nextPlaceholder = placeholder;
    if (changeContext) {
        column += ', "ChangeContext"';
        value += `, $${nextPlaceholder++}::text`;
        parameters.push(changeContext);
    }
    if (integrationID) {
        column += ', "IntegrationID"';
        value += `, $${nextPlaceholder++}::uuid`;
        parameters.push(integrationID);
    }
    return { column, value, parameters };
}

export class PostgreSQLDataProvider extends GenericDatabaseProvider implements IColocatedVectorHost {
    private static readonly PG_VERSION_MAJOR_DIVISOR = 10000; // PostgreSQL encodes server_version_num as major * 10000 + minor
    private static readonly DEFAULT_PG_PORT = 5432; // Standard PostgreSQL TCP port when PGConnectionConfig.Port is omitted

    /**
     * Per-pool memoized server version probe results (both succeeded version numbers and
     * attempted-but-failed `null` entries) so per-request providers sharing a pool never
     * re-probe or spam `LogError` on repeated `Config()` / `ConfigWithSharedPool()` calls (Finding 180).
     */
    private static readonly _serverVersionByPool = new WeakMap<pg.Pool, { VersionNum: number | null }>();
    /**
     * Per-target (`host:port:database`) memoized server version probe results so independent
     * providers opening pools against the same target also probe and log at most once (Finding 180).
     */
    private static readonly _serverVersionByTarget = new Map<string, { VersionNum: number | null }>();
    /** Deduplicates concurrent initial `SHOW server_version_num` probes on the same pool. */
    private static readonly _inFlightServerVersionByPool = new WeakMap<pg.Pool, Promise<number | null>>();

    private _connectionManager: PGConnectionManager = new PGConnectionManager();
    private _configData: PostgreSQLProviderConfigData | null = null;
    private _schemaName: string = '__mj';
    private _transaction: pg.PoolClient | null = null;
    /** Detected PostgreSQL server_version_num (e.g., 150008, 160004), or null when unprobed or detection failed. */
    private _pgServerVersionNum: number | null = null;

    /** Raw PostgreSQL `server_version_num` detected from the live pool, or `null` if unprobed/unavailable. */
    public get ServerVersionNum(): number | null {
        return this._pgServerVersionNum;
    }

    /**
     * Detected PostgreSQL major version (e.g. 15, 16, 17), or `null` when unprobed or detection failed.
     * Unknown is NEVER coerced to a default version number (Finding 170).
     */
    public get ServerMajorVersion(): number | null {
        return this._pgServerVersionNum !== null
            ? Math.floor(this._pgServerVersionNum / PostgreSQLDataProvider.PG_VERSION_MAJOR_DIVISOR)
            : null;
    }

    // ─── Platform Identity ───────────────────────────────────────────

    override get PlatformKey(): DatabasePlatform {
        return 'postgresql';
    }

    /**
     * Canonical PostgreSQL live RLS catalog & login-exemption introspection routine shared by
     * `PostgreSQLDataProvider.IntrospectLiveRLSEnforcementState`, CodeGen reconciliation, and CLI
     * preflight guards (single source of truth for PostgreSQL catalog queries).
     */
    public static async IntrospectLiveRLSEnforcementStateWithRunner(
        queryRunner: RLSIntrospectionQueryRunner,
        bypassRoleName: string = 'mj_rls_bypass',
        options?: RLSLiveIntrospectionOptions
    ): Promise<RLSLiveEnforcementState> {
        const escapedRole = bypassRoleName.replace(/'/g, "''");
        const policyHashes = new Map<string, string | null>();
        const viewHashes = new Map<string, string | null>();
        const indexSigs = new Set<string>();
        const integrityViolations = new Map<string, string[]>();

        const addIntegrityViolation = (tableKey: string, message: string): void => {
            let list = integrityViolations.get(tableKey);
            if (!list) {
                list = [];
                integrityViolations.set(tableKey, list);
            }
            if (!list.includes(message)) {
                list.push(message);
            }
        };

        const loginRows = await queryRunner<{
            current_user_name?: string;
            is_exempt?: boolean;
            is_superuser?: boolean;
            owns_tables?: boolean;
            owned_schemas?: string | null;
            active_policy_count?: string | number;
        }>(
            `SELECT
                current_user::text AS current_user_name,
                (
                    COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user), FALSE)
                    OR (
                        EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${escapedRole}')
                        AND pg_has_role(current_user, '${escapedRole}', 'MEMBER')
                    )
                ) AS is_exempt,
                COALESCE((SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user), FALSE) AS is_superuser,
                EXISTS (
                    SELECT 1
                    FROM pg_catalog.pg_class c
                    INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                    INNER JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
                    WHERE ${PG_RLS_PROTECTED_OWNED_OBJECT_PREDICATE}
                ) AS owns_tables,
                (
                    SELECT string_agg(DISTINCT n.nspname, ', ' ORDER BY n.nspname)
                    FROM pg_catalog.pg_class c
                    INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                    INNER JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
                    WHERE ${PG_RLS_PROTECTED_OWNED_OBJECT_PREDICATE}
                ) AS owned_schemas,
                (SELECT COUNT(*) FROM pg_catalog.pg_policy WHERE polname LIKE 'pol_rls_%') AS active_policy_count`
        );
        const loginName = loginRows?.[0]?.current_user_name ?? 'unknown';
        const loginExempt = Boolean(loginRows?.[0]?.is_exempt);
        const isSuperuser = Boolean(loginRows?.[0]?.is_superuser);
        const ownsTables = Boolean(loginRows?.[0]?.owns_tables);
        const ownedSchemas = typeof loginRows?.[0]?.owned_schemas === 'string' ? loginRows[0].owned_schemas.trim() : '';
        const hasElevatedDDLPrivilege = isSuperuser || ownsTables;
        const elevatedDDLPrivilegeReason = hasElevatedDDLPrivilege
            ? isSuperuser && ownsTables
                ? `PostgreSQL SUPERUSER role and table ownership${ownedSchemas ? ` (${ownedSchemas})` : ''}`
                : isSuperuser
                    ? 'PostgreSQL SUPERUSER role'
                    : `PostgreSQL table ownership of row-security-protected tables or RLS wrapper views${ownedSchemas ? ` on schema(s) ${ownedSchemas}` : ''} (can ALTER TABLE ... DISABLE / NO FORCE ROW LEVEL SECURITY, or replace the view without its filter)`
            : undefined;
        const activePolicyCount = Number(loginRows?.[0]?.active_policy_count ?? 0);

        const polRows = await queryRunner<{
            schema_name: string;
            table_name: string;
            rls_enabled?: boolean;
            rls_forced?: boolean;
            policy_name?: string;
            policy_cmd?: string;
            qual_expr?: string | null;
            with_check_expr?: string | null;
            live_expr_md5?: string | null;
            comment: string | null;
        }>(
            WithRLSDigestSearchPath(`SELECT
                n.nspname AS schema_name,
                c.relname AS table_name,
                c.relrowsecurity AS rls_enabled,
                c.relforcerowsecurity AS rls_forced,
                p.polname AS policy_name,
                p.polcmd::text AS policy_cmd,
                COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') AS qual_expr,
                COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') AS with_check_expr,
                md5(
                    COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\\x1f' ||
                    COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\\x1f' ||
                    p.polcmd::text || E'\\x1f' ||
                    p.polpermissive::text || E'\\x1f' ||
                    COALESCE(
                        (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\\x1e' ORDER BY fn.oid)
                         FROM pg_catalog.pg_proc fn
                         WHERE fn.pronamespace = c.relnamespace
                           AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                               CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
                        ''
                    )
                ) AS live_expr_md5,
                pg_catalog.obj_description(p.oid, 'pg_policy') AS comment
             FROM pg_catalog.pg_policy p
             INNER JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
             INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE p.polname LIKE 'pol_rls_%'`)
        );
        const policyCmdsByTable = new Map<string, Set<string>>();
        const tablesWithNativeReadPolicy = new Set<string>();
        for (const row of polRows ?? []) {
            const key = `${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}`;
            const hash = ExtractRLSRuleHashFromSQL(row.comment);
            if (!policyHashes.has(key) || (policyHashes.get(key) === null && hash !== null)) {
                policyHashes.set(key, hash);
            } else if (hash !== null && policyHashes.get(key) !== null && policyHashes.get(key) !== hash) {
                addIntegrityViolation(key, `Inconsistent @mj-rls-rule-hash across policies on ${key}`);
            }

            if (row.rls_enabled === false) {
                addIntegrityViolation(key, `Table ${key} has ROW LEVEL SECURITY disabled (relrowsecurity = false)`);
            }
            if (row.rls_forced === false) {
                addIntegrityViolation(key, `Table ${key} does not FORCE ROW LEVEL SECURITY (relforcerowsecurity = false)`);
            }
            if (row.policy_cmd) {
                let cmds = policyCmdsByTable.get(key);
                if (!cmds) {
                    cmds = new Set<string>();
                    policyCmdsByTable.set(key, cmds);
                }
                cmds.add(row.policy_cmd);
            }

            const isPassThrough = (row.comment ?? '').includes('| PassThrough (');
            const isSelectPolicy =
                row.policy_cmd === 'r' || (row.policy_name ?? '').toLowerCase().endsWith('_select');
            if (isSelectPolicy && !isPassThrough) {
                tablesWithNativeReadPolicy.add(key);
            }

            const expectedExprMd5 = ExtractRLSExprMd5FromSQL(row.comment);
            if (!expectedExprMd5 && row.live_expr_md5) {
                // B4.4: Existing policies applied before digest stamping must be flagged so reconcile
                // re-applies and stamps live expression + helper-body digests.
                addIntegrityViolation(
                    key,
                    `Policy '${row.policy_name ?? 'pol_rls_*'}' on ${key} is missing @mj-rls-expr-md5: live expression digest`
                );
            } else if (expectedExprMd5 && row.live_expr_md5) {
                if (expectedExprMd5 !== row.live_expr_md5.toLowerCase()) {
                    addIntegrityViolation(
                        key,
                        `Policy '${row.policy_name ?? 'pol_rls_*'}' on ${key} expression drifted from compiled digest`
                    );
                }
            } else if (!expectedExprMd5 && !isPassThrough && (row.qual_expr !== undefined || row.with_check_expr !== undefined)) {
                const qNorm = (row.qual_expr ?? '').trim().toLowerCase();
                const wcNorm = (row.with_check_expr ?? '').trim().toLowerCase();
                if (qNorm === 'true' || wcNorm === 'true') {
                    addIntegrityViolation(
                        key,
                        `Policy '${row.policy_name ?? 'pol_rls_*'}' on ${key} has unrestricted TRUE predicate`
                    );
                }
            }
        }

        for (const [tableKey, cmds] of policyCmdsByTable.entries()) {
            if (cmds.size > 0 && cmds.size < 4) {
                addIntegrityViolation(
                    tableKey,
                    `Table ${tableKey} has incomplete RLS policy coverage (${cmds.size}/4 command policies present)`
                );
            }
        }

        // B4.3: Flag ANY foreign/unexpected policy attached to an MJ-protected table, because
        // PostgreSQL ORs permissive policies together so an added foreign policy can widen access.
        if (policyHashes.size > 0) {
            const foreignPolRows = await queryRunner<{
                schema_name: string;
                table_name: string;
                policy_name: string;
            }>(
                `SELECT
                    n.nspname AS schema_name,
                    c.relname AS table_name,
                    p.polname AS policy_name
                 FROM pg_catalog.pg_policy p
                 INNER JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
                 INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                 WHERE p.polrelid IN (
                     SELECT DISTINCT p2.polrelid FROM pg_catalog.pg_policy p2 WHERE p2.polname LIKE 'pol_rls_%'
                 )
                   AND p.polname NOT IN (
                       'pol_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_select',
                       'pol_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_insert',
                       'pol_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_update',
                       'pol_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_delete'
                   )`
            );
            for (const row of foreignPolRows ?? []) {
                const tableKey = `${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}`;
                addIntegrityViolation(
                    tableKey,
                    `Unexpected non-MJ RLS policy '${row.policy_name}' present on ${tableKey}`
                );
            }

            // F4: Verify PostgreSQL SECURITY DEFINER RLS helper function EXECUTE ACLs:
            // (1) PUBLIC must never hold EXECUTE on fn_rls_*_check helpers;
            // (2) Every non-system role holding DML privileges on a protected table (plus cdp_* and bypass roles)
            //     must hold EXECUTE on every fn_rls_*_check helper referenced by that table's policies, so a role
            //     granted table access after initial reconcile is automatically repaired on the next reconcile.
            const helperAclRows = await queryRunner<{
                schema_name: string;
                table_name: string;
                fn_name: string;
                issue_kind: string;
                role_name: string;
            }>(
                `WITH policy_helpers AS (
                    SELECT DISTINCT
                        pol.polrelid,
                        n.nspname AS schema_name,
                        c.relname AS table_name,
                        fn.oid AS fn_oid,
                        fn.proname AS fn_name
                    FROM pg_catalog.pg_policy pol
                    INNER JOIN pg_catalog.pg_class c ON c.oid = pol.polrelid
                    INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                    INNER JOIN pg_catalog.pg_depend dep
                        ON dep.classid = 'pg_catalog.pg_policy'::regclass
                       AND dep.objid = pol.oid
                       AND dep.refclassid = 'pg_catalog.pg_proc'::regclass
                    INNER JOIN pg_catalog.pg_proc fn
                        ON fn.oid = dep.refobjid
                       AND fn.proname LIKE 'fn_rls_%_check'
                    WHERE pol.polname LIKE 'pol_rls_%'
                )
                SELECT
                    ph.schema_name,
                    ph.table_name,
                    ph.fn_name,
                    'public_execute' AS issue_kind,
                    'PUBLIC' AS role_name
                FROM policy_helpers ph
                WHERE pg_catalog.has_function_privilege('public', ph.fn_oid, 'EXECUTE')
                UNION ALL
                SELECT
                    ph.schema_name,
                    ph.table_name,
                    ph.fn_name,
                    'missing_role_execute' AS issue_kind,
                    r.rolname AS role_name
                FROM policy_helpers ph
                CROSS JOIN pg_catalog.pg_roles r
                WHERE r.rolname NOT LIKE 'pg\\_%' ESCAPE '\\'
                  AND (
                      pg_catalog.has_table_privilege(r.oid, ph.polrelid, 'SELECT')
                      OR pg_catalog.has_table_privilege(r.oid, ph.polrelid, 'INSERT')
                      OR pg_catalog.has_table_privilege(r.oid, ph.polrelid, 'UPDATE')
                      OR pg_catalog.has_table_privilege(r.oid, ph.polrelid, 'DELETE')
                      OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration', '${escapedRole}')
                  )
                  AND NOT pg_catalog.has_function_privilege(r.oid, ph.fn_oid, 'EXECUTE')`
            );
            for (const row of helperAclRows ?? []) {
                const tableKey = `${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}`;
                if (row.issue_kind === 'public_execute') {
                    addIntegrityViolation(
                        tableKey,
                        `RLS helper function '${row.fn_name}' on ${tableKey} grants EXECUTE to PUBLIC`
                    );
                } else {
                    addIntegrityViolation(
                        tableKey,
                        `Role '${row.role_name}' holds DML privilege on ${tableKey} but lacks EXECUTE on RLS helper function '${row.fn_name}'`
                    );
                }
            }
        }

        // Verify that every view transitively depending on a native-Read RLS table carries
        // BOTH security_invoker=true AND security_barrier=true so view-owner privileges cannot
        // bypass base-table RLS (e.g. if CREATE OR REPLACE VIEW reset reloptions).
        if (tablesWithNativeReadPolicy.size > 0) {
            const depViewRows = await queryRunner<{
                src_schema: string;
                src_table: string;
                view_schema: string;
                view_name: string;
                reloptions: string[] | string | null;
            }>(
                `WITH RECURSIVE rls_tables AS (
                    SELECT DISTINCT c.oid AS table_oid, n.nspname AS src_schema, c.relname AS src_table
                    FROM pg_catalog.pg_policy p
                    INNER JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
                    INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                    WHERE p.polname LIKE 'pol_rls_%'
                ),
                dep_views(src_schema, src_table, view_oid) AS (
                    SELECT DISTINCT rt.src_schema, rt.src_table, rw.ev_class
                    FROM rls_tables rt
                    INNER JOIN pg_catalog.pg_depend d ON d.refobjid = rt.table_oid
                    INNER JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
                    WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
                      AND d.refclassid = 'pg_catalog.pg_class'::regclass
                      AND d.deptype = 'n'
                    UNION
                    SELECT DISTINCT dv.src_schema, dv.src_table, rw.ev_class
                    FROM dep_views dv
                    INNER JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
                    INNER JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
                    WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
                      AND d.refclassid = 'pg_catalog.pg_class'::regclass
                      AND d.deptype = 'n'
                )
                SELECT DISTINCT
                    dv.src_schema,
                    dv.src_table,
                    vn.nspname AS view_schema,
                    vc.relname AS view_name,
                    COALESCE(vc.reloptions, ARRAY[]::text[]) AS reloptions
                FROM dep_views dv
                INNER JOIN pg_catalog.pg_class vc ON vc.oid = dv.view_oid AND vc.relkind = 'v'
                INNER JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
                WHERE vn.nspname NOT IN ('pg_catalog', 'information_schema')
                  AND vc.relname NOT ILIKE '%!_Unfiltered' ESCAPE '!'`
            );
            for (const row of depViewRows ?? []) {
                const tableKey = `${row.src_schema.toLowerCase()}.${row.src_table.toLowerCase()}`;
                if (!tablesWithNativeReadPolicy.has(tableKey)) {
                    continue;
                }
                const opts = normalizePGReloptions(row.reloptions);
                const hasInvoker = opts.some(o => o === 'security_invoker=true');
                const hasBarrier = opts.some(o => o === 'security_barrier=true');
                if (!hasInvoker || !hasBarrier) {
                    const missing: string[] = [];
                    if (!hasInvoker) missing.push('security_invoker=true');
                    if (!hasBarrier) missing.push('security_barrier=true');
                    addIntegrityViolation(
                        tableKey,
                        `Dependent view ${row.view_schema}.${row.view_name} is missing ${missing.join(' and ')}`
                    );
                }
            }
        }

        const viewRows = await queryRunner<{
            schema_name: string;
            view_name: string;
            comment: string | null;
            live_view_md5?: string | null;
            reloptions?: string[] | string | null;
        }>(
            WithRLSDigestSearchPath(`SELECT
                n.nspname AS schema_name,
                c.relname AS view_name,
                pg_catalog.obj_description(c.oid, 'pg_class') AS comment,
                md5(
                    COALESCE(pg_catalog.pg_get_viewdef(c.oid, true), '') || E'\\x1f' ||
                    COALESCE(array_to_string(c.reloptions, ','), '')
                ) AS live_view_md5,
                COALESCE(c.reloptions, ARRAY[]::text[]) AS reloptions
             FROM pg_catalog.pg_class c
             INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind = 'v'
               AND EXISTS (
                   SELECT 1 FROM pg_catalog.pg_class u
                   WHERE u.relnamespace = c.relnamespace
                     AND u.relkind = 'v'
                     AND u.relname = c.relname || '_Unfiltered'
               )`)
        );
        for (const row of viewRows ?? []) {
            const key = `${row.schema_name.toLowerCase()}.${row.view_name.toLowerCase()}`;
            viewHashes.set(key, ExtractRLSRuleHashFromSQL(row.comment));
            const expectedViewMd5 = ExtractRLSExprMd5FromSQL(row.comment);
            if (!expectedViewMd5 && row.live_view_md5) {
                addIntegrityViolation(
                    key,
                    `RLS view wrapper ${row.schema_name}.${row.view_name} is missing @mj-rls-expr-md5: live view digest`
                );
            } else if (expectedViewMd5 && row.live_view_md5 && expectedViewMd5 !== row.live_view_md5.toLowerCase()) {
                addIntegrityViolation(
                    key,
                    `RLS view wrapper ${row.schema_name}.${row.view_name} definition or reloptions drifted from compiled digest`
                );
            }
            if (row.reloptions !== undefined) {
                const opts = normalizePGReloptions(row.reloptions);
                if (!opts.some(o => o === 'security_barrier=true')) {
                    addIntegrityViolation(
                        key,
                        `RLS view wrapper ${row.schema_name}.${row.view_name} is missing security_barrier=true`
                    );
                }
            }
        }

        if (options?.IncludeIndexSignatures) {
            const idxRows = await queryRunner<{
                schema_name: string;
                table_name: string;
                cols: string | null;
            }>(
                `SELECT
                    ns.nspname AS schema_name,
                    t.relname AS table_name,
                    string_agg(a.attname, ',' ORDER BY k.ord) AS cols
                 FROM pg_catalog.pg_index i
                 INNER JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
                 INNER JOIN pg_catalog.pg_namespace ns ON ns.oid = t.relnamespace
                 CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                 INNER JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
                 WHERE ns.nspname NOT IN ('pg_catalog', 'information_schema')
                   AND k.ord <= i.indnkeyatts
                 GROUP BY ns.nspname, t.relname, i.indexrelid`
            );
            for (const row of idxRows ?? []) {
                if (row.cols) {
                    indexSigs.add(`${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}:${row.cols.toLowerCase()}`);
                }
            }
        }

        return {
            LoginName: loginName,
            LoginExempt: loginExempt,
            ActivePolicyCount: Math.max(activePolicyCount, policyHashes.size),
            PolicyHashes: policyHashes,
            ViewHashes: viewHashes,
            ExistingIndexSignatures: indexSigs,
            IntegrityViolationsByTable: integrityViolations,
            GrantBypassHint: `Grant role '${bypassRoleName}' (e.g. GRANT "${bypassRoleName}" TO "${loginName}") or BYPASSRLS to your migration/CodeGen login.`,
            HasElevatedDDLPrivilege: hasElevatedDDLPrivilege,
            ...(elevatedDDLPrivilegeReason ? { ElevatedDDLPrivilegeReason: elevatedDDLPrivilegeReason } : {}),
        };
    }

    /**
     * What each declared query relation reads directly, from `pg_depend`, for the saved-query
     * relation gate (#7624). See {@link BuildPostgreSQLDeclaredRelationReferencesSQL} for which
     * relations count as readable.
     */
    protected override async LoadDeclaredRelationReferences(
        relations: readonly DeclaredQueryRelation[]
    ): Promise<Map<string, DeclaredRelationReference[]>> {
        const rows = await this.ExecuteSQL<DeclaredRelationReferenceRow>(
            BuildPostgreSQLDeclaredRelationReferencesSQL(relations),
            undefined,
            MarkInternalRLSSessionStampSkip({ description: 'read what declared query relations read', ignoreLogging: true }, 'clear-only'),
            this.CurrentUser
        );
        return ParseDeclaredRelationReferenceRows(rows ?? []);
    }

    protected override async LoadRLSViewGraph(): Promise<import('@memberjunction/generic-database-provider').RLSViewGraphRawData | null> {
        // Guard with a short transaction-local lock_timeout so pg_get_viewdef inside the full
        // graph query fails fast instead of deadlocking with concurrent RLS policy DDL; any
        // failure falls back cleanly to per-user cache keys.
        const client = await this._connectionManager.AcquireClient();
        let row: {
            CatalogStamp?: string;
            EdgesJson?: string;
            PoliciesJson?: string;
            AnnotationsJson?: string;
            CustomFunctionsJson?: string;
        } | undefined;
        try {
            await client.query('BEGIN READ ONLY');
            // Must stay well below PostgreSQL's 1000ms default deadlock_timeout so a concurrent
            // RLS policy DDL never triggers deadlock detection and rolls back the DDL instead.
            await client.query("SET LOCAL lock_timeout = '100ms'");
            const result = await client.query<{
                CatalogStamp?: string;
                EdgesJson?: string;
                PoliciesJson?: string;
                AnnotationsJson?: string;
                CustomFunctionsJson?: string;
            }>(BuildPostgreSQLRLSViewGraphSQL());
            await client.query('COMMIT');
            row = result.rows?.[0];
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
        if (!row || !row.CatalogStamp) {
            return null;
        }
        return {
            Platform: 'postgresql',
            CatalogStamp: String(row.CatalogStamp),
            Edges: row.EdgesJson ? JSON.parse(row.EdgesJson) : [],
            Policies: row.PoliciesJson ? JSON.parse(row.PoliciesJson) : [],
            Annotations: row.AnnotationsJson ? JSON.parse(row.AnnotationsJson) : [],
            CustomFunctions: row.CustomFunctionsJson ? JSON.parse(row.CustomFunctionsJson) : [],
        };
    }

    protected override async LoadRLSCatalogStamp(): Promise<string | null> {
        const rows = await this.ExecuteSQL<{ CatalogStamp?: string }>(
            BuildPostgreSQLRLSCatalogStampSQL(),
            undefined,
            MarkInternalRLSSessionStampSkip({ description: 'probe RLS view catalog stamp', ignoreLogging: true }, 'clear-only'),
            this.CurrentUser
        );
        return rows?.[0]?.CatalogStamp ? String(rows[0].CatalogStamp) : null;
    }

    public override async IntrospectLiveRLSEnforcementState(
        bypassRoleName: string = 'mj_rls_bypass',
        options?: RLSLiveIntrospectionOptions
    ): Promise<RLSLiveEnforcementState> {
        return PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
                const rows = await this.ExecuteSQL<T>(
                    sql,
                    undefined,
                    MarkInternalRLSSessionStampSkip({ description: 'RLS live catalog introspection', ignoreLogging: true }, 'clear-only'),
                    this.CurrentUser
                );
                return rows ?? [];
            },
            bypassRoleName,
            options
        );
    }

    /**
     * PostgreSQL's `FUNC_MAX_ARGS` is 100 (compiled into the server, not configurable on managed
     * services like RDS/Aurora/Cloud SQL). When a CRUD sproc would exceed this, CodeGen emits a
     * JSON-arg shape instead of typed args.
     *
     * The actual value lives as the exported `POSTGRESQL_PROCEDURE_PARAM_LIMIT` constant at the
     * top of this file, so runtime and codegen-time both reference one number — drift between
     * them silently breaks CRUD calls.
     *
     * See [plans/json-arg-crud-sprocs.md](../../../../plans/json-arg-crud-sprocs.md) and
     * GitHub issue #2552.
     */
    public override get ProcedureParamLimit(): number {
        return POSTGRESQL_PROCEDURE_PARAM_LIMIT;
    }

    /**************************************************************************/
    // SQL Dialect Implementations (override abstract methods from DatabaseProviderBase)
    /**************************************************************************/

    public override QuoteIdentifier(name: string): string {
        return pgDialect.QuoteIdentifier(name);
    }

    public override QuoteSchemaAndView(schemaName: string, objectName: string): string {
        return pgDialect.QuoteSchema(schemaName, objectName);
    }

    private static readonly _pgUUIDPattern: RegExp =
        /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;

    private static readonly _pgDefaultPattern: RegExp =
        /^\s*(now|current_timestamp|clock_timestamp|statement_timestamp|transaction_timestamp)\s*\(\s*\)\s*$/i;

    protected override get UUIDFunctionPattern(): RegExp {
        return PostgreSQLDataProvider._pgUUIDPattern;
    }

    protected override get DBDefaultFunctionPattern(): RegExp {
        return PostgreSQLDataProvider._pgDefaultPattern;
    }

    /** SQLSTATE 23505 = unique_violation (unique constraint, unique index or primary key). */
    private static readonly UNIQUE_VIOLATION_SQLSTATE = '23505';

    /** node-postgres puts the SQLSTATE in `code` and the violated constraint's name in `constraint`. */
    protected override UniqueKeyViolationConstraint(error: unknown): string | null {
        const driverError = error as { code?: string; constraint?: string } | null;
        if (driverError?.code !== PostgreSQLDataProvider.UNIQUE_VIOLATION_SQLSTATE) {
            return null;
        }
        return driverError.constraint ?? '';
    }

    /**
     * Always probes child entity `BaseView`s (never `BaseTable`) so the runtime SQL
     * identity — which has SELECT only on views — can execute the union and soft-deleted
     * rows stay hidden automatically.
     */
    protected override BuildChildDiscoverySQL(
        childEntities: EntityInfo[],
        recordPKValue: string
    ): string {
        const pkValueLit = pgDialect.QuoteStringLiteral(recordPKValue);
        const aliasName = pgDialect.QuoteColumnAlias('EntityName');
        const unionParts = childEntities
            .filter(child => child.PrimaryKeys.length > 0)
            .map(child => {
                const schema = child.SchemaName || this.MJCoreSchemaName || '__mj';
                const sourceRef = pgDialect.QuoteSchema(schema, child.BaseView);
                const pkRef = pgDialect.QuoteIdentifier(child.FirstPrimaryKey.Name); // first-pk-ok: IS-A child shares its parent's single-column key by design
                const nameLit = pgDialect.QuoteStringLiteral(child.Name);
                return `SELECT ${nameLit} AS ${aliasName} FROM ${sourceRef} WHERE ${pkRef} = ${pkValueLit}`;
            });
        if (unionParts.length === 0) return '';
        return unionParts.join(' UNION ALL ');
    }

    protected override BuildChildDiscoveryParameterizedSQL(
        childEntities: EntityInfo[],
        recordPKValue: string
    ): { sql: string; parameters?: unknown[] } {
        const keyedChildren = childEntities.filter(child => child.PrimaryKeys.length > 0);
        if (keyedChildren.length === 0) {
            return { sql: '' };
        }

        const pkField = keyedChildren[0].FirstPrimaryKey; // first-pk-ok: IS-A child shares its parent's single-column key by design
        const bound = this.BindTypedOrNamedKeyParameter(
            pgDialect,
            pkField,
            recordPKValue,
            pkField?.NeedsQuotes ?? true,
            pkField?.Name ?? 'ID',
            keyedChildren[0].Name,
            0
        );
        const aliasName = pgDialect.QuoteColumnAlias('EntityName');
        const unionParts = keyedChildren.map(child => {
            const schema = child.SchemaName || this.MJCoreSchemaName || '__mj';
            const sourceRef = pgDialect.QuoteSchema(schema, child.BaseView);
            const pkRef = pgDialect.QuoteIdentifier(child.FirstPrimaryKey.Name); // first-pk-ok: IS-A child shares its parent's single-column key by design
            const nameLit = pgDialect.QuoteStringLiteral(child.Name);
            return `SELECT ${nameLit} AS ${aliasName} FROM ${sourceRef} WHERE ${pkRef} = ${bound.placeholder}`;
        });
        return {
            sql: unionParts.join(' UNION ALL '),
            parameters: [bound.parameter],
        };
    }

    protected override BuildChildDiscoveryBatchSQL(childEntities: EntityInfo[], recordPKValues: string[]): string {
        if (recordPKValues.length === 0) return '';
        const inList = recordPKValues.map(v => pgDialect.QuoteStringLiteral(v)).join(', ');
        const aliasEntityName = pgDialect.QuoteColumnAlias('EntityName');
        const aliasRecordPK = pgDialect.QuoteColumnAlias('RecordPK');
        const aliasPriority = pgDialect.QuoteColumnAlias('Priority');
        const unionParts = childEntities
            .filter(child => child.PrimaryKeys.length > 0)
            .map((child, idx) => {
                const schema = child.SchemaName || this.MJCoreSchemaName || '__mj';
                const sourceRef = pgDialect.QuoteSchema(schema, child.BaseView);
                const pkRef = pgDialect.QuoteIdentifier(child.FirstPrimaryKey.Name); // first-pk-ok: IS-A shared key
                const nameLit = pgDialect.QuoteStringLiteral(child.Name);
                return `SELECT ${nameLit} AS ${aliasEntityName}, CAST(${pkRef} AS TEXT) AS ${aliasRecordPK}, ${idx + 1} AS ${aliasPriority} FROM ${sourceRef} WHERE ${pkRef} IN (${inList})`;
            });
        if (unionParts.length === 0) return '';
        return unionParts.join(' UNION ALL ');
    }

    protected override BuildHardLinkDependencySQL(
        entityDependenciesOrName: EntityDependency[] | string,
        compositeKey: CompositeKey,
        options?: GetRecordDependenciesOptions,
        contextUser?: UserInfo,
    ): string {
        const entityDependencies = this.resolveEntityDependencies(entityDependenciesOrName);
        let sSQL = '';
        for (const dep of entityDependencies) {
            const entityInfo = this.Entities.find(e => e.Name.trim().toLowerCase() === dep.EntityName?.trim().toLowerCase());
            const relatedEntityInfo = this.Entities.find(e => e.Name.trim().toLowerCase() === dep.RelatedEntityName?.trim().toLowerCase());
            if (!entityInfo || !relatedEntityInfo) continue;
            if (!this.shouldIncludeDependencyEntity(relatedEntityInfo, options, contextUser)) continue;

            const fkField = relatedEntityInfo.Fields.find(f => f.Name.trim().toLowerCase() === dep.FieldName?.trim().toLowerCase());
            if (fkField?.EntityIDFieldName && fkField.EntityIDFieldName.trim().length > 0) continue;

            const pksToProject = relatedEntityInfo.PrimaryKeys?.length ? relatedEntityInfo.PrimaryKeys : entityInfo.PrimaryKeys;
            const pkParts: string[] = [];
            for (const pk of pksToProject) {
                pkParts.push("'" + pk.Name + "' || '|' || CAST(" + pgDialect.QuoteIdentifier(pk.Name) + " AS TEXT)");
            }
            const primaryKeySelectString = pkParts.join(" || '" + CompositeKey.DefaultFieldDelimiter + "' || ");
            const sourceObject = contextUser && !WellKnownUserSource.Instance.IsSystemUser(contextUser) && relatedEntityInfo.BaseView
                ? relatedEntityInfo.BaseView
                : this.resolveDependencySourceObject(relatedEntityInfo, [dep.FieldName]);
            const rlsClause = this.BuildDependencyReadSecurityClause(relatedEntityInfo, sourceObject, contextUser);
            const pkLiteral = this.RenderPrimaryKeyLiteral(entityInfo.FirstPrimaryKey, compositeKey.GetValueByIndex(0), entityInfo.Name); // first-pk-ok: a foreign key targets a single column; quoting follows that FK target's type

            if (sSQL.length > 0) sSQL += ' UNION ALL ';
            sSQL += 'SELECT '
                + "'" + dep.EntityName + '\' AS "EntityName", '
                + "'" + dep.RelatedEntityName + '\' AS "RelatedEntityName", '
                + primaryKeySelectString + ' AS "PrimaryKeyValue", '
                + "'" + dep.FieldName + '\' AS "FieldName", '
                + 'false AS "IsSoftLink", '
                + 'NULL AS "EntityIDFieldName" '
                + 'FROM ' + pgDialect.QuoteSchema(relatedEntityInfo.SchemaName, sourceObject) + ' '
                + 'WHERE ' + pgDialect.QuoteIdentifier(dep.FieldName) + ' = ' + pkLiteral + rlsClause;
        }
        return sSQL;
    }

    protected override BuildSoftLinkDependencySQL(
        entityName: string,
        compositeKey: CompositeKey,
        options?: GetRecordDependenciesOptions,
        contextUser?: UserInfo,
    ): string {
        // The entity we are finding dependents OF is `entityName` - the target. Every WHERE clause below
        // filters on THAT entity's ID and THAT record's key; `entity` in the loop is the *holder* of the
        // link, which is a different thing entirely.
        const targetEntity = this.EntityByName(entityName);
        if (!targetEntity) {
            throw new Error(`Entity ${entityName} not found in metadata`);
        }
        // Single-primary-key records referenced by polymorphic tables may store either the canonical
        // `ID|<guid>` encoding (`CompositeKey.ToRecordID()`) OR the bare primary key value (`<guid>`).
        const targetRecordID = compositeKey.ToRecordID().replace(/'/g, "''");
        const bareValue =
            compositeKey.KeyValuePairs.length === 1
                ? String(compositeKey.KeyValuePairs[0].Value ?? '').replace(/'/g, "''")
                : '';

        let sSQL = '';
        this.Entities.forEach(entity => {
            if (!this.shouldIncludeDependencyEntity(entity, options, contextUser)) {
                return;
            }
            const pkParts: string[] = [];
            for (const pk of entity.PrimaryKeys) {
                pkParts.push("'" + pk.Name + "' || '|' || CAST(" + pgDialect.QuoteIdentifier(pk.Name) + " AS TEXT)");
            }
            const primaryKeySelectString = pkParts.join(" || '" + CompositeKey.DefaultFieldDelimiter + "' || ");

            entity.Fields.filter(f => f.EntityIDFieldName && f.EntityIDFieldName.length > 0).forEach(f => {
                if (sSQL.length > 0) sSQL += ' UNION ALL ';
                const sourceObject = contextUser && !WellKnownUserSource.Instance.IsSystemUser(contextUser) && entity.BaseView
                    ? entity.BaseView
                    : this.resolveDependencySourceObject(entity, [f.Name, f.EntityIDFieldName]);
                const rlsClause = this.BuildDependencyReadSecurityClause(entity, sourceObject, contextUser);
                const recordIDPredicate =
                    bareValue && bareValue !== targetRecordID
                        ? pgDialect.QuoteIdentifier(f.Name) + " IN ('" + targetRecordID + "', '" + bareValue + "')"
                        : pgDialect.QuoteIdentifier(f.Name) + " = '" + targetRecordID + "'";
                // Both literals are always quoted regardless of any primary key type: the discriminator
                // column is a uuid FK to __mj.Entity and the payload column is text. Deriving quoting from
                // the holder's primary key type emitted unquoted literals for an integer-keyed holder.
                sSQL += 'SELECT '
                    + "'" + entityName + '\' AS "EntityName", '
                    + "'" + entity.Name + '\' AS "RelatedEntityName", '
                    + primaryKeySelectString + ' AS "PrimaryKeyValue", '
                    + "'" + f.Name + '\' AS "FieldName", '
                    + 'true AS "IsSoftLink", '
                    + "'" + f.EntityIDFieldName + '\' AS "EntityIDFieldName" '
                    + 'FROM ' + pgDialect.QuoteSchema(entity.SchemaName, sourceObject) + ' '
                    + 'WHERE ' + pgDialect.QuoteIdentifier(f.EntityIDFieldName) + " = '" + targetEntity.ID + "'"
                    + ' AND ' + recordIDPredicate + rlsClause;
            });
        });
        return sSQL;
    }


    get Dialect(): PostgreSQLDialect {
        return pgDialect;
    }

    protected getDialect(): PostgreSQLDialect {
        return pgDialect;
    }

    // ─── Configuration & Lifecycle ───────────────────────────────────

    get ConfigData(): PostgreSQLProviderConfigData {
        if (!this._configData) {
            throw new Error('PostgreSQLDataProvider is not configured. Call Config() first.');
        }
        return this._configData;
    }

    get DatabaseConnection(): pg.Pool {
        return this._connectionManager.Pool;
    }

    /** Reads the live counts from the pg pool, or `null` before the pool is initialized. */
    public override GetPoolStats(): DatabasePoolStats | null {
        if (!this._connectionManager.IsConnected) {
            return null;
        }
        const pool = this._connectionManager.Pool;
        return {
            TotalConnections: pool.totalCount,
            ActiveConnections: pool.totalCount - pool.idleCount,
            IdleConnections: pool.idleCount,
            WaitingRequests: pool.waitingCount,
        };
    }

    get InstanceConnectionString(): string {
        const cfg = this._configData?.ConnectionConfig;
        if (!cfg) return '';
        return `postgresql://${cfg.User}@${cfg.Host}:${cfg.Port ?? 5432}/${cfg.Database}`;
    }

    protected get AllowRefresh(): boolean {
        return this._configData != null && this._configData.CheckRefreshIntervalSeconds > 0;
    }

    get ProviderType(): ProviderType {
        return ProviderType.Database;
    }

    get MJCoreSchemaName(): string {
        return this._schemaName;
    }

    /**
     * Share this instance's pool + metadata; own transaction stack.
     * Used by mj sync push parallelism (MJAPI per-request pattern).
     */
    public override async CreateIndependentInstance(): Promise<PostgreSQLDataProvider> {
        const child = new PostgreSQLDataProvider();
        const parent = this._configData;
        if (!parent) {
            throw new Error('PostgreSQLDataProvider.CreateIndependentInstance: provider is not configured');
        }
        const cfg = new PostgreSQLProviderConfigData(
            parent.ConnectionConfig,
            this.MJCoreSchemaName,
            0,
            parent.IncludeSchemas,
            parent.ExcludeSchemas,
            false,
        );
        cfg.ConcurrencyCheck = this.ConcurrencyCheck;
        cfg.DeltaUpdates = this.DeltaUpdates;
        cfg.LoadQueryMetadata = this.LoadsQueryMetadata;
        child._pgServerVersionNum = this._pgServerVersionNum;
        child.CopyRLSSessionStampingConfigFrom(this);
        await child.ConfigWithSharedPool(cfg, this.DatabaseConnection, this);
        return child;
    }

    protected get Metadata(): IMetadataProvider {
        return this as unknown as IMetadataProvider;
    }

    private static serverVersionTargetKey(config: PGConnectionConfig | null | undefined): string | null {
        const host = config?.Host?.trim().toLowerCase();
        const database = config?.Database?.trim();
        if (!host || !database) {
            return null;
        }
        const port = config?.Port ?? PostgreSQLDataProvider.DEFAULT_PG_PORT;
        return `${host}:${port}:${database}`;
    }

    /**
     * Probes `SHOW server_version_num` on the active pool at most once per pool/connection target
     * so callers (e.g. Canon graph building) can detect PostgreSQL < 16 cleanly. Memoizes both
     * successful versions and attempted-but-failed (`null`) results so repeated `Config()` refreshes
     * and per-request providers never re-probe or spam `LogError` (Findings 170 & 180).
     */
    private async detectServerVersion(): Promise<void> {
        const pool = this._connectionManager.Pool;
        const targetKey = PostgreSQLDataProvider.serverVersionTargetKey(
            this._configData?.ConnectionConfig ?? this._connectionManager.Config,
        );

        const cachedByPool = PostgreSQLDataProvider._serverVersionByPool.get(pool);
        if (cachedByPool !== undefined) {
            this._pgServerVersionNum = cachedByPool.VersionNum;
            return;
        }
        if (targetKey !== null) {
            const cachedByTarget = PostgreSQLDataProvider._serverVersionByTarget.get(targetKey);
            if (cachedByTarget !== undefined) {
                this._pgServerVersionNum = cachedByTarget.VersionNum;
                PostgreSQLDataProvider._serverVersionByPool.set(pool, cachedByTarget);
                return;
            }
        }

        const inFlight = PostgreSQLDataProvider._inFlightServerVersionByPool.get(pool);
        if (inFlight) {
            this._pgServerVersionNum = await inFlight;
            return;
        }

        const probePromise = (async (): Promise<number | null> => {
            let detectedVersionNum: number | null = null;
            try {
                const res = await pool.query<{ server_version_num?: string | number }>(
                    'SHOW server_version_num',
                );
                const raw = res?.rows?.[0]?.server_version_num;
                const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
                if (Number.isFinite(parsed) && parsed > 0) {
                    detectedVersionNum = parsed;
                } else {
                    LogError(
                        `PostgreSQLDataProvider.detectServerVersion: unexpected server_version_num '${String(raw ?? '')}'; leaving ServerMajorVersion unknown (null).`,
                    );
                }
            } catch (err) {
                LogError(
                    `PostgreSQLDataProvider.detectServerVersion: failed querying SHOW server_version_num (${err instanceof Error ? err.message : String(err)}); leaving ServerMajorVersion unknown (null).`,
                );
            }

            const entry = { VersionNum: detectedVersionNum };
            PostgreSQLDataProvider._serverVersionByPool.set(pool, entry);
            if (targetKey !== null) {
                PostgreSQLDataProvider._serverVersionByTarget.set(targetKey, entry);
            }
            return detectedVersionNum;
        })();

        PostgreSQLDataProvider._inFlightServerVersionByPool.set(pool, probePromise);
        try {
            this._pgServerVersionNum = await probePromise;
        } finally {
            PostgreSQLDataProvider._inFlightServerVersionByPool.delete(pool);
        }
    }

    async Config(configData: PostgreSQLProviderConfigData, providerToUse?: IMetadataProvider): Promise<boolean> {
        try {
            this._configData = configData;
            this._schemaName = configData.MJCoreSchemaName || '__mj';

            // Reuse the existing pool if Config() is being called for a metadata
            // refresh against the same connection settings (e.g. ProviderBase.Refresh()
            // → Config() invoked from MJQueryEntityServer.RefreshRelatedMetadata(true)).
            // Recreating the pool on every refresh is wasteful and races under
            // parallel sync-push batches: two concurrent Refresh()es each pump the
            // pool through Close()→new Pool, which produced
            //   `Called end on pool more than once`
            // and stranded the in-flight transaction. Only re-init when there's no
            // pool yet or the connection config actually changed.
            const cm = this._connectionManager;
            const sameConn = cm.IsConnected && this.connectionConfigsEqual(cm.Config, configData.ConnectionConfig);
            if (!sameConn) {
                await cm.Initialize(configData.ConnectionConfig);
                this._pgServerVersionNum = null;
            }
            this.BindVerificationPool(cm.Pool);
            if (this._pgServerVersionNum === null) {
                await this.detectServerVersion();
            }

            // Set the platform so RunQuerySQLFilterManager produces PG-appropriate
            // filters (e.g. boolean true/false instead of SQL Server 1/0)
            RunQuerySQLFilterManager.Instance.SetPlatform('postgresql');

            const ok = await super.Config(configData, providerToUse);
            if (ok) {
                if (configData.RLSEnforcementRolloutConfig) {
                    this.ConfigureRLSEnforcementRollout(configData.RLSEnforcementRolloutConfig);
                } else if (providerToUse instanceof GenericDatabaseProvider) {
                    this.CopyRLSSessionStampingConfigFrom(providerToUse);
                    this.ReusePoolVerificationFrom(providerToUse);
                } else {
                    const globalProvider = Metadata.Provider; // global-provider-ok: secondary provider inherits process-wide RLS session-stamping configuration when configData omits RLSEnforcementRolloutConfig
                    if (globalProvider instanceof GenericDatabaseProvider && globalProvider !== this) {
                        this.CopyRLSSessionStampingConfigFrom(globalProvider);
                        this.ReusePoolVerificationFrom(globalProvider);
                    }
                }
            }
            return ok;
        } catch (err) {
            LogError(`PostgreSQLDataProvider.Config failed: ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
    }

    private connectionConfigsEqual(a: unknown, b: unknown): boolean {
        if (!a || !b) return false;
        const ka = a as Record<string, unknown>;
        const kb = b as Record<string, unknown>;
        return ka.Host === kb.Host
            && ka.Port === kb.Port
            && ka.Database === kb.Database
            && ka.User === kb.User
            && ka.Password === kb.Password;
    }

    /**
     * Returns `true` when global metadata and `LocalCacheManager` are warm in memory and `pool`
     * is non-null so {@link ConfigureFromGlobalSync} can configure a per-request provider without I/O.
     */
    public static CanConfigureFromGlobalSync(pool: pg.Pool | null | undefined): boolean {
        if (!pool || !Metadata.Provider || !LocalCacheManager.Instance.IsInitialized) { // global-provider-ok: fast-path readiness check for global metadata
            return false;
        }
        return (Metadata.Provider.AllMetadata?.AllEntities?.length ?? 0) > 0; // global-provider-ok: verifies global metadata entities are warm
    }

    /**
     * Synchronously configures a per-request `PostgreSQLDataProvider` sharing `existingPool` when
     * global metadata and `LocalCacheManager` are already warm in memory. Returns `false` if any
     * dependency is not yet warm, allowing callers to fall back to async {@link ConfigWithSharedPool}.
     */
    public ConfigureFromGlobalSync(configData: PostgreSQLProviderConfigData, existingPool: pg.Pool): boolean {
        if (!existingPool) {
            return false;
        }
        if (!this.ConfigureFromGlobalMetadataSync(configData)) {
            return false;
        }
        this._configData = configData;
        this._schemaName = configData.MJCoreSchemaName || '__mj';
        this._connectionManager.InitializeWithExistingPool(existingPool, configData.ConnectionConfig);
        this.BindVerificationPool(existingPool);
        const globalProvider = Metadata.Provider; // global-provider-ok: ConfigureFromGlobalSync clones from global provider metadata without extra I/O
        if (globalProvider instanceof PostgreSQLDataProvider) {
            this._pgServerVersionNum = globalProvider._pgServerVersionNum;
        } else {
            const cachedByPool = PostgreSQLDataProvider._serverVersionByPool.get(existingPool);
            if (cachedByPool !== undefined) {
                this._pgServerVersionNum = cachedByPool.VersionNum;
            }
        }
        // Inherit native RLS session-stamping configuration from the process-wide global provider so
        // per-request GraphQL providers never silently run unstamped on the same shared pool.
        if (globalProvider instanceof GenericDatabaseProvider) {
            this.CopyRLSSessionStampingConfigFrom(globalProvider);
            this.ReusePoolVerificationFrom(globalProvider);
        }
        RunQuerySQLFilterManager.Instance.SetPlatform('postgresql');
        return true;
    }

    public override get RLSStampAttachment(): RLSStampAttachment {
        return 'transaction-local';
    }

    public override get MaxRLSSessionValueLength(): number | null {
        return null;
    }

    public override ClassifyStatementForRLSStamp(sql: string): RLSStatementClassification {
        return IsPostgreSQLNonTransactionalDDL(sql) ? 'non-wrappable-ddl' : 'normal';
    }

    public override BuildRLSSessionStampSQL(stamp: RLSSessionStamp, _scope: RLSStampScope): RLSStampSQLParts {
        const query = BuildPostgreSQLSessionStampQuery(stamp, true);
        return {
            StandaloneSQL: query.SQL,
            StandaloneParams: query.Params,
            FoldedBeginAndStampSQL: (escapeLiteral, opts) =>
                BuildFoldedPostgreSQLBeginAndStampSQL(stamp, escapeLiteral, opts),
        };
    }

    public override BuildUserAuditSessionStampSQL(userId: string | null, _scope: RLSStampScope): RLSStampSQLParts {
        const query = BuildPostgreSQLUserAuditStampQuery(userId, true);
        return {
            StandaloneSQL: query.SQL,
            StandaloneParams: query.Params,
            FoldedBeginAndStampSQL: (escapeLiteral, opts) =>
                BuildFoldedPostgreSQLBeginAndUserAuditStampSQL(userId, escapeLiteral, opts),
        };
    }

    /**
     * Configures this provider to share an existing pool from another PostgreSQLDataProvider.
     * Used for per-request providers that should reuse the primary provider's connection pool.
     */
    async ConfigWithSharedPool(configData: PostgreSQLProviderConfigData, existingPool: pg.Pool, providerToUse?: IMetadataProvider): Promise<boolean> {
        try {
            this._configData = configData;
            this._schemaName = configData.MJCoreSchemaName || '__mj';
            this._connectionManager.InitializeWithExistingPool(existingPool, configData.ConnectionConfig);
            this.BindVerificationPool(existingPool);
            if (this._pgServerVersionNum === null) {
                await this.detectServerVersion();
            }
            RunQuerySQLFilterManager.Instance.SetPlatform('postgresql');
            const ok = await super.Config(configData, providerToUse);
            if (ok) {
                if (configData.RLSEnforcementRolloutConfig) {
                    this.ConfigureRLSEnforcementRollout(configData.RLSEnforcementRolloutConfig);
                } else if (providerToUse instanceof GenericDatabaseProvider) {
                    this.CopyRLSSessionStampingConfigFrom(providerToUse);
                    this.ReusePoolVerificationFrom(providerToUse);
                } else {
                    const globalProvider = Metadata.Provider; // global-provider-ok: secondary provider inherits process-wide RLS session-stamping configuration when configData omits RLSEnforcementRolloutConfig
                    if (globalProvider instanceof GenericDatabaseProvider && globalProvider !== this) {
                        this.CopyRLSSessionStampingConfigFrom(globalProvider);
                        this.ReusePoolVerificationFrom(globalProvider);
                    }
                }
            }
            return ok;
        } catch (err) {
            LogError(`PostgreSQLDataProvider.ConfigWithSharedPool failed: ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
    }

    async Dispose(): Promise<void> {
        // A refresh armed by a recent metadata write must not run against the closed connection.
        await this.StopBackgroundMetadataRefreshes();
        await this._connectionManager.Close();
    }

    protected override GetTransactionExtraData(_entity: BaseEntity): Record<string, unknown> {
        return { dataSource: this._connectionManager.Pool };
    }

    // ─── SQL Execution ───────────────────────────────────────────────

    /**
     * Executes a query on the given PostgreSQL queryable source while notifying
     * registered `ISqlObserver` listeners and active SQL logging sessions.
     */
    public async ExecuteObservedQuery<T = Record<string, unknown>>(
        source: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }> },
        sqlText: string,
        params?: unknown[],
        options?: ExecuteSQLOptions,
        contextUser?: UserInfo,
    ): Promise<Array<T>> {
        const startTime = performance.now();
        try {
            const result = await source.query(sqlText, params);
            const durationMs = performance.now() - startTime;
            const rows = (result?.rows ?? []) as Array<T>;
            const rowCount = Array.isArray(result?.rows)
                ? result.rows.length
                : typeof result?.rowCount === 'number'
                  ? result.rowCount
                  : 0;
            if (!options?.ignoreLogging && !IsDiagnosticCaptureSuppressed() && GenericDatabaseProvider.HasSqlObservers()) {
                GenericDatabaseProvider.NotifySqlObservers({
                    ts: Date.now(),
                    sql: sqlText,
                    parameterSummaries: SummarizeSqlParameters(params, !(options?.isMutation ?? false)),
                    durationMs,
                    rowCount,
                    isMutation: options?.isMutation ?? false,
                    description: options?.description,
                    diagnosticContext: GetDiagnosticContext(),
                    ignoreLogging: options?.ignoreLogging,
                });
            }
            if (!options?.ignoreLogging && this.HasActiveSqlLoggingSessions) {
                await this._logSqlStatement(
                    sqlText,
                    params,
                    options?.description,
                    options?.ignoreLogging ?? false,
                    options?.isMutation ?? false,
                    undefined,
                    contextUser,
                );
            }
            return rows;
        } catch (err) {
            const durationMs = performance.now() - startTime;
            if (!options?.ignoreLogging && !IsDiagnosticCaptureSuppressed() && GenericDatabaseProvider.HasSqlObservers()) {
                GenericDatabaseProvider.NotifySqlObservers({
                    ts: Date.now(),
                    sql: sqlText,
                    parameterSummaries: SummarizeSqlParameters(params, false),
                    durationMs,
                    rowCount: 0,
                    isMutation: options?.isMutation ?? false,
                    errorMessage: err instanceof Error ? err.message : String(err),
                    description: options?.description,
                    diagnosticContext: GetDiagnosticContext(),
                    ignoreLogging: options?.ignoreLogging,
                });
            }
            throw err;
        }
    }

    async ExecuteSQL<T>(
        query: string,
        parameters?: unknown[],
        options?: ExecuteSQLOptions,
        contextUser?: UserInfo
    ): Promise<Array<T>> {
        const processedParams = PGQueryParameterProcessor.ProcessParameters(parameters);
        // Auto-quote PascalCase identifiers in raw SQL. MJ has lots of hand-written
        // SQL across resolvers, engines, and dashboard components that uses
        // unquoted PascalCase identifiers (e.g. `FROM __mj.vwAIAgentRuns`,
        // `WHERE TestRun IS NULL`). On SQL Server those work because it folds
        // case-insensitively; on PG they fail because PG folds unquoted
        // identifiers to lowercase and the actual columns/views are mixed-case.
        // Tokenizer-based quoting matches what PostgreSQLCodeGenProvider already
        // does for codegen-time SQL — runtime gets the same treatment.
        const skipMode = GetInternalRLSSessionStampSkipMode(options);
        const shouldStampRLS = this.EnableRLSSessionStamping && skipMode === null;
        const quotedQuery = this.AutoQuoteIdentifiers(query);
        try {
            if (options?.connectionSource) {
                type BypassClient = {
                    query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>;
                    release?: (err?: Error | boolean) => void;
                    escapeLiteral?: (str: string) => string;
                };
                type BypassSource = BypassClient & { connect?: () => Promise<pg.PoolClient> };
                const bypass = options.connectionSource as BypassSource;
                const isPool = typeof bypass.connect === 'function';
                return await this.ExecuteWithTransactionLocalRLSStamp<Array<T>, BypassClient>({
                    Statements: [query],
                    ContextUser: contextUser,
                    Options: options,
                    InAmbientTransaction: !isPool,
                    AcquireClient: async () => (isPool ? await bypass.connect!() : bypass),
                    ReleaseClient: isPool
                        ? (c, destroy) => {
                            if (destroy) {
                                c.release?.(new Error('PostgreSQL connectionSource pool ROLLBACK failed; discarding client'));
                            } else {
                                c.release?.();
                            }
                        }
                        : undefined,
                    RunWork: (c) => this.ExecuteObservedQuery<T>(c, quotedQuery, processedParams, options, contextUser),
                });
            }
            const timeoutMs = this.effectiveTimeoutMs(options?.timeoutMs);
            // Both protections are skipped only for a statement that will run inside the caller's own
            // transaction — the same membership resolveQuerySource routes on. Asking "is any transaction
            // open on this instance?" instead would strip them from an unrelated caller, whose
            // statement then runs on the pool with neither (#4786).
            const joinsCallerTransaction = !options?.ignoreAmbientTransaction && this.IsCallerInAmbientTransaction();
            const readOnly = !!options?.readOnlyTransaction && !joinsCallerTransaction;
            const timed = timeoutMs !== undefined && !joinsCallerTransaction;
            const shouldStampUserAudit =
                skipMode === null &&
                !readOnly &&
                ShouldApplyLightweightUserAuditStamp(this, [query], options, false);
            const needsOwnConnection = readOnly || timed || ((shouldStampRLS || shouldStampUserAudit) && !joinsCallerTransaction);
            if (needsOwnConnection) {
                return await this.executeOnOwnConnection<T>(
                    query,
                    quotedQuery,
                    processedParams,
                    readOnly,
                    timeoutMs,
                    options,
                    contextUser
                );
            }
            if (options?.ignoreAmbientTransaction) {
                // A read that does not join the ambient transaction: straight to the pool (#4514).
                return await this.ExecuteObservedQuery<T>(this._connectionManager.Pool, quotedQuery, processedParams, options, contextUser);
            }
            const source = this.resolveQuerySource();
            if (joinsCallerTransaction && (this.EnableRLSSessionStamping || this.ShouldStampUserAuditOnWrites)) {
                return await this.ExecuteWithTransactionLocalRLSStamp<Array<T>, typeof source>({
                    Statements: [query],
                    ContextUser: contextUser,
                    Options: options,
                    InAmbientTransaction: true,
                    AcquireClient: async () => source,
                    RunWork: (c) => this.ExecuteObservedQuery<T>(c, quotedQuery, processedParams, options, contextUser),
                });
            }
            return await this.ExecuteObservedQuery<T>(source, quotedQuery, processedParams, options, contextUser);
        } catch (err) {
            const desc = options?.description ? ` [${options.description}]` : '';
            const paramSummary = processedParams && processedParams.length > 0
                ? ` (Parameters: ${FormatSqlParameterTypesForError(processedParams)})`
                : '';
            LogError(`PostgreSQLDataProvider.ExecuteSQL failed${desc}${paramSummary}: ${err instanceof Error ? err.message : String(err)}`);
            throw err;
        }
    }

    /**
     * The statement limit for a call that asked for `requested` milliseconds: never longer than
     * the pool's own `statement_timeout`, so a caller can shorten the limit but not lift it.
     * `undefined` when the call asked for none.
     */
    private effectiveTimeoutMs(requested: number | undefined): number | undefined {
        if (!requested || requested <= 0) return undefined;
        const poolLimit = this._connectionManager.Config?.StatementTimeoutMs;
        const ms = Math.floor(requested);
        return poolLimit && poolLimit > 0 ? Math.min(ms, poolLimit) : ms;
    }

    /**
     * Returns a connection used by {@link executeOnOwnConnection} to the pool after releasing any
     * advisory lock the statement took: a session-level advisory lock survives the transaction's
     * end, so it would otherwise stay on the pooled connection. A connection that cannot be cleaned
     * is discarded instead.
     */
    private async releaseOwnConnection(client: pg.PoolClient): Promise<void> {
        try {
            await client.query('SELECT pg_advisory_unlock_all()');
            client.release();
        } catch (err) {
            client.release(err instanceof Error ? err : new Error(String(err)));
        }
    }

    /**
     * Runs one statement on its own pooled connection inside a transaction of its own.
     *
     * - `readOnly`: `BEGIN READ ONLY … ROLLBACK`. Writes fail, and the rollback undoes any session
     *   setting the statement made, so the connection goes back to the pool unchanged.
     * - `timeoutMs`: `SET LOCAL statement_timeout` for this statement only; PostgreSQL cancels it
     *   when the limit passes. Without `readOnly` the transaction commits, so writes still land.
     *
     * Advisory locks the statement took are released before the connection goes back to the pool.
     */
    private async executeOnOwnConnection<T>(
        rawSql: string,
        quotedSql: string,
        params: unknown[] | undefined,
        readOnly: boolean,
        timeoutMs: number | undefined,
        options?: ExecuteSQLOptions,
        contextUser?: UserInfo,
    ): Promise<Array<T>> {
        const needsAdvisoryCleanup = readOnly || timeoutMs !== undefined;
        // When stamping is OFF but timeoutMs is set without readOnly, we still need a transaction
        // so SET LOCAL statement_timeout applies cleanly. The generic template handles both
        // readOnly and stamped transactions; for plain timeoutMs-only, keep BEGIN/COMMIT.
        const skipMode = GetInternalRLSSessionStampSkipMode(options);
        const shouldStampRLS = this.EnableRLSSessionStamping && skipMode === null;
        const shouldStampUserAudit =
            skipMode === null &&
            !readOnly &&
            ShouldApplyLightweightUserAuditStamp(this, [rawSql], options, false);
        const useTemplate = shouldStampRLS || shouldStampUserAudit || readOnly;
        if (useTemplate) {
            return this.ExecuteWithTransactionLocalRLSStamp<Array<T>, pg.PoolClient>({
                Statements: [rawSql],
                ContextUser: contextUser,
                Options: options,
                InAmbientTransaction: false,
                ReadOnly: readOnly,
                TimeoutMs: timeoutMs,
                AcquireClient: () => this._connectionManager.AcquireClient(),
                ReleaseClient: async (pc, destroy) => {
                    if (destroy) {
                        pc.release(new Error('PostgreSQL ROLLBACK failed; discarding pooled connection'));
                    } else if (needsAdvisoryCleanup) {
                        await this.releaseOwnConnection(pc);
                    } else {
                        pc.release();
                    }
                },
                RunWork: (pc) => this.ExecuteObservedQuery<T>(pc, quotedSql, params, options, contextUser),
            });
        }
        const client = await this._connectionManager.AcquireClient();
        let rollbackFailed = false;
        try {
            await client.query('BEGIN');
            if (timeoutMs !== undefined) {
                await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
            }
            try {
                const rows = await this.ExecuteObservedQuery<T>(client, quotedSql, params, options, contextUser);
                await client.query('COMMIT');
                return rows;
            } catch (err) {
                await client.query('ROLLBACK').catch(() => {
                    rollbackFailed = true;
                });
                throw err;
            }
        } finally {
            if (rollbackFailed) {
                client.release(new Error('PostgreSQL ROLLBACK failed; discarding pooled connection'));
            } else {
                await this.releaseOwnConnection(client);
            }
        }
    }

    /**
     * Executes multiple SQL queries on a single connection and returns an array of result arrays,
     * one per query. Overrides GenericDatabaseProvider.ExecuteSQLBatch to avoid checking out multiple
     * connections from the pool in parallel.
     *
     * - Empty `queries`: returns `[]` immediately without checking out any connection.
     * - Single query: delegates to `ExecuteSQL` and wraps in a single-element array.
     * - Multiple queries without parameters: joins statements with `\n;\n` to prevent trailing `--`
     *   comments from swallowing subsequent tokens, executing in a single network round-trip on one
     *   connection.
     * - Multiple queries with parameters: executes sequentially on the same checked-out connection.
     * - Always releases checked-out connections in a `finally` block to prevent pool starvation.
     */
    public override async ExecuteSQLBatch(
        queries: string[],
        parameters?: unknown[][] | ExecuteSQLBatchOptions,
        options?: ExecuteSQLBatchOptions | UserInfo,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>[][]> {
        if (!queries || queries.length === 0) {
            return [];
        }

        let actualParams: unknown[][] | undefined;
        let actualOptions: ExecuteSQLBatchOptions | undefined;
        let actualUser: UserInfo | undefined;

        if (Array.isArray(parameters)) {
            actualParams = parameters;
            actualOptions = options as ExecuteSQLBatchOptions | undefined;
            actualUser = contextUser;
        } else if (parameters && typeof parameters === 'object' && !('length' in parameters)) {
            actualParams = undefined;
            actualOptions = parameters as ExecuteSQLBatchOptions;
            actualUser = options as UserInfo | undefined;
        } else {
            actualParams = undefined;
            actualOptions = options as ExecuteSQLBatchOptions | undefined;
            actualUser = contextUser;
        }

        if (queries.length === 1) {
            const execOptions: ExecuteSQLOptions | undefined = actualOptions ? {
                description: actualOptions.description,
                ignoreLogging: actualOptions.ignoreLogging,
                isMutation: actualOptions.isMutation,
                ignoreAmbientTransaction: actualOptions.ignoreAmbientTransaction,
            } : undefined;
            const singleSkipMode = GetInternalRLSSessionStampSkipMode(actualOptions);
            if (execOptions && singleSkipMode !== null) {
                MarkInternalRLSSessionStampSkip(execOptions, singleSkipMode);
            }
            const singleParam = actualParams?.[0];
            const singleResult = await this.ExecuteSQL<Record<string, unknown>>(
                queries[0],
                singleParam,
                execOptions,
                actualUser,
            );
            return [singleResult];
        }

        const optionsConnectionSource = (actualOptions as ExecuteSQLOptions | undefined)?.connectionSource as {
            query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>;
            connect?: () => Promise<pg.PoolClient>;
        } | undefined;

        const joinsAmbient = !actualOptions?.ignoreAmbientTransaction && this.IsCallerInAmbientTransaction();
        if (joinsAmbient) {
            if (optionsConnectionSource) {
                this.AssertAmbientTransactionUsable();
            } else {
                this.requireAmbientTransactionClient();
            }
        }

        const connectionSourceIsPool = Boolean(optionsConnectionSource && typeof optionsConnectionSource.connect === 'function');
        const inAmbientOrBareClient = joinsAmbient || Boolean(optionsConnectionSource && !connectionSourceIsPool);
        const shouldRelease = !inAmbientOrBareClient;
        const batchOptionsWithDesc = {
            ...(actualOptions ?? {}),
            description: actualOptions?.description ?? 'ExecuteSQLBatch',
        };
        const batchSkipMode = GetInternalRLSSessionStampSkipMode(actualOptions);
        if (batchSkipMode !== null) {
            MarkInternalRLSSessionStampSkip(batchOptionsWithDesc, batchSkipMode);
        }

        type BatchClient = {
            query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>;
            release?: (err?: Error | boolean) => void;
            escapeLiteral?: (str: string) => string;
        };

        return this.ExecuteWithTransactionLocalRLSStamp<Record<string, unknown>[][], BatchClient>({
            Statements: queries,
            ContextUser: actualUser,
            Options: batchOptionsWithDesc,
            InAmbientTransaction: inAmbientOrBareClient,
            AcquireClient: async (): Promise<BatchClient> => {
                if (optionsConnectionSource) {
                    return connectionSourceIsPool
                        ? await optionsConnectionSource.connect!()
                        : optionsConnectionSource;
                }
                if (joinsAmbient) {
                    return this.requireAmbientTransactionClient();
                }
                return await this._connectionManager.AcquireClient();
            },
            ReleaseClient: shouldRelease
                ? async (pc, destroy) => {
                    if (destroy) {
                        pc.release?.(new Error('PostgreSQL batch ROLLBACK failed; discarding pooled connection'));
                    } else if (
                        (this.EnableRLSSessionStamping || ShouldApplyLightweightUserAuditStamp(this, queries, actualOptions, false)) &&
                        batchSkipMode === null
                    ) {
                        pc.release?.();
                    } else {
                        await this.releaseOwnConnection(pc as pg.PoolClient);
                    }
                }
                : undefined,
            RunWork: async (pgClient) => {
                const hasParams = actualParams !== undefined && actualParams.some((p) => p && p.length > 0);
                return hasParams
                    ? await this.executeSequentialBatchOnClient(pgClient, queries, actualParams, actualOptions, actualUser)
                    : await this.executeMultiStatementBatchOnClient(pgClient, queries, actualOptions, actualUser);
            },
        });
    }

    private async executeSequentialBatchOnClient(
        client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }> },
        queries: string[],
        parameters: unknown[][] | undefined,
        options: ExecuteSQLBatchOptions | undefined,
        contextUser: UserInfo | undefined,
    ): Promise<Record<string, unknown>[][]> {
        const results: Record<string, unknown>[][] = [];
        for (let i = 0; i < queries.length; i++) {
            const q = queries[i];
            const p = parameters?.[i];
            const quotedQuery = this.AutoQuoteIdentifiers(q);
            const processedParams = PGQueryParameterProcessor.ProcessParameters(p);
            const execOptions: ExecuteSQLOptions | undefined = options ? {
                description: options.description ? `${options.description} [${i + 1}/${queries.length}]` : undefined,
                ignoreLogging: options.ignoreLogging,
                isMutation: options.isMutation,
                ignoreAmbientTransaction: options.ignoreAmbientTransaction,
            } : undefined;
            const rows = await this.ExecuteObservedQuery<Record<string, unknown>>(
                client,
                quotedQuery,
                processedParams,
                execOptions,
                contextUser,
            );
            results.push(rows);
        }
        return results;
    }

    private async executeMultiStatementBatchOnClient(
        client: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
        queries: string[],
        options: ExecuteSQLBatchOptions | undefined,
        contextUser: UserInfo | undefined,
    ): Promise<Record<string, unknown>[][]> {
        const quotedQueries = queries.map((q) => this.AutoQuoteIdentifiers(q));
        const formattedQueries = quotedQueries.map((q) => {
            const trimmed = q.trim();
            return trimmed.endsWith(';') ? `${trimmed}\n` : `${trimmed}\n;\n`;
        });
        const combinedSql = formattedQueries.join('');
        const startTime = performance.now();
        try {
            const rawResult = await client.query(combinedSql);
            const durationMs = performance.now() - startTime;
            const resultSets: Array<{ rows?: unknown[]; rowCount?: number | null }> = Array.isArray(rawResult)
                ? (rawResult as Array<{ rows?: unknown[]; rowCount?: number | null }>)
                : [rawResult as { rows?: unknown[]; rowCount?: number | null }];

            const totalRowCount = resultSets.reduce(
                (sum, r) => sum + (Array.isArray(r?.rows) ? r.rows.length : (typeof r?.rowCount === 'number' ? r.rowCount : 0)),
                0,
            );

            if (!options?.ignoreLogging && !IsDiagnosticCaptureSuppressed() && GenericDatabaseProvider.HasSqlObservers()) {
                GenericDatabaseProvider.NotifySqlObservers({
                    ts: Date.now(),
                    sql: combinedSql,
                    parameterSummaries: [],
                    durationMs,
                    rowCount: totalRowCount,
                    isMutation: options?.isMutation ?? false,
                    description: options?.description ?? 'ExecuteSQLBatch',
                    diagnosticContext: GetDiagnosticContext(),
                    ignoreLogging: options?.ignoreLogging,
                });
            }

            if (!options?.ignoreLogging && this.HasActiveSqlLoggingSessions) {
                await this._logSqlStatement(
                    combinedSql,
                    undefined,
                    options?.description ?? 'ExecuteSQLBatch',
                    options?.ignoreLogging ?? false,
                    options?.isMutation ?? false,
                    undefined,
                    contextUser,
                );
            }

            if (Array.isArray(rawResult)) {
                return resultSets.map((r) => ((r?.rows ?? []) as Record<string, unknown>[]));
            }

            return queries.map(() => ((resultSets[0]?.rows ?? []) as Record<string, unknown>[]));
        } catch (err) {
            const durationMs = performance.now() - startTime;
            if (!options?.ignoreLogging && !IsDiagnosticCaptureSuppressed() && GenericDatabaseProvider.HasSqlObservers()) {
                GenericDatabaseProvider.NotifySqlObservers({
                    ts: Date.now(),
                    sql: combinedSql,
                    parameterSummaries: [],
                    durationMs,
                    rowCount: 0,
                    isMutation: options?.isMutation ?? false,
                    errorMessage: err instanceof Error ? err.message : String(err),
                    description: options?.description ?? 'ExecuteSQLBatch',
                    diagnosticContext: GetDiagnosticContext(),
                    ignoreLogging: options?.ignoreLogging,
                });
            }
            const desc = options?.description ? ` [${options.description}]` : '';
            LogError(`PostgreSQLDataProvider.ExecuteSQLBatch failed${desc}: ${err instanceof Error ? err.message : String(err)}`);
            throw err;
        }
    }

    /**
     * Executes server cache status checks for multiple views in a single UNION ALL query
     * over 1 network round-trip instead of K separate pool connections.
     * If any query has bound parameters or the UNION ALL query fails, falls back to the
     * base class per-item execution.
     */
    protected override async getBatchedServerCacheStatus(
        items: Array<{
            index: number;
            item: RunViewWithCacheCheckParams;
            entityInfo: EntityInfo;
            whereSQL: string;
            queryParameters?: RowFilterBoundParameter[];
        }>,
        contextUser?: UserInfo,
    ): Promise<Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>> {
        const results = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>();
        if (!items || items.length === 0) {
            return results;
        }

        // Parameterized cache status queries fall back to individual execution
        if (items.some((it) => it.queryParameters && it.queryParameters.length > 0)) {
            return await super.getBatchedServerCacheStatus(items, contextUser);
        }

        const validItems: Array<{
            index: number;
            entityInfo: EntityInfo;
            effectiveTarget: { viewName: string; schemaName: string };
            whereSQL: string;
        }> = [];

        for (const entry of items) {
            const { index, item, entityInfo, whereSQL } = entry;
            try {
                const effectiveTarget = await this.resolveEffectiveBaseViewTarget(entityInfo, item.params, contextUser);
                validItems.push({
                    index,
                    entityInfo,
                    effectiveTarget,
                    whereSQL,
                });
            } catch (err) {
                results.set(index, {
                    success: false,
                    errorMessage: err instanceof Error ? err.message : String(err),
                });
            }
        }

        if (validItems.length === 0) {
            return results;
        }

        const branches = validItems.map(({ index, entityInfo, effectiveTarget, whereSQL }) => {
            const schema = effectiveTarget.schemaName || entityInfo.SchemaName || this._schemaName;
            const view = effectiveTarget.viewName;
            const from = `FROM ${this.QuoteSchemaAndView(schema, view)}${whereSQL ? ' WHERE ' + whereSQL : ''}`;
            const hasUpdatedAt = entityInfo.Fields?.some((f) => f.IsUpdatedAtField);
            const maxUpdatedCol = hasUpdatedAt
                ? `MAX(${this.QuoteIdentifier('__mj_UpdatedAt')})::timestamptz`
                : 'CAST(NULL AS timestamptz)';
            return `SELECT ${index} AS "ItemIndex", COUNT(*) AS "TotalRows", ${maxUpdatedCol} AS "MaxUpdatedAt" ${from}`;
        });

        const unionSql = branches.map((b) => `(${b})`).join('\nUNION ALL\n');

        try {
            const rows = await this.ExecuteSQL<Record<string, unknown>>(
                unionSql,
                undefined,
                { description: 'Batched server cache status check', ignoreLogging: true },
                contextUser,
            );

            const rowMap = new Map<number, Record<string, unknown>>();
            for (const row of rows) {
                const idx = Number(row['ItemIndex']);
                rowMap.set(idx, row);
            }

            for (const { index } of validItems) {
                const row = rowMap.get(index);
                if (row) {
                    const totalRows = Number(row['TotalRows'] ?? 0);
                    const rawUpdatedAt = row['MaxUpdatedAt'];
                    const maxUpdatedAt = rawUpdatedAt
                        ? new Date(rawUpdatedAt as Date | string).toISOString()
                        : undefined;
                    results.set(index, {
                        success: true,
                        rowCount: totalRows,
                        maxUpdatedAt,
                    });
                } else {
                    results.set(index, { success: true, rowCount: 0, maxUpdatedAt: undefined });
                }
            }
        } catch {
            // One bad view or error fails the UNION ALL batch.
            // Fall back to super (individual queries) so a single bad entity doesn't break the entire sweep.
            return await super.getBatchedServerCacheStatus(items, contextUser);
        }

        return results;
    }

    /**
     * Describes the result set of `sqlText`: it runs as `SELECT * FROM (<sql>) _q LIMIT 0` on a
     * connection of its own, inside a read-only transaction that is always rolled back, with JIT
     * off and a statement timeout, so no row is read and nothing it does persists. The sources
     * come from the row description's table and column numbers. The SQL is auto-quoted as
     * {@link ExecuteSQL} would quote it, so the description is of the statement that would run.
     */
    public override async DescribeStatement(sqlText: string, contextUser?: UserInfo): Promise<DescribeStatementResult> {
        try {
            return await this.describeInReadOnlyTransaction(DescribeWrapperSQL(this.AutoQuoteIdentifiers(sqlText)), contextUser);
        } catch (e) {
            return DescribeStatementFailure(e instanceof Error ? e.message : String(e));
        }
    }

    /** Runs the describe wrapper and its catalog lookup in a read-only transaction that is rolled back. */
    private async describeInReadOnlyTransaction(
        wrapper: string,
        contextUser?: UserInfo
    ): Promise<DescribeStatementResult> {
        const describeTimeoutMs = this.effectiveTimeoutMs(POSTGRESQL_DESCRIBE_TIMEOUT_MS) ?? POSTGRESQL_DESCRIBE_TIMEOUT_MS;
        return this.ExecuteWithTransactionLocalRLSStamp<DescribeStatementResult, pg.PoolClient>({
            Statements: [wrapper],
            ContextUser: contextUser,
            Options: { description: 'DescribeStatement' },
            InAmbientTransaction: false,
            ReadOnly: true,
            CommitOnSuccess: false,
            TimeoutMs: describeTimeoutMs,
            AcquireClient: () => this._connectionManager.AcquireClient(),
            ReleaseClient: async (c, destroy) => {
                if (destroy) {
                    c.release(new Error('PostgreSQL DescribeStatement ROLLBACK failed; discarding pooled connection'));
                } else {
                    await this.releaseOwnConnection(c);
                }
            },
            BeforeWorkInTransaction: async (c) => {
                await c.query('SET LOCAL jit = off');
            },
            RunWork: async (c) => {
                const fields = (await c.query(wrapper)).fields.map(FieldDescriptionOf);
                const catalog = fields.length === 0
                    ? { rows: [] as PostgreSQLDescribeCatalogRow[] }
                    : await c.query<PostgreSQLDescribeCatalogRow>(POSTGRESQL_DESCRIBE_CATALOG_SQL, DescribeCatalogParameters(fields));
                return MapPostgreSQLDescribeFields(fields, catalog.rows);
            },
        });
    }

    // ─── Colocated vector host (IColocatedVectorHost) ────────────────
    // Lets a colocated vector provider (e.g. PgVectorColocated) store and query vectors
    // in THIS database, reusing this connection — and, when a transaction is open, the
    // same transaction — instead of opening a separate pool to a remote vector store.

    public get ColocatedDialect(): DatabasePlatform {
        return 'postgresql';
    }

    public get ColocatedSchema(): string {
        return this._schemaName;
    }

    /**
     * Execute a parameterized statement for a colocated vector provider against this
     * connection. Uses the transaction client when the caller is part of the open transaction
     * (so vector writes commit/rollback with the entity write), otherwise the shared pool — an
     * unrelated caller on a shared instance must not join it (#4786). Placeholders use PG's
     * native `$1..$n`. Deliberately bypasses {@link ExecuteSQL}'s PascalCase auto-quoting — the
     * vector provider emits its own correctly-quoted SQL.
     */
    public async RunColocatedSQL<T = Record<string, unknown>>(sql: string, params?: ReadonlyArray<unknown>): Promise<T[]> {
        const paramArray = params ? [...params] : undefined;
        if (this.EnableRLSSessionStamping) {
            const inAmbient = this.IsCallerInAmbientTransaction();
            const ambientClient = inAmbient ? this.requireAmbientTransactionClient() : null;
            type ColocatedClient = pg.PoolClient | pg.Pool;
            return this.ExecuteWithTransactionLocalRLSStamp<Array<T>, ColocatedClient>({
                Statements: [sql],
                ContextUser: undefined,
                Options: { description: 'RunColocatedSQL' },
                InAmbientTransaction: inAmbient,
                AcquireClient: async (): Promise<ColocatedClient> =>
                    ambientClient ?? await this._connectionManager.AcquireClient(),
                ReleaseClient: inAmbient
                    ? undefined
                    : (c, destroy) => {
                        if ('release' in c && typeof c.release === 'function') {
                            if (destroy) {
                                c.release(new Error('PostgreSQL colocated ROLLBACK failed; discarding client'));
                            } else {
                                c.release();
                            }
                        }
                    },
                RunWork: (c) => this.ExecuteObservedQuery<T>(c, sql, paramArray, { description: 'RunColocatedSQL' }),
            });
        }
        const source = this.resolveQuerySource();
        return await this.ExecuteObservedQuery<T>(
            source,
            sql,
            paramArray,
            { description: 'RunColocatedSQL' },
        );
    }

    /**
     * Returns the active transaction client for an ambient transaction member, throwing
     * {@link DoomedTransactionError} if the transaction is doomed or its physical handle is gone.
     */
    private requireAmbientTransactionClient(): pg.PoolClient {
        this.AssertAmbientTransactionUsable();
        if (!this._transaction) {
            throw new DoomedTransactionError(
                'Ambient transaction handle is no longer active; cannot execute statement on the shared pool'
            );
        }
        return this._transaction;
    }

    /**
     * Where a statement runs: the transaction client when the caller is part of the open transaction,
     * otherwise the pool — an unrelated caller on a shared instance must not join it (#4786).
     */
    private resolveQuerySource(): pg.PoolClient | pg.Pool {
        if (!this.IsCallerInAmbientTransaction()) {
            return this._connectionManager.Pool;
        }
        return this.requireAmbientTransactionClient();
    }

    // ─── Transaction Management ──────────────────────────────────────

    public override get IsInTransaction(): boolean {
        return this._transaction !== null;
    }

    protected override get HasPhysicalTransaction(): boolean {
        return this._transaction !== null;
    }

    protected override SavepointName(n: number): string {
        return `mj_sp_${n}`;
    }

    protected override async BeginPhysicalTransaction(): Promise<void> {
        if (this._transaction) {
            throw new Error('Transaction state corrupted: BeginPhysicalTransaction with an existing handle');
        }
        // Acquire and BEGIN on a LOCAL client, publishing only once the transaction
        // is genuinely open. A client published before BEGIN succeeds silently runs
        // statements OUTSIDE the transaction.
        const client = await this._connectionManager.AcquireClient();
        try {
            await client.query('BEGIN');
        } catch (e) {
            try { client.release(); } catch { /* swallow — surfacing the primary error */ }
            throw e;
        }
        this._transaction = client;
    }

    protected override async CommitPhysicalTransaction(): Promise<void> {
        if (!this._transaction) {
            throw new Error('No active transaction to commit.');
        }
        const client = this._transaction;
        // On COMMIT failure leave the client published so AbandonPhysicalTransaction can ROLLBACK then release.
        const result = await client.query('COMMIT');
        this._transaction = null;
        client.release();
        // COMMIT on a transaction an earlier statement aborted does not fail: PostgreSQL rolls it back
        // and answers ROLLBACK. Reporting that as a commit would tell the caller its writes persisted.
        if (result?.command === 'ROLLBACK') {
            throw new DoomedTransactionError(
                'PostgreSQL rolled the transaction back instead of committing it: an earlier statement in it failed, so none of its writes persisted',
            );
        }
    }

    protected override async RollbackPhysicalTransaction(): Promise<void> {
        if (!this._transaction) {
            throw new Error('No active transaction to rollback.');
        }
        const client = this._transaction;
        this._transaction = null;
        let rollbackFailed = false;
        let rollbackErr: unknown;
        try {
            await client.query('ROLLBACK');
        } catch (e) {
            rollbackFailed = true;
            rollbackErr = e;
            throw e;
        } finally {
            if (rollbackFailed) {
                client.release(rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr)));
            } else {
                client.release();
            }
        }
    }

    protected override async AbandonPhysicalTransaction(): Promise<void> {
        if (!this._transaction) {
            return;
        }
        const client = this._transaction;
        this._transaction = null;
        this.markDoomed();
        let rollbackFailed = false;
        let rollbackErr: unknown;
        try {
            await client.query('ROLLBACK');
        } catch (e) {
            rollbackFailed = true;
            rollbackErr = e;
        }
        try {
            if (rollbackFailed) {
                client.release(rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr)));
            } else {
                client.release();
            }
        } catch { /* swallow — surfacing the primary error */ }
    }

    protected override async OnBeginFailedAtDepthZero(): Promise<void> {
        if (!this._transaction) {
            return;
        }
        const client = this._transaction;
        this._transaction = null;
        let rollbackErr: unknown;
        try { await client.query('ROLLBACK'); } catch (e) { rollbackErr = e; }
        try {
            if (rollbackErr) {
                client.release(rollbackErr as Error);
            } else {
                client.release();
            }
        } catch { /* swallow — surfacing the primary error */ }
    }

    /**
     * Returns the currently active `pg.PoolClient` transaction handle managed by this provider,
     * or `null` when no physical transaction is open.
     */
    public get ActiveTransactionClient(): pg.PoolClient | null {
        return this._transaction;
    }

    async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        return new PostgreSQLTransactionGroup(this);
    }

    protected override BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `LIMIT ${maxRows} OFFSET ${startRow}`;
    }

    protected override BuildNonPaginatedLimitSQL(maxRows: number): string {
        return `LIMIT ${maxRows}`;
    }

    /**
     * PostgreSQL per-field search predicate. The base (SQL Server) form emits
     * `N'...'` string literals and `ESCAPE '\'` on LIKE — both invalid on PostgreSQL
     * (`N'...'` is not a PG literal prefix, and the auto-quoting wraps the bare `ESCAPE`
     * keyword, producing `syntax error at or near "ESCAPE"`). PostgreSQL's default
     * backslash-escape behavior in LIKE makes the explicit ESCAPE clause unnecessary,
     * so we emit plain quoted literals with no `N` prefix and no `ESCAPE`.
     *
     * Matching is case-insensitive (`ILIKE`), as it is on SQL Server under its default
     * case-insensitive collation: a user searching for "acme" must find "Acme Corp" on both
     * platforms. `Exact` uses `ILIKE` without wildcards for the same reason, with the term's
     * LIKE metacharacters escaped so they match literally.
     */
    protected override buildPerFieldSearchPredicate(field: EntityFieldInfo, escapedTerm: string, rawSafeTerm: string): string {
        if (field.UserSearchParamFormatAPI && field.UserSearchParamFormatAPI.length > 0) {
            // Function replacement: the term is end-user input, so `$&`/`` $` ``/`$'`/`$$`
            // in it must be data, not splice directives. See issue #3171.
            return field.UserSearchParamFormatAPI.replace('{0}', () => rawSafeTerm);
        }
        if (!this.isTextSearchableType(field)) return '';
        const pred = (field.UserSearchPredicateAPI ?? 'Contains').trim();
        switch (pred) {
            case 'Exact':
                return ` ILIKE '${escapedTerm}'`;
            case 'BeginsWith':
                return ` ILIKE '${escapedTerm}%'`;
            case 'EndsWith':
                return ` ILIKE '%${escapedTerm}'`;
            case 'Contains':
            default:
                return ` ILIKE '%${escapedTerm}%'`;
        }
    }

    /**
     * Also accepts a declared column of no recorded length, and a foreign-key name that copies one.
     * Their expressions return `text` on PostgreSQL however short the values are, so the length does
     * not mark a large column here, as it does for a stored one.
     */
    protected override isTextSearchableType(field: EntityFieldInfo): boolean {
        if (super.isTextSearchableType(field)) return true;
        return field.Length === -1 && field.Type?.toLowerCase() === 'nvarchar' && field.DeclaredColumnRecord.Kind === 'Valid';
    }

    /**
     * Transforms user-provided SQL clauses (ExtraFilter, OrderBy) to quote
     * mixed-case identifiers and convert [bracket] notation for PostgreSQL.
     * Also coerces SQL Server bit literals (`= 1` / `= 0`) on boolean fields
     * to PG boolean literals (`= TRUE` / `= FALSE`), since hand-written
     * filters across the codebase (engines, dashboards, agents) use SQL
     * Server's bit-as-integer convention. Without this, PG rejects the
     * comparison with `operator does not exist: boolean = integer`.
     */
    protected override TransformExternalSQLClause(clause: string, entityInfo: EntityInfo): string {
        if (!clause || clause.length === 0) return clause;
        const quoted = this.quoteIdentifiersInSQL(clause, entityInfo);
        // Translate SQL Server date/time functions AFTER identifier quoting so the
        // injected PG idioms (`AT TIME ZONE`, `INTERVAL`) are not re-quoted.
        const dialectFns = this.TranslateTSQLDateFunctions(quoted);
        const result = this.coerceBooleanLiteralsInSQL(dialectFns, entityInfo);
        this.assertTransformAddsNoCode(clause, result);
        return result;
    }

    /** Words the clause rewrites can add to the code of a clause. */
    private static readonly REWRITE_WORDS: ReadonlySet<string> = new Set([
        'NOW', 'AT', 'TIME', 'ZONE', 'CURRENT_TIMESTAMP', 'INTERVAL', 'TRUE', 'FALSE',
        'CASE', 'WHEN', 'IS', 'NULL', 'THEN', 'PG_INPUT_IS_VALID', 'TEXT', 'AND',
        'LEFT', 'BTRIM', 'IN', 'ELSE', 'END', 'JSONB_TYPEOF', 'JSONB', 'ARRAY', 'TO_CHAR',
    ]);

    /**
     * Throws when `after` introduces a code word that is neither a rewrite word nor already in
     * `before`, or when either text cannot be read as PostgreSQL SQL. When `ISJSON` / `JSON_VALUE`
     * are absent, also checks that the remaining code words of `after` stay an ordered subsequence
     * of `before` (those two rewrites legitimately repeat their expression argument inside `CASE`).
     */
    private assertTransformAddsNoCode(before: string, after: string): void {
        const had = this.codeWordSequence(before);
        const has = this.codeWordSequence(after);
        if (!had || !has) {
            throw new Error('Invalid SQL clause: the text cannot be read as PostgreSQL SQL');
        }
        const hadSet = new Set(had);
        if (hadSet.has('ISJSON') || hadSet.has('JSON_VALUE')) {
            for (const word of has) {
                if (PostgreSQLDataProvider.REWRITE_WORDS.has(word)) continue;
                if (!hadSet.has(word)) {
                    throw new Error('Invalid SQL clause: the PostgreSQL rewrite changed which text is code');
                }
            }
            return;
        }
        let next = 0;
        for (const word of has) {
            if (PostgreSQLDataProvider.REWRITE_WORDS.has(word)) continue;
            while (next < had.length && had[next] !== word) next++;
            if (next === had.length) {
                throw new Error('Invalid SQL clause: the PostgreSQL rewrite changed which text is code');
            }
            next++;
        }
    }

    /** Each unquoted word (upper case) PostgreSQL reads as code, in order, or null when the text cannot be read. */
    private codeWordSequence(sql: string): string[] | null {
        const scan = ScanSQLForScreening(sql, 'postgresql');
        if (!scan.Classified) return null;
        return scan.Tokens.filter((t) => t.Kind === 'word').map((t) => t.Text.toUpperCase());
    }

    /**
     * Applies `rewrite` to each run of code between string literals, quoted identifiers and
     * comments. Literal text is kept as written. Text PostgreSQL cannot read is returned unchanged.
     */
    private rewriteCodeOnly(sql: string, rewrite: (code: string) => string): string {
        const scan = ScanSQLForScreening(sql, 'postgresql');
        if (!scan.Classified) return sql;
        let out = '';
        let cursor = 0;
        for (const span of scan.Spans) {
            out = this.joinWithoutMerging(out, rewrite(sql.slice(cursor, span.Start)));
            out = this.joinWithoutMerging(out, sql.slice(span.Start, span.End));
            cursor = span.End;
        }
        return this.joinWithoutMerging(out, rewrite(sql.slice(cursor)));
    }

    /**
     * Joins two pieces of SQL. When the first ends with `"` and the second starts with one, a
     * space goes between them, so two quoted identifiers never read as one with a `""` escape.
     */
    private joinWithoutMerging(left: string, right: string): string {
        return left.endsWith('"') && right.startsWith('"') ? `${left} ${right}` : left + right;
    }

    /**
     * Translates the SQL Server scalar functions that show up in hand-written
     * `ExtraFilter` / `OrderBy` clauses across the codebase into their PostgreSQL
     * equivalents. PG 14–16 has no `GETUTCDATE`/`GETDATE`/`DATEADD`/`ISJSON`/`JSON_VALUE`
     * or SQL Server `CONVERT(..., 126|127)` and there is no shim function, so an
     * untranslated clause errors on PG. This is the framework backstop — app-layer
     * call sites should prefer dialect-neutral literals, but any clause that still
     * carries these forms is rewritten here:
     *   - `GETUTCDATE()`                      -> `(NOW() AT TIME ZONE 'UTC')`
     *   - `SYSDATETIMEOFFSET()`               -> `NOW()`
     *   - `GETDATE()`                         -> `CURRENT_TIMESTAMP`
     *   - `ISJSON(expr)`                      -> `pg_input_is_valid((expr)::text, 'jsonb')` (object/array guard matching SQL Server `ISJSON`; PG 16+)
     *   - `JSON_VALUE(expr, '$.a.b')`         -> scalar-only JSONB extraction casting `(CASE WHEN pg_input_is_valid((expr)::text, 'jsonb') AND left(btrim((expr)::text), 1) IN ('{', '[') THEN (expr)::text ELSE NULL END)::jsonb` so both columns and malformed literals (`'{oops'`) never fail at plan time (Findings 170, 182 & 187)
     *   - `CONVERT(VARCHAR(...), expr, 126)`  -> `to_char((expr), 'YYYY-MM-DD"T"HH24:MI:SS')`
     *   - `CONVERT(VARCHAR(...), expr, 127)`  -> `to_char((expr), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
     *   - `DATEADD(unit, n, expr)`            -> `(expr + (n) * INTERVAL '1 <pg-unit>')`
     *
     * Public so it can be unit-tested directly (same convention as `AutoQuoteIdentifiers`).
     */
    public TranslateTSQLDateFunctions(sql: string): string {
        if (!sql || sql.length === 0) return sql;
        // Zero-arg "now" variants first, so inner expressions of CONVERT/DATEADD
        // are already PG-native before outer rewrites walk them.
        let out = /\b(?:GETUTCDATE|SYSDATETIMEOFFSET|GETDATE)\s*\(/i.test(sql)
            ? this.rewriteCodeOnly(sql, (code) => code
                .replace(/\bGETUTCDATE\s*\(\s*\)/gi, "(NOW() AT TIME ZONE 'UTC')")
                .replace(/\bSYSDATETIMEOFFSET\s*\(\s*\)/gi, 'NOW()')
                .replace(/\bGETDATE\s*\(\s*\)/gi, 'CURRENT_TIMESTAMP'))
            : sql;
        out = this.translateIsJson(out);
        out = this.translateJsonValue(out);
        out = this.translateConvertIsoUtc(out);
        out = this.translateDateAdd(out);
        return out;
    }

    /** @deprecated Use {@link TranslateTSQLDateFunctions}. */
    public translateTSQLDateFunctions(sql: string): string {
        return this.TranslateTSQLDateFunctions(sql);
    }

    /**
     * Scans `sql` once with the PostgreSQL screening tokenizer and returns a span-end map for
     * `splitBalancedArgs` plus an amortized O(1) lookup for whether a monotonically increasing
     * character index lies inside a string literal, quoted identifier, or comment.
     * Returns null when `sql` cannot be classified as PostgreSQL SQL.
     */
    private createSpanLookup(sql: string): {
        spanEnds: Map<number, number>;
        containingSpanEnd: (index: number) => number | null;
    } | null {
        const scan = ScanSQLForScreening(sql, 'postgresql');
        if (!scan.Classified) return null;
        const spans = scan.Spans;
        const spanEnds = new Map<number, number>(spans.map((s) => [s.Start, s.End]));
        let spanIdx = 0;
        const containingSpanEnd = (index: number): number | null => {
            while (spanIdx < spans.length && spans[spanIdx].End <= index) {
                spanIdx++;
            }
            if (spanIdx < spans.length && index >= spans[spanIdx].Start && index < spans[spanIdx].End) {
                return spans[spanIdx].End;
            }
            return null;
        };
        return { spanEnds, containingSpanEnd };
    }

    /**
     * Rewrites single-argument SQL Server `ISJSON(expr)` in a single O(N) pass using PostgreSQL 16's
     * built-in non-throwing `pg_input_is_valid((expr)::text, 'jsonb')` (matching `get-agent-run-tree.pg.sql`
     * already shipped in core MJ), plus an object/array delimiter check matching SQL Server's `ISJSON`
     * semantics (returns `NULL` for `NULL`, `1` for valid JSON objects/arrays, `0` for malformed strings
     * or bare JSON scalars; Finding 170). Only calls in code are rewritten.
     */
    private translateIsJson(sql: string): string {
        if (!/\bISJSON\s*\(/i.test(sql)) return sql;
        const lookup = this.createSpanLookup(sql);
        if (!lookup) return sql;
        const re = /\bISJSON\s*\(/gi;
        let result = '';
        let cursor = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(sql)) !== null) {
            const insideEnd = lookup.containingSpanEnd(m.index);
            if (insideEnd !== null) {
                re.lastIndex = insideEnd;
                continue;
            }
            const openParen = m.index + m[0].length - 1;
            const parsed = this.splitBalancedArgs(sql, openParen, lookup.spanEnds);
            if (!parsed || parsed.args.length !== 1) {
                continue;
            }
            const expr = this.translateIsJson(this.trimSpacesAndTabs(parsed.args[0]));
            if (expr.trim().length === 0) {
                continue;
            }
            const replacement = `(CASE WHEN (${expr}) IS NULL THEN NULL WHEN pg_input_is_valid((${expr})::text, 'jsonb') AND left(btrim((${expr})::text), 1) IN ('{', '[') THEN 1 ELSE 0 END)`;
            result += sql.slice(cursor, m.index) + replacement;
            cursor = parsed.end + 1;
            re.lastIndex = parsed.end + 1;
        }
        result += sql.slice(cursor);
        return result;
    }

    /**
     * Rewrites `JSON_VALUE(expr, '$.key1.key2')` in a single O(N) pass into a planner-safe,
     * scalar-only PostgreSQL JSONB extraction matching SQL Server `JSON_VALUE` semantics: returns
     * text for JSON string/number/boolean scalars and `NULL` for JSON objects, JSON arrays, JSON
     * `null`, missing paths, malformed text, bare JSON scalars, or SQL `NULL` input (never
     * regex-based; Findings 170 & 182). Only calls in code are rewritten.
     *
     * Complex JSON paths outside simple dot-separated object keys are left verbatim.
     */
    private translateJsonValue(sql: string): string {
        if (!/\bJSON_VALUE\s*\(/i.test(sql)) return sql;
        const lookup = this.createSpanLookup(sql);
        if (!lookup) return sql;
        const re = /\bJSON_VALUE\s*\(/gi;
        let result = '';
        let cursor = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(sql)) !== null) {
            const insideEnd = lookup.containingSpanEnd(m.index);
            if (insideEnd !== null) {
                re.lastIndex = insideEnd;
                continue;
            }
            const openParen = m.index + m[0].length - 1;
            const parsed = this.splitBalancedArgs(sql, openParen, lookup.spanEnds);
            if (!parsed || parsed.args.length !== 2) {
                continue;
            }
            const pathMatch = /^N?'\$\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)'$/i.exec(parsed.args[1].trim());
            if (!pathMatch) {
                continue;
            }
            const expr = this.translateJsonValue(this.trimSpacesAndTabs(parsed.args[0]));
            if (expr.trim().length === 0) {
                continue;
            }
            const arrayElements = pathMatch[1].split('.').map((seg) => `'${seg}'`).join(', ');
            const safeJsonb = `(CASE WHEN pg_input_is_valid((${expr})::text, 'jsonb') AND left(btrim((${expr})::text), 1) IN ('{', '[') THEN (${expr})::text ELSE NULL END)::jsonb`;
            const replacement = `(CASE WHEN jsonb_typeof((${safeJsonb} #> ARRAY[${arrayElements}])) IN ('object', 'array', 'null') THEN NULL ELSE (${safeJsonb} #>> ARRAY[${arrayElements}]) END)`;
            result += sql.slice(cursor, m.index) + replacement;
            cursor = parsed.end + 1;
            re.lastIndex = parsed.end + 1;
        }
        result += sql.slice(cursor);
        return result;
    }

    /**
     * Rewrites SQL Server ISO-8601 `CONVERT(VARCHAR(n), expr, 126|127)` into PostgreSQL `to_char(...)`
     * (compatible with PostgreSQL 14, 15, and 16+). Other `CONVERT` forms are left verbatim.
     * Only calls in code are rewritten.
     */
    private translateConvertIsoUtc(sql: string): string {
        if (!/\bCONVERT\s*\(/i.test(sql)) return sql;
        const lookup = this.createSpanLookup(sql);
        if (!lookup) return sql;
        const re = /\bCONVERT\s*\(/gi;
        let result = '';
        let cursor = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(sql)) !== null) {
            const insideEnd = lookup.containingSpanEnd(m.index);
            if (insideEnd !== null) {
                re.lastIndex = insideEnd;
                continue;
            }
            const openParen = m.index + m[0].length - 1;
            const parsed = this.splitBalancedArgs(sql, openParen, lookup.spanEnds);
            if (!parsed || parsed.args.length !== 3) {
                continue;
            }
            const targetType = parsed.args[0].trim().replace(/^"|"$/g, '');
            if (!/^N?VARCHAR(?:\s*\(\s*\d+\s*\))?$/i.test(targetType)) {
                continue;
            }
            const style = parsed.args[2].trim();
            if (style !== '126' && style !== '127') {
                continue;
            }
            const expr = this.translateConvertIsoUtc(this.trimSpacesAndTabs(parsed.args[1]));
            if (expr.trim().length === 0) {
                continue;
            }
            const formatMask = style === '127' ? `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'` : `'YYYY-MM-DD"T"HH24:MI:SS'`;
            const replacement = `to_char((${expr}), ${formatMask})`;
            result += sql.slice(cursor, m.index) + replacement;
            cursor = parsed.end + 1;
            re.lastIndex = parsed.end + 1;
        }
        result += sql.slice(cursor);
        return result;
    }

    /**
     * Rewrites every `DATEADD(unit, n, expr)` occurrence using balanced-paren
     * argument parsing (the 3rd argument can itself contain parentheses and even
     * a nested `DATEADD`). Unknown date-parts or unparseable calls are left
     * verbatim rather than guessed. Only calls in code are rewritten; string
     * literals, quoted identifiers and comments stay whole. Text PostgreSQL
     * cannot read is returned unchanged.
     */
    private translateDateAdd(sql: string): string {
        if (!/\bDATEADD\s*\(/i.test(sql)) return sql;
        const lookup = this.createSpanLookup(sql);
        if (!lookup) return sql;
        const re = /\bDATEADD\s*\(/gi;
        let result = '';
        let cursor = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(sql)) !== null) {
            const insideEnd = lookup.containingSpanEnd(m.index);
            if (insideEnd !== null) {
                re.lastIndex = insideEnd;
                continue;
            }
            const openParen = m.index + m[0].length - 1; // index of '('
            const parsed = this.splitBalancedArgs(sql, openParen, lookup.spanEnds);
            if (!parsed || parsed.args.length !== 3) {
                continue; // can't parse — leave this occurrence verbatim
            }
            const pgUnit = this.mapDatePartToPGUnit(parsed.args[0]);
            if (!pgUnit) {
                continue; // unknown unit — leave verbatim
            }
            // Trim only spaces and tabs: a line break can end a `--` comment.
            const n = this.trimSpacesAndTabs(parsed.args[1]);
            const expr = this.translateDateAdd(this.trimSpacesAndTabs(parsed.args[2])); // recurse for nesting
            const replacement = `(${expr} + (${n}) * INTERVAL '1 ${pgUnit}')`;
            result += sql.slice(cursor, m.index) + replacement;
            cursor = parsed.end + 1;
            re.lastIndex = parsed.end + 1;
        }
        result += sql.slice(cursor);
        return result;
    }

    /**
     * Splits the comma-separated arguments of a function call starting at the
     * given open-paren index, respecting nested parentheses. Each literal span
     * (string, quoted identifier or comment; `spanEnds` maps its start to its
     * end) is copied whole. Returns the trimmed-by-caller arg strings and the
     * index of the matching close paren, or null if unbalanced.
     */
    private splitBalancedArgs(
        sql: string,
        openParenIndex: number,
        spanEnds: ReadonlyMap<number, number>,
    ): { args: string[]; end: number } | null {
        let depth = 0;
        const args: string[] = [];
        let current = '';
        for (let i = openParenIndex; i < sql.length; i++) {
            const ch = sql[i];
            const spanEnd = spanEnds.get(i);
            if (spanEnd !== undefined) {
                current += sql.slice(i, spanEnd);
                i = spanEnd - 1;
                continue;
            }
            if (ch === '(') {
                depth++;
                if (depth === 1) { continue; } // skip the outer open paren
                current += ch;
                continue;
            }
            if (ch === ')') {
                depth--;
                if (depth === 0) { args.push(current); return { args, end: i }; }
                current += ch;
                continue;
            }
            if (ch === ',' && depth === 1) { args.push(current); current = ''; continue; }
            current += ch;
        }
        return null; // unbalanced
    }

    /** `text` without leading and trailing spaces and tabs. */
    private trimSpacesAndTabs(text: string): string {
        const isSpaceOrTab = (ch: string) => ch === ' ' || ch === '\t';
        let start = 0;
        let end = text.length;
        while (start < end && isSpaceOrTab(text[start])) start++;
        while (end > start && isSpaceOrTab(text[end - 1])) end--;
        return text.slice(start, end);
    }

    /**
     * Maps a SQL Server datepart token (with the common abbreviations) to the
     * PostgreSQL interval unit. Returns null for parts PG `INTERVAL` can't
     * express directly (e.g. quarter) so the caller leaves the call verbatim.
     */
    private mapDatePartToPGUnit(part: string): string | null {
        const p = part.trim().toLowerCase().replace(/^'|'$/g, '');
        switch (p) {
            case 'year': case 'yy': case 'yyyy': return 'year';
            case 'month': case 'mm': case 'm': return 'month';
            case 'week': case 'wk': case 'ww': return 'week';
            case 'day': case 'dd': case 'd': return 'day';
            case 'hour': case 'hh': return 'hour';
            case 'minute': case 'mi': case 'n': return 'minute';
            case 'second': case 'ss': case 's': return 'second';
            default: return null;
        }
    }

    /**
     * Rewrites bit-style boolean comparisons in a quoted SQL fragment so they
     * type-check on PostgreSQL. For each boolean column on the entity, finds
     * `"Col" {= | != | <>} {0|1|'0'|'1'}` (any whitespace, case-insensitive
     * operator) and substitutes `TRUE` / `FALSE`. Operates on the already-
     * identifier-quoted output of `quoteIdentifiersInSQL`. Works on tokens, so
     * only a whole `1`, `0`, `'1'` or `'0'` literal is replaced, and text inside
     * a literal is never touched. Text PostgreSQL cannot read is returned unchanged.
     */
    private coerceBooleanLiteralsInSQL(sql: string, entityInfo: EntityInfo): string {
        const boolNames = new Set(entityInfo.Fields.filter(f => f.TSType === EntityFieldTSType.Boolean).map(f => f.Name));
        if (boolNames.size === 0) return sql;
        const scan = ScanSQLForScreening(sql, 'postgresql');
        if (!scan.Classified) return sql;

        let out = sql;
        for (const edit of this.findBooleanComparisons(sql, scan.Tokens, boolNames).reverse()) {
            out = out.slice(0, edit.Start) + edit.Text + out.slice(edit.End);
        }
        return out;
    }

    /**
     * Finds each `"BoolCol" {= | != | <>} {0|1|'0'|'1'}` comparison in the tokens of `sql`, in order,
     * with the text that replaces it. Anything else (NULL, another column, a parameter, TRUE/FALSE)
     * is left alone.
     */
    private findBooleanComparisons(
        sql: string,
        tokens: SQLScreeningToken[],
        boolNames: ReadonlySet<string>,
    ): Array<{ Start: number; End: number; Text: string }> {
        const edits: Array<{ Start: number; End: number; Text: string }> = [];
        for (let i = 0; i < tokens.length; i++) {
            const col = tokens[i];
            if (col.Kind !== 'identifier' || sql[col.Start] !== '"' || !boolNames.has(col.Text)) continue;
            const op = this.readComparisonOperator(tokens, i + 1);
            const value = op ? tokens[i + 1 + op.length] : undefined;
            const bit = value ? this.bitLiteralValue(value) : null;
            if (!op || !value || bit === null || !/^(\s|\)|,|$)/.test(sql.slice(value.End, value.End + 1))) continue;
            // Only whitespace may lie between the column, the operator and the value; a comment there stays.
            const gaps = sql.slice(col.End, tokens[i + 1].Start) + sql.slice(tokens[i + op.length].End, value.Start);
            if (gaps.trim().length > 0) continue;
            edits.push({ Start: col.Start, End: value.End, Text: `${sql.slice(col.Start, col.End)} ${op} ${bit ? 'TRUE' : 'FALSE'}` });
            i += op.length + 1;
        }
        return edits;
    }

    /** The `=`, `!=` or `<>` operator that starts at `tokens[index]`, or null. */
    private readComparisonOperator(tokens: SQLScreeningToken[], index: number): '=' | '!=' | '<>' | null {
        const first = tokens[index];
        if (!first || first.Kind !== 'symbol') return null;
        const second = tokens[index + 1];
        const pair = second && second.Kind === 'symbol' && second.Start === first.End ? first.Text + second.Text : '';
        if (pair === '!=' || pair === '<>') return pair;
        return first.Text === '=' ? '=' : null;
    }

    /** True for a `1` or `'1'` token, false for `0` or `'0'`, null for anything else. */
    private bitLiteralValue(token: SQLScreeningToken): boolean | null {
        const text = token.Kind === 'number' || token.Kind === 'string' ? token.Text : '';
        if (text === '1' || text === "'1'") return true;
        if (text === '0' || text === "'0'") return false;
        return null;
    }

    // ─── Entity Record Names ─────────────────────────────────────────

            // ─── User ────────────────────────────────────────────────────────

    protected async GetCurrentUser(): Promise<UserInfo> {
        return this.CurrentUser;
    }

    // ─── IEntityDataProvider ─────────────────────────────────────────

    /**
     * Public wrapper for GenerateSaveSQL used by PostgreSQLTransactionGroup
     * when transaction variables require regenerating the SQL instruction.
     *
     * @param client - The client whose transaction the save will run in, when one is already
     *   open. A read the save's Record Change snapshot needs runs on it, so it sees that
     *   transaction's earlier writes.
     */
    public async GetSaveSQL(entity: BaseEntity, isNew: boolean, user: UserInfo, client?: pg.PoolClient): Promise<SaveSQLResult> {
        return this.GenerateSaveSQLReadingOn(entity, isNew, user, client);
    }

    // GenerateSaveSQL is now inherited from GenericDatabaseProvider — the
    // dialect-driven concrete builder. PG-specific binding,
    // result-capture, and record-change CTE rendering live in
    // CoerceSaveFieldValue / RenderSaveCallBinding / WrapSaveCallForResult /
    // WrapSaveCallWithRecordChange below. See
    // plans/sp-save-builder-generic-layer-refactor.md (rev 4).

    /**
     * PostgreSQL per-field value transform. Replaces DB function-literal
     * strings (`gen_random_uuid()`, `NOW()`, etc.) with their effective
     * values so the caller binds a real argument instead of inserting the
     * literal string. UUID generators produce a fresh UUID; non-UUID
     * defaults bind `null` so the SP body lets the column default fire.
     */
    protected override CoerceSaveFieldValue(
        field: EntityFieldInfo,
        value: unknown,
        _isUpdate: boolean,
    ): SaveCoercedValue {
        if (typeof value !== 'string') return { kind: 'use', value };
        if (this.IsUUIDGenerationFunction(value)) {
            return { kind: 'use', value: this.GenerateNewID() };
        }
        if (this.IsNonUUIDDatabaseFunction(value)) {
            return { kind: 'use', value: null };
        }
        return { kind: 'use', value };
    }

    /**
     * Renders the PostgreSQL binding for a save call. Picks between two
     * shapes:
     *
     * - **pg-json-arg** (wide entities ≥ `ProcedureParamLimit` typed args):
     *   a single `$1::jsonb` payload keyed by field name. Binary fields
     *   serialize as base64; key-presence semantics on the SP side
     *   interpret missing keys as "leave unchanged" and explicit nulls as
     *   "clear" — no `_Clear` companions needed.
     * - **pg-positional** (default): typed `$N` placeholders, named
     *   `p_<lowercase-field-name>` to match the CodeGen-emitted SP
     *   signature. `_Clear` companion args emitted for nullable columns
     *   set explicitly to NULL.
     */
    protected override RenderSaveCallBinding(
        entity: BaseEntity,
        fieldValues: Map<EntityFieldInfo, unknown>,
        isUpdate: boolean,
        _spName: string,
    ): SaveCallBinding {
        if (this.UseJsonArgShape(entity.EntityInfo, isUpdate ? 'update' : 'create')) {
            const payload: Record<string, unknown> = {};
            for (const [field, value] of fieldValues) {
                if (this.isBinaryField(field) && value !== null && value !== undefined) {
                    // The JSON-arg sprocs decode with decode(p_data->>'Field', 'base64').
                    payload[field.Name] = BytesToBase64(this.toBinaryBytes(field, value));
                } else {
                    payload[field.Name] = PGQueryParameterProcessor.ProcessParameterValue(value);
                }
            }
            // UPDATE: orchestrator skips PK fields (see GenericDatabaseProvider.GenerateSaveSQL),
            // so we append them from the loaded entity. JSON-arg sproc bodies hard-check
            // `RAISE EXCEPTION 'sp*: p_data must include "<PK>"'` when the key is absent.
            if (isUpdate) {
                for (const pkv of entity.PrimaryKey.KeyValuePairs) {
                    payload[pkv.FieldName] = pkv.Value;
                }
            }
            return {
                kind: 'pg-json-arg',
                callArgsSQL: 'p_data => $1::jsonb',
                values: [JSON.stringify(payload)],
            };
        }

        const values: unknown[] = [];
        const placeholders: string[] = [];
        let paramIndex = 0;
        for (const [field, value] of fieldValues) {
            // A binary field's value is a base64 string; bound as text to a bytea parameter, PG
            // would store the ASCII of the base64 itself. Bind the decoded bytes instead.
            const isBinaryValue = this.isBinaryField(field) && value !== null && value !== undefined;
            values.push(isBinaryValue ? this.toBinaryBytes(field, value) : PGQueryParameterProcessor.ProcessParameterValue(value));
            // Param name via the canonical builder (ParameterRef → `p_<lowercased CodeName>`,
            // no inner separator) so it EXACTLY matches the CRUD function's declared signature,
            // which is emitted by PostgreSQLCodeGenProvider using the same ParameterRef. Using
            // CodeName (not Name) also keeps this correct for fields whose display Name differs
            // from the code identifier (e.g. spaces). See ParameterRef in postgresqlDialect.ts.
            placeholders.push(`${pgDialect.ParameterRef(field.CodeName)} => $${paramIndex + 1}`);
            paramIndex++;

            if ((value === null || value === undefined) && field.NeedsClearCompanion) {
                values.push(true);
                placeholders.push(`${pgDialect.ParameterRef(field.CodeName + '_Clear')} => $${paramIndex + 1}`);
                paramIndex++;
            }
        }
        // UPDATE: tail-append PK named-args from the loaded entity. Matches the
        // SQL Server renderer's tail-append pattern; required because the
        // orchestrator skips PK fields in the main fieldValues iteration.
        if (isUpdate) {
            for (const pkv of entity.PrimaryKey.KeyValuePairs) {
                values.push(PGQueryParameterProcessor.ProcessParameterValue(pkv.Value));
                placeholders.push(`${pgDialect.ParameterRef(pkv.FieldName)} => $${paramIndex + 1}`);
                paramIndex++;
            }
        }
        return {
            kind: 'pg-positional',
            callArgsSQL: placeholders.join(', '),
            values,
        };
    }

    /**
     * Reads the target record's physical columns from `"schema"."BaseTable" WHERE ... FOR UPDATE`
     * inside the save transaction so concurrent writers serialize on the row lock before `spUpdate*`
     * executes. Queries `BaseTable` directly because PostgreSQL does not allow `FOR UPDATE` on views
     * containing `LEFT JOIN`s.
     */
    protected override RenderLockedRowReadSQL(
        entityInfo: EntityInfo,
        pkWhereClause: string,
        columns: string[],
    ): string | null {
        if (columns.length === 0 || !pkWhereClause || !entityInfo.BaseTable) {
            return null;
        }
        const selectCols = columns.map((c) => this.QuoteIdentifier(c)).join(', ');
        const tableRef = this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseTable);
        return `SELECT ${selectCols} FROM ${tableRef} WHERE ${pkWhereClause} FOR UPDATE`;
    }

    /**
     * Wraps a PG binding with the bare `SELECT * FROM schema.fn(...)`
     * result-capture pattern. PG returns the row directly; no
     * @ResultTable equivalent.
     *
     * When `returnContext.needsDatestampProjection` is true (either passed by
     * `GenericDatabaseProvider.GenerateSaveSQL` or resolved from `options`),
     * delegates to {@link ProjectSaveCallToDatestamps}.
     */
    protected override WrapSaveCallForResult(
        binding: SaveCallBinding,
        entity: BaseEntity,
        spName: string,
        options?: EntitySaveOptions,
        returnContext?: SaveReturnContext,
    ): SaveSQLFragment {
        const resolvedReturn = returnContext ?? this.ResolveSaveReturnContext(entity, options);
        if (resolvedReturn.needsDatestampProjection) {
            return this.ProjectSaveCallToDatestamps(binding, entity, spName, resolvedReturn);
        }
        if (binding.kind !== 'pg-positional' && binding.kind !== 'pg-json-arg') {
            throw new Error(`PostgreSQLDataProvider.WrapSaveCallForResult: unexpected binding kind '${binding.kind}'`);
        }
        // CRUD functions live in the entity's OWN schema (e.g. hubspot.spCreatecontacts),
        // not the MJ core schema. Codegen emits them via QuoteSchema(entity.SchemaName, fn),
        // so the runtime must resolve the same schema or the function is "does not exist".
        const sql = `SELECT * FROM ${pgDialect.QuoteSchema(entity.EntityInfo.SchemaName, spName)}(${binding.callArgsSQL})`;
        return { sql, parameters: [...binding.values] };
    }

    /**
     * Projects a PG save function call down to `returnContext.datestampSelectColumnsSQL`
     * (`SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM schema."fn"(...)`) when
     * `options.SaveReturnMode === 'datestamps_only'` is passed at runtime on an entity
     * whose compiled function returns the full view.
     */
    protected override ProjectSaveCallToDatestamps(
        binding: SaveCallBinding,
        entity: BaseEntity,
        spName: string,
        returnContext: SaveReturnContext,
    ): SaveSQLFragment {
        if (binding.kind !== 'pg-positional' && binding.kind !== 'pg-json-arg') {
            throw new Error(`PostgreSQLDataProvider.ProjectSaveCallToDatestamps: unexpected binding kind '${binding.kind}'`);
        }
        const sql = `SELECT ${returnContext.datestampSelectColumnsSQL} FROM ${pgDialect.QuoteSchema(entity.EntityInfo.SchemaName, spName)}(${binding.callArgsSQL})`;
        return { sql, parameters: [...binding.values] };
    }

    /**
     * Wraps a PG save SQL with the record-change CTE chain. The
     * `save_result` CTE captures the inserted/updated row; `record_change`
     * inserts the audit row with the SQL-side `RecordID` expression
     * derived from `save_result`'s PK column(s), and the outer `SELECT`
     * returns `returnContext.finalSelectColumnsSQL` from `save_result`.
     */
    protected override WrapSaveCallWithRecordChange(
        saveSQL: SaveSQLFragment,
        binding: SaveCallBinding,
        payload: RecordChangePayload,
        entity: BaseEntity,
        options?: EntitySaveOptions,
        returnContext?: SaveReturnContext,
    ): SaveSQLFragment {
        if (binding.kind !== 'pg-positional' && binding.kind !== 'pg-json-arg') {
            throw new Error(`PostgreSQLDataProvider.WrapSaveCallWithRecordChange: unexpected binding kind '${binding.kind}'`);
        }
        const resolvedReturn = returnContext ?? this.ResolveSaveReturnContext(entity, options, payload.type === 'Create');
        const parameters: unknown[] = [...(saveSQL.parameters ?? [])];
        const bind = (value: unknown, cast: string): string => {
            parameters.push(value);
            return `$${parameters.length}::${cast}`;
        };
        const recordIDExpr = this.buildRecordIDFromCTE(entity.EntityInfo, 'save_result');
        const entityIDSQL = bind(payload.entityID, 'uuid');
        const userIDSQL = bind(payload.userID, 'uuid');
        const typeSQL = bind(payload.type, 'varchar');
        const sourceSQL = bind(payload.source, 'varchar');
        const changesJSONSQL = bind(payload.changesJSON, 'text');
        const changesDescriptionSQL = bind(payload.changesDescription, 'text');
        // The snapshot is the row the function returned, when save_result holds the whole row;
        // otherwise the payload's in-memory snapshot.
        const fullRecordJSONSQL = this.BuildsFullRecordJSONFromResultRow(entity, resolvedReturn)
            ? this.renderResultRowSnapshotSQL(entity.EntityInfo, 'save_result')
            : bind(payload.fullRecordJSON, 'text');
        const restoredFromIDSQL = bind(payload.restoredFromID, 'uuid');
        const restoreReasonSQL = bind(payload.restoreReason, 'text');
        const cc = changeContextSQL(payload.changeContext, parameters.length + 1, payload.integrationID);
        parameters.push(...cc.parameters);
        const fullSQL = `WITH save_result AS (
    ${saveSQL.sql}
),
record_change AS (
    INSERT INTO ${this._schemaName}."RecordChange"
        ("EntityID", "RecordID", "UserID", "Type", "Source", "ChangesJSON", "ChangesDescription", "FullRecordJSON", "Status", "RestoredFromID", "RestoreReason"${cc.column})
    SELECT ${entityIDSQL}, ${recordIDExpr}, ${userIDSQL}, ${typeSQL}, ${sourceSQL}, ${changesJSONSQL}, ${changesDescriptionSQL}, ${fullRecordJSONSQL}, 'Complete', ${restoredFromIDSQL}, ${restoreReasonSQL}${cc.value}
    FROM save_result
    RETURNING "ID"
)
SELECT ${resolvedReturn.finalSelectColumnsSQL} FROM save_result`;
        return { sql: fullSQL, parameters };
    }

    /**
     * True when a save's Record Change snapshot can be built from the row its function returned:
     * `save_result` holds the whole row, because neither the compiled function nor this call
     * returns datestamps only.
     *
     * Built from the returned row, the snapshot holds what the database stored: values another writer
     * committed to columns this save did not change, server-set timestamps and defaults, current
     * joined display values, and encrypted columns as their ciphertext.
     */
    protected override BuildsFullRecordJSONFromResultRow(_entity: BaseEntity, returnContext: SaveReturnContext): boolean {
        return !returnContext.spReturnsDatestampsOnly && !returnContext.needsDatestampProjection;
    }

    /**
     * A scalar subquery rendering the current `rowAlias` row as the snapshot's JSON text, one key per
     * entity field, each column rendered as {@link renderResultRowSnapshotColumn} describes.
     */
    private renderResultRowSnapshotSQL(entityInfo: EntityInfo, rowAlias: string): string {
        const hiddenFields = GetAlwaysHiddenSnapshotFields(entityInfo.Name);
        const columns = entityInfo.Fields.map((f) => {
            const expr = hiddenFields.has(f.Name.trim().toLowerCase())
                ? 'NULL::text'
                : this.renderResultRowSnapshotColumn(f, `${rowAlias}.${this.QuoteIdentifier(f.Name)}`);
            return `${expr} AS ${this.QuoteIdentifier(f.Name)}`;
        });
        return `(SELECT row_to_json(snapshot_row)::text FROM (SELECT ${columns.join(', ')}) snapshot_row)`;
    }

    /**
     * One returned column as the snapshot writes it, matching how a loaded entity serializes the same
     * value: date-times as UTC ISO-8601 with milliseconds and `Z` (MJ's date-time columns are
     * `timestamptz`), `bigint` as a string, `bytea` as base64 rather than `row_to_json`'s `\x` hex,
     * and `json`/`jsonb` and unrecognized types as text rather than nested JSON.
     */
    private renderResultRowSnapshotColumn(field: EntityFieldInfo, col: string): string {
        switch (RecordChangeSnapshotColumnKindOf(field.Type, 'postgresql')) {
            case 'utc-datetime':
            case 'offset-datetime':
                return `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
            case 'date':
                return `to_char(${col}, 'YYYY-MM-DD') || 'T00:00:00.000Z'`;
            case 'time':
                return `'1970-01-01T' || to_char(${col}, 'HH24:MI:SS.MS') || 'Z'`;
            case 'binary':
                return `translate(encode(${col}, 'base64'), E'\\n', '')`;
            case 'bigint':
            case 'json':
            case 'clr':
            case 'text':
                return `(${col})::text`;
            default:
                return col;
        }
    }

    /**
     * Generates PostgreSQL function-call SQL for Delete.
     * Returns parameterized SQL with $1, $2, ... placeholders.
     */
    protected override GenerateDeleteSQL(entity: BaseEntity, user: UserInfo, options?: EntityDeleteOptions): DeleteSQLResult {
        const entityInfo = entity.EntityInfo;
        const fnName = this.getCRUDFunctionName('delete', entityInfo);
        const pkFields = entityInfo.PrimaryKeys;
        if (pkFields.length === 0) {
            throw new Error(`Cannot delete ${entityInfo.Name}: no primary key defined`);
        }
        const paramValues: unknown[] = pkFields.map((f: EntityFieldInfo) => entity.Get(f.Name));
        const paramPlaceholders = paramValues.map((_v: unknown, i: number) => `$${i + 1}`).join(', ');
        // Delete function lives in the entity's own schema, mirroring codegen output.
        const simpleSQL = `SELECT * FROM ${pgDialect.QuoteSchema(entityInfo.SchemaName, fnName)}(${paramPlaceholders})`;

        if (this.ShouldTrackRecordChanges(entityInfo) && options?.SkipRecordChanges !== true) {
            const oldData = this.RecordChangeDeleteSnapshot(entity, entity.GetAll(true)); // the OLD values, full width
            const recordID = this.buildRecordIDFromEntity(entity);
            // Delete: newData is null so the payload renders Source/lineage from
            // the entity's RestoreContext (usually NULL — supported for symmetry).
            const payload = this.BuildRecordChangePayload(
                null,
                oldData,
                recordID,
                entityInfo,
                'Delete',
                user,
                entity.RestoreContext,
                "'",
                entity.CloneContext,
                false,
                entity.SyncContext,
            );
            if (payload) {
                const s = paramValues.length + 1;
                const cc = changeContextSQL(payload.changeContext, s + 7, payload.integrationID);
                paramValues.push(
                    payload.entityID,
                    payload.recordID,
                    payload.userID,
                    payload.source,
                    payload.fullRecordJSON,
                    payload.restoredFromID,
                    payload.restoreReason,
                    ...cc.parameters,
                );
                const fullSQL = `WITH delete_result AS (
    ${simpleSQL}
),
record_change AS (
    INSERT INTO ${this._schemaName}."RecordChange"
        ("EntityID", "RecordID", "UserID", "Type", "Source", "ChangesJSON", "ChangesDescription", "FullRecordJSON", "Status", "RestoredFromID", "RestoreReason"${cc.column})
    SELECT $${s}::uuid, $${s+1}::varchar, $${s+2}::uuid, 'Delete', $${s+3}::varchar, '', 'Record Deleted', $${s+4}::text, 'Complete', $${s+5}::uuid, $${s+6}::text${cc.value}
    FROM delete_result
    WHERE EXISTS (SELECT 1 FROM delete_result)
    RETURNING "ID"
)
SELECT * FROM delete_result`;
                return { fullSQL, simpleSQL, parameters: paramValues };
            }
        }

        return { fullSQL: simpleSQL, simpleSQL, parameters: paramValues };
    }

    /**
     * PostgreSQL spDelete sprocs return a single-column result that confirms the delete.
     * Two shapes coexist in the wild:
     *   - Legacy (baseline migration V202602170015): `RETURNS TABLE("_result_id" UUID)` —
     *     uses `_result_id` because PL/pgSQL flagged the natural `RETURNS TABLE("ID")`
     *     against `WHERE "ID" = p_id` as ambiguous before `#variable_conflict use_column`
     *     was adopted in the codegen template. Most existing PG installs still have these.
     *   - Current codegen output: `RETURNS TABLE("<PKName>" UUID)` (matches framework
     *     contract directly) — emitted only after a fresh codegen pass replaces the
     *     baseline sproc.
     *
     * The base `ValidateDeleteResult` only knows the second shape, so deletes against
     * legacy sprocs return false despite the row actually being deleted. This override
     * accepts either shape: a single non-null UUID column whose value matches the
     * expected primary key counts as success.
     */
    protected override ValidateDeleteResult(
        entity: BaseEntity,
        rawResult: Record<string, unknown>[],
        entityResult: BaseEntityResult,
    ): boolean {
        if (!rawResult || rawResult.length === 0) return false;
        const deletedRecord = rawResult[0];

        // Compound PK: every PK column must be present and match. Legacy `_result_id`
        // shape doesn't apply here — only single-PK entities use it.
        if (entity.PrimaryKeys.length > 1) {
            for (const key of entity.PrimaryKeys) {
                if (key.Value !== deletedRecord[key.Name]) {
                    entityResult.Message = `Delete failed: record with primary key ${key.Name}=${key.Value} not found`;
                    return false;
                }
            }
            return true;
        }

        // Single PK: accept either the PK-named column (current codegen) or `_result_id`
        // (legacy baseline sproc). A null value in either means the sproc reported zero
        // rows affected — record was already gone.
        const pk = entity.FirstPrimaryKey; // first-pk-ok: the PrimaryKeys.length > 1 branch above already returned; this is the single-key path
        const pkValue = deletedRecord[pk.Name];
        const legacyValue = deletedRecord['_result_id'];
        if (pkValue === pk.Value || legacyValue === pk.Value) {
            return true;
        }
        entityResult.Message = `Delete failed: record with primary key ${pk.Name}=${pk.Value} not found`;
        return false;
    }

    // ─── SQL Building Helpers ────────────────────────────────────────

    /**
     * Quotes bare column identifiers in a SQL fragment (e.g. ExtraFilter) so that
     * mixed-case column names work on PostgreSQL.  Already-quoted identifiers
     * (surrounded by double-quotes) and values inside single-quoted strings are
     * left untouched.
     */
    private quoteIdentifiersInSQL(sql: string, entityInfo: EntityInfo): string {
        // Convert SQL Server [bracket] notation to PostgreSQL "double-quote" notation.
        // Core MJ code (entityInfo.ts) generates relationship filters like [ColumnName]
        // and [schema].[viewName] which need to become "ColumnName" and "schema"."viewName".
        // Only brackets in code change. Two brackets written together (`[a][b]`) stay as
        // written, so the conversion cannot make one identifier of them.
        const bracketsConverted = this.rewriteCodeOnly(sql, (code) => code.replace(/(?<!\])\[(\w[\w\s]*)\](?!\[)/g, '"$1"'));

        // Quote bare field names in code only. String literals, quoted identifiers,
        // dollar-quoted strings, E'' strings and comments stay as written, so a field
        // name inside `LOWER('Loop Agent Type: System Prompt')` is not quoted.
        const fieldNames = new Set(entityInfo.Fields.map(f => f.Name));
        return this.rewriteCodeOnly(bracketsConverted, (code) => this.quoteFieldNamesInToken(code, fieldNames));
    }

    /**
     * Replaces bare field names in a token fragment with double-quoted identifiers.
     * Uses word-boundary matching so that callers who write 'userid' still find 'UserID'.
     */
    /**
     * Converts PascalCase or camelCase to snake_case.
     * Must match CodeGen's PostgreSQLCodeGenProvider.toSnakeCase exactly,
     * otherwise stored function parameter names won't match at call time.
     */
    private toSnakeCase(name: string): string {
        return name
            .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
            .toLowerCase()
            .replace(/__+/g, '_');
    }

    private quoteFieldNamesInToken(token: string, fieldNames: Set<string>): string {
        for (const fieldName of fieldNames) {
            // Negative lookahead: don't quote words followed by ( — those are function calls
            // (e.g., LENGTH(...), LEFT(...)), not column references. Without this, a field
            // named "Length" causes LENGTH() to be quoted as "Length"() which PG can't resolve.
            // Negative lookbehind (?<!\$): don't quote $1 parameter tokens whose identifier
            // part might match a numeric/field pattern (BindExtraFilterParameters rewrites
            // @paramName to $1 before TransformExternalSQLClause runs; on PostgreSQL, @ is the
            // unary absolute-value operator, so @FieldName must still quote "FieldName").
            // `fieldName` is escaped before interpolation: PostgreSQL identifiers may
            // legally contain regex metacharacters (`$`, `(`, `.`), and injecting one
            // raw built a pattern that either matched nothing — a `$` became an
            // end-anchor, so `a$$b` was never quoted at all — or matched the wrong
            // text. Discovered alongside issue #3171.
            const re = new RegExp(`(?<!\\$)\\b${escapeRegExp(fieldName)}\\b(?![\\w$])(?!\\s*\\()`, 'gi');
            // Function replacement, for the same reason on the other side: a quoted
            // identifier containing `$` would be expanded by a string replacement.
            const quoted = pgDialect.QuoteIdentifier(fieldName);
            token = token.replace(re, () => quoted);
        }
        return token;
    }

    // ─── CRUD Function Helpers ───────────────────────────────────────

    // Note: Record Change tracking helpers (`ShouldTrackRecordChanges` and
    // `BuildRecordChangePayload`) live on `DatabaseProviderBase` so SQL Server
    // and PostgreSQL share one implementation. This provider only renders
    // PG-specific SQL on top of the shared payload.

    /**
     * Builds a SQL expression that constructs the RecordID string from primary key columns
     * in a CTE result. Format: "FieldName|Value" for single PK, "F1|V1||F2|V2" for composite.
     */
    private buildRecordIDFromCTE(entityInfo: EntityInfo, cteAlias: string): string {
        const pkFields = entityInfo.PrimaryKeys;
        // U4 — keyless entity guard: an entity with NO primary key fields would interpolate an
        // EMPTY RecordID expression into the record-change CTE, producing malformed SQL
        // (`SELECT $N::uuid, , …` → a bare comma parse error far from the real cause). A keyless
        // entity is a resolution/codegen defect (the RSU pipeline drops PK-less objects
        // before entity generation) — name it precisely so the operator lands on the actual
        // problem instead of a PG syntax error.
        if (pkFields.length === 0) {
            throw new Error(
                `Entity "${entityInfo.Name}" has no primary key — cannot build a RecordID for record-change tracking. ` +
                `A keyless entity cannot be saved through the provider; resolve a (soft) primary key for it ` +
                `(additionalSchemaInfo / IsSoftPrimaryKey) and re-run CodeGen.`
            );
        }
        const parts = pkFields.map(pk =>
            `'${pk.CodeName}' || '|' || ${cteAlias}.${pgDialect.QuoteIdentifier(pk.Name)}::text`
        );
        if (parts.length === 1) return parts[0];
        return parts.join(` || '||' || `);
    }

    /**
     * Builds a RecordID string from the entity's current primary key values.
     * Used for delete operations where PK values are known.
     */
    private buildRecordIDFromEntity(entity: BaseEntity): string {
        return entity.PrimaryKeys.map(pk =>
            `${pk.CodeName}|${pk.Value}`
        ).join('||');
    }

    private getCRUDFunctionName(type: 'create' | 'update' | 'delete', entityInfo: EntityInfo): string {
        // PG CRUD functions on a baseline-managed install follow the same naming
        // convention as SQL Server: sp{Verb}{BaseTableCodeName} (PascalCase),
        // because the baseline ports the CodeGen-emitted sp* shells over directly.
        // Earlier this code defaulted to a fn_<verb>_<snake_case_table> convention
        // (e.g. fn_create_workspace) on the assumption that CodeGen's
        // PostgreSQLCodeGenProvider would maintain those — but in practice no CRUD
        // fn_* functions exist (only fn_mj_geodistance / fn_mj_georecordsnear),
        // so every Save/Create/Delete failed with "function does not exist" until
        // entityInfo.spCreate/spUpdate/spDelete was explicitly populated.
        //
        // Honor the entity's custom sproc override first; otherwise default to
        // the sp* convention that the baseline actually ships.
        const tableCodeName = entityInfo.BaseTableCodeName ?? entityInfo.BaseTable;
        switch (type) {
            case 'create':
                if (entityInfo.spCreate?.length > 0) return entityInfo.spCreate;
                return `spCreate${tableCodeName}`;
            case 'update':
                if (entityInfo.spUpdate?.length > 0) return entityInfo.spUpdate;
                return `spUpdate${tableCodeName}`;
            case 'delete':
                if (entityInfo.spDelete?.length > 0) return entityInfo.spDelete;
                return `spDelete${tableCodeName}`;
        }
    }

    // buildCRUDParams / buildJsonArgCRUDParams have moved into the
    // dialect-driven save pipeline:
    //   - GenericDatabaseProvider.GenerateSaveSQL — orchestration + iteration
    //   - RenderSaveCallBinding (above) — binding shape (positional / JSON-arg)
    //   - WrapSaveCallForResult (above) — bare SELECT * FROM fn(...) wrap
    //   - WrapSaveCallWithRecordChange (above) — CTE record-change wrap
    // See plans/sp-save-builder-generic-layer-refactor.md (rev 4).

    /** Field-type predicate for BYTEA / varbinary / image columns. Used by JSON-arg payload. */
    private isBinaryField(field: EntityFieldInfo): boolean {
        const t = (field.Type || '').toLowerCase().trim();
        // Same set as EntityFieldInfo.IsBinaryFieldType — a type both reads and binds as binary or neither.
        return t === 'bytea' || t.startsWith('varbinary') || t.startsWith('binary') || t.startsWith('image');
    }

    /**
     * Converts a binary field's save value to bytes for a `bytea` parameter.
     *
     * A binary field's value in a `BaseEntity` is a base64 string; server code may also hand over
     * a byte array (e.g. a Buffer). Anything else, including a string that is not valid base64,
     * throws, so a corrupt value fails the save instead of being stored as garbage.
     *
     * @param field - The binary field being written; named in the error message.
     * @param value - Base64 string or byte array (non-null).
     * @returns The bytes, as a Node Buffer so the pg driver binds them as `bytea`.
     */
    private toBinaryBytes(field: EntityFieldInfo, value: unknown): Buffer {
        const bytes = IsByteArray(value) ? value : TryBase64ToBytes(typeof value === 'string' ? value : null);
        if (!bytes) {
            throw new Error(`Field "${field.Name}" is binary (${field.Type}); its value must be a base64 string, but it is not valid base64`);
        }
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    // resolveFieldValue moved to CoerceSaveFieldValue (above).
    // getWritableFields removed — the generic orchestrator filters via
    // `EntityFieldInfo.IsSPParameter` directly.

    // ─── Record Change SQL Builders (abstract method implementations) ───

    /**
     * Builds PostgreSQL INSERT INTO "RecordChange" SQL for record change logging.
     * Uses parameterized queries with $N placeholders.
     *
     * Dialect-agnostic payload assembly (diff, JSON serialization, restore
     * lineage derivation) is hoisted into `DatabaseProviderBase.BuildRecordChangePayload`,
     * so this method only renders the parameterized INSERT.
     *
     * @param restoreContext When non-null, the row is written with
     *   `Source='Restore'`, `RestoredFromID = SourceChangeID`, and
     *   `RestoreReason = Reason`. When null, defaults to `Source='Internal'`
     *   with NULL lineage columns.
     */
    protected override BuildRecordChangeSQL(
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
    ): { sql: string; parameters?: unknown[] } | null {
        const payload = this.BuildRecordChangePayload(
            newData,
            oldData,
            recordID,
            entityInfo,
            type,
            user,
            restoreContext,
            "'",
            cloneContext,
            false,
            syncContext,
        );
        if (!payload) return null;

        const cc = changeContextSQL(payload.changeContext, 11, payload.integrationID);
        const sql = `INSERT INTO ${this._schemaName}."RecordChange"
            ("EntityID", "RecordID", "UserID", "Type", "Source", "ChangesJSON", "ChangesDescription", "FullRecordJSON", "Status", "RestoredFromID", "RestoreReason"${cc.column})
            VALUES ($1::uuid, $2::varchar, $3::uuid, $4::varchar, $5::varchar, $6::text, $7::text, $8::text, 'Complete', $9::uuid, $10::text${cc.value})
            RETURNING "ID"`;

        const parameters: unknown[] = [
            payload.entityID,
            payload.recordID,
            payload.userID,
            payload.type,
            payload.source,
            payload.changesJSON,
            payload.changesDescription,
            payload.fullRecordJSON,
            payload.restoredFromID,
            payload.restoreReason,
            ...cc.parameters,
        ];

        return { sql, parameters };
    }

    /**
     * Builds PostgreSQL SQL for a single sibling entity in the Record Change propagation batch.
     * Uses row_to_json to get the full record JSON, then conditionally inserts a Record Change entry.
     */
    protected override BuildSiblingRecordChangeSQL(
        _varName: string,
        entityInfo: EntityInfo,
        safeChangesJSON: string,
        safeChangesDesc: string,
        safePKValue: string,
        safeUserId: string,
        source?: RecordChangeSource,
        changeContext?: string | null,
        integrationID?: string | null,
    ): string {
        const schema = entityInfo.SchemaName || '__mj';
        const view = entityInfo.BaseView;
        const pkName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: IS-A sibling shares the parent's single-column key; safePKValue is that one value
        const safeEntityName = entityInfo.Name.replace(/'/g, "''");

        const recordID = entityInfo.PrimaryKeys
            .map(pk => `${pk.CodeName}|${safePKValue}`)
            .join('||');

        const sourceVal = source ?? 'Internal';
        // Named only when set, like the other sites: see changeContextSQL.
        const changeContextColumn = `${changeContext ? ', "ChangeContext"' : ''}${integrationID ? ', "IntegrationID"' : ''}`;
        const changeContextValue =
            `${changeContext ? `,\n    '${EscapeSQLString(changeContext)}'::text` : ''}` +
            `${integrationID ? `,\n    '${EscapeSQLString(integrationID)}'::uuid` : ''}`;

        return `
INSERT INTO ${this._schemaName}."RecordChange"
    ("EntityID", "RecordID", "UserID", "Type", "Source", "ChangesJSON", "ChangesDescription", "FullRecordJSON", "Status"${changeContextColumn})
SELECT
    '${entityInfo.ID}'::uuid,
    '${recordID}',
    '${safeUserId}'::uuid,
    'Update',
    '${sourceVal}',
    '${safeChangesJSON}',
    '${safeChangesDesc}',
    row_to_json(r)::text,
    'Complete'${changeContextValue}
FROM ${pgDialect.QuoteSchema(schema, view)} r
WHERE ${pgDialect.QuoteIdentifier(pkName)} = '${safePKValue}';`;
    }

    // ─── SQL Auto-Quoting (runtime PG identifier safety) ─────────────

    /**
     * Quotes mixed-case identifiers in a raw SQL string for PostgreSQL.
     *
     * MJ has many hand-written SQL strings across resolvers, engines, and dashboard
     * components that use unquoted PascalCase identifiers. On PG, unquoted identifiers
     * fold to lowercase, which doesn't match the PascalCase columns/views that codegen
     * creates. We auto-quote those identifiers at runtime so existing SQL works on both
     * dialects.
     *
     * The tokenizer itself lives in `@memberjunction/sql-dialect` and is shared with
     * `PostgreSQLCodeGenProvider.quoteSQLForExecution`, so codegen-time and runtime SQL
     * are quoted by one implementation rather than two hand-synced copies. See
     * {@link AutoQuotePostgreSQLIdentifiers} for the quoting rule and its rationale.
     *
     * Public so it can be unit-tested directly.
     */
    public AutoQuoteIdentifiers(sql: string): string {
        return AutoQuotePostgreSQLIdentifiers(sql);
    }

    /** @deprecated Use {@link AutoQuoteIdentifiers}. */
    public autoQuoteIdentifiers(sql: string): string {
        return this.AutoQuoteIdentifiers(sql);
    }

}

function normalizePGReloptions(raw: string[] | string | null | undefined): string[] {
    if (!raw) {
        return [];
    }
    if (Array.isArray(raw)) {
        return raw.map(opt => String(opt).replace(/\s+/g, '').toLowerCase());
    }
    const trimmed = String(raw).trim();
    const inner = trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed.slice(1, -1) : trimmed;
    if (!inner) {
        return [];
    }
    return inner
        .split(',')
        .map(part => part.replace(/^"|"$/g, '').replace(/\s+/g, '').toLowerCase())
        .filter(Boolean);
}
