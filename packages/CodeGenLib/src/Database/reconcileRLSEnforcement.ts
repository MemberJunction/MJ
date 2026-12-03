import fs from 'fs';
import path from 'path';
import {
    DatabaseProviderBase,
    EntityInfo,
    EntityPermissionInfo,
    IMetadataProvider,
    RowLevelSecurityFilterInfo,
    UserInfo,
    type RLSEnforcementRolloutConfig,
} from '@memberjunction/core';
import { MJRowLevelSecurityFilterEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    BuildRLSFilterCatalogFromMetadata,
    ClassifyRLSFilterRecord,
    ExtractRLSRuleHashFromSQL,
    GenerateEntityRLSEnforcementPlan,
    type IRowLevelSecurityEnforcementDriver,
    type RLSEntityDDLPlan,
} from '@memberjunction/generic-database-provider';
import { SQLServerRLSEnforcementDriver } from '@memberjunction/sqlserver-dataprovider';
import { PostgreSQLRLSEnforcementDriver } from '@memberjunction/postgresql-dataprovider';
import type { IRowLevelSecurityEnforcementAnalysis } from '@memberjunction/sql-parser';
import type { RLSEnforcementConfig } from '../Config/config';
import type { CodeGenConnection } from './codeGenDatabaseProvider';
import { logError, logStatus, LogWarning } from '../Misc/status_logging';

export interface RLSEnforcementReconciliationResult {
    readonly Success: boolean;
    readonly FiltersClassified: number;
    readonly FiltersUpdated: number;
    readonly PlansGenerated: readonly RLSEntityDDLPlan[];
    readonly FilesWritten: readonly string[];
    readonly Warnings: readonly string[];
    /** Entity names whose generated RLS DDL was rejected by the database at apply time and rolled back. */
    readonly FailedApplyEntities: readonly string[];
    /** Entity names whose RLS policies were freshly created or updated in the live database. */
    readonly PoliciesApplied: readonly string[];
    /** Entity names whose live DB RLS policies already matched the compiled rule hash and were skipped (W5). */
    readonly PoliciesSkippedUnchanged: readonly string[];
    /** Entity names whose live DB RLS policies were dropped because enforcement is off for them (W1). */
    readonly PoliciesDropped: readonly string[];
}

export interface LiveRLSEnforcementDBState {
    /** Map of lowercased `schema.basetable` -> compiled rule hash extracted from DB catalog (or `null` if legacy/unhashed). */
    readonly PolicyHashesByTable: ReadonlyMap<string, string | null>;
    /** Map of lowercased `schema.baseview` -> compiled rule hash extracted from DB view wrapper (or `null`). */
    readonly ViewWrapperHashesByView: ReadonlyMap<string, string | null>;
    /** Existing index column signatures (`schema.table:col1,col2` lowercased) to avoid re-emitting existing indexes. */
    readonly ExistingIndexSignatures: ReadonlySet<string>;
}

export interface DBLoginRLSExemptionCheckResult {
    readonly HasActivePolicies: boolean;
    readonly ActivePolicyCount: number;
    readonly IsLoginExempt: boolean;
    readonly CurrentLoginName: string;
    readonly BypassRoleName: string;
    readonly ErrorMessage?: string;
}

/**
 * Verifies that when the target database currently has active MJ Row-Level Security policies,
 * the active database connection is exempt (`mj_rls_bypass` member on SQL Server/PostgreSQL, or
 * `BYPASSRLS` / superuser on PostgreSQL). Used by `mj codegen`, `mj migrate`, and `mj sync push`
 * to refuse running with a non-exempt login (W2).
 */
export async function CheckDBLoginRLSExemption(
    conn: CodeGenConnection,
    activePlatform: 'sqlserver' | 'postgresql',
    bypassRoleName = 'mj_rls_bypass'
): Promise<DBLoginRLSExemptionCheckResult> {
    const escapedRole = bypassRoleName.replace(/'/g, "''");
    if (activePlatform === 'postgresql') {
        const res = await conn.query(
            `SELECT
                (SELECT COUNT(*) FROM pg_catalog.pg_policy WHERE polname LIKE 'pol_rls_%') AS active_policies,
                current_user::text AS current_user_name,
                (
                    COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user), FALSE)
                    OR (
                        EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${escapedRole}')
                        AND pg_has_role(current_user, '${escapedRole}', 'MEMBER')
                    )
                ) AS is_exempt;`
        );
        const row = (res.recordset?.[0] ?? {}) as {
            active_policies?: string | number;
            current_user_name?: string;
            is_exempt?: boolean;
        };
        const count = Number(row?.active_policies ?? 0);
        const login = row?.current_user_name ?? 'unknown';
        const isExempt = Boolean(row?.is_exempt);
        if (count > 0 && !isExempt) {
            return {
                HasActivePolicies: true,
                ActivePolicyCount: count,
                IsLoginExempt: false,
                CurrentLoginName: login,
                BypassRoleName: bypassRoleName,
                ErrorMessage:
                    `Database login '${login}' is NOT exempt from Row-Level Security while ${count} MJ RLS polic(ies) are active. ` +
                    `Grant role '${bypassRoleName}' (e.g. GRANT "${bypassRoleName}" TO "${login}") or BYPASSRLS to your migration/CodeGen login, ` +
                    `or drop RLS policies first with \`mj rls reconcile --mode off\`.`,
            };
        }
        return {
            HasActivePolicies: count > 0,
            ActivePolicyCount: count,
            IsLoginExempt: isExempt,
            CurrentLoginName: login,
            BypassRoleName: bypassRoleName,
        };
    }

    // SQL Server: note that `dbo` / `db_owner` (including `sa` mapped to `dbo`) are NOT members of
    // user-defined database roles (`IS_MEMBER('mj_rls_bypass')` returns 0 for `dbo`, and SQL Server
    // forbids `ALTER ROLE [mj_rls_bypass] ADD MEMBER [dbo]`). A dedicated non-dbo database user
    // added to [mj_rls_bypass] is required when policies are active.
    const res = await conn.query(
        `SELECT
            (SELECT COUNT(*) FROM sys.security_policies WHERE name LIKE N'sp_rls_%' AND is_enabled = 1) AS active_policies,
            USER_NAME() AS current_user_name,
            CASE WHEN IS_MEMBER(N'${escapedRole}') = 1 THEN 1 ELSE 0 END AS is_exempt;`
    );
    const row = (res.recordset?.[0] ?? {}) as {
        active_policies?: number;
        current_user_name?: string;
        is_exempt?: number;
    };
    const count = Number(row?.active_policies ?? 0);
    const login = row?.current_user_name ?? 'unknown';
    const isExempt = Number(row?.is_exempt ?? 0) === 1;
    if (count > 0 && !isExempt) {
        const dboNote = login.toLowerCase() === 'dbo'
            ? ` Note: on SQL Server, 'dbo' (including 'sa' and db_owner logins mapped to dbo) is NOT a member of user-defined roles and cannot be added to [${bypassRoleName}]; create a dedicated non-dbo CodeGen/migration database user, grant it DDL/DML permissions, and run ALTER ROLE [${bypassRoleName}] ADD MEMBER [<user>].`
            : ` Run ALTER ROLE [${bypassRoleName}] ADD MEMBER [${login}].`;
        return {
            HasActivePolicies: true,
            ActivePolicyCount: count,
            IsLoginExempt: false,
            CurrentLoginName: login,
            BypassRoleName: bypassRoleName,
            ErrorMessage:
                `Database user '${login}' is NOT a member of [${bypassRoleName}] while ${count} SQL Server RLS security polic(ies) are active.${dboNote} ` +
                `Alternatively, drop RLS policies first with \`mj rls reconcile --mode off\`.`,
        };
    }
    return {
        HasActivePolicies: count > 0,
        ActivePolicyCount: count,
        IsLoginExempt: isExempt,
        CurrentLoginName: login,
        BypassRoleName: bypassRoleName,
    };
}

/**
 * Inspects the live database catalog for existing MJ RLS policies (`sp_rls_*` / `pol_rls_*`),
 * embedded `@mj-rls-rule-hash:` markers, filtered view wrappers (`*_Unfiltered`), and existing
 * index column signatures so reconciliation can skip unchanged entities (W5) and drop disabled
 * policies cleanly (W1).
 */
export async function LoadLiveRLSEnforcementState(
    conn: CodeGenConnection,
    activePlatform: 'sqlserver' | 'postgresql'
): Promise<LiveRLSEnforcementDBState> {
    const policyHashes = new Map<string, string | null>();
    const viewHashes = new Map<string, string | null>();
    const indexSigs = new Set<string>();

    try {
        if (activePlatform === 'postgresql') {
            const polRes = await conn.query(
                `SELECT
                    n.nspname AS schema_name,
                    c.relname AS table_name,
                    p.polname AS policy_name,
                    pg_catalog.obj_description(p.oid, 'pg_policy') AS comment
                 FROM pg_catalog.pg_policy p
                 INNER JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
                 INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                 WHERE p.polname LIKE 'pol_rls_%';`
            );
            for (const row of (polRes.recordset ?? []) as Array<{ schema_name: string; table_name: string; comment: string | null }>) {
                const key = `${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}`;
                const hash = ExtractRLSRuleHashFromSQL(row.comment);
                if (!policyHashes.has(key) || (policyHashes.get(key) === null && hash !== null)) {
                    policyHashes.set(key, hash);
                }
            }

            const viewRes = await conn.query(
                `SELECT
                    n.nspname AS schema_name,
                    c.relname AS view_name,
                    pg_catalog.obj_description(c.oid, 'pg_class') AS comment
                 FROM pg_catalog.pg_class c
                 INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                 WHERE c.relkind = 'v'
                   AND EXISTS (
                       SELECT 1 FROM pg_catalog.pg_class u
                       WHERE u.relnamespace = c.relnamespace
                         AND u.relkind = 'v'
                         AND u.relname = c.relname || '_Unfiltered'
                   );`
            );
            for (const row of (viewRes.recordset ?? []) as Array<{ schema_name: string; view_name: string; comment: string | null }>) {
                const key = `${row.schema_name.toLowerCase()}.${row.view_name.toLowerCase()}`;
                viewHashes.set(key, ExtractRLSRuleHashFromSQL(row.comment));
            }

            const idxRes = await conn.query(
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
                 GROUP BY ns.nspname, t.relname, i.indexrelid;`
            );
            for (const row of (idxRes.recordset ?? []) as Array<{ schema_name: string; table_name: string; cols: string | null }>) {
                if (row.cols) {
                    indexSigs.add(`${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}:${row.cols.toLowerCase()}`);
                }
            }
        } else {
            const polRes = await conn.query(
                `SELECT DISTINCT
                    s.name AS schema_name,
                    t.name AS table_name,
                    m.definition AS fn_definition
                 FROM sys.security_policies sp
                 INNER JOIN sys.security_predicates pred ON pred.object_id = sp.object_id
                 INNER JOIN sys.tables t ON t.object_id = pred.target_object_id
                 INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
                 LEFT JOIN sys.objects fn ON fn.schema_id = s.schema_id AND fn.name = N'fn_rls_' + t.name + N'_read'
                 LEFT JOIN sys.sql_modules m ON m.object_id = fn.object_id
                 WHERE sp.name LIKE N'sp_rls_%';`
            );
            for (const row of (polRes.recordset ?? []) as Array<{ schema_name: string; table_name: string; fn_definition: string | null }>) {
                const key = `${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}`;
                const hash = ExtractRLSRuleHashFromSQL(row.fn_definition);
                if (!policyHashes.has(key) || (policyHashes.get(key) === null && hash !== null)) {
                    policyHashes.set(key, hash);
                }
            }

            const viewRes = await conn.query(
                `SELECT
                    s.name AS schema_name,
                    v.name AS view_name,
                    m.definition AS view_definition
                 FROM sys.views v
                 INNER JOIN sys.schemas s ON s.schema_id = v.schema_id
                 LEFT JOIN sys.sql_modules m ON m.object_id = v.object_id
                 WHERE EXISTS (
                     SELECT 1 FROM sys.views u
                     WHERE u.schema_id = v.schema_id
                       AND u.name = v.name + N'_Unfiltered'
                 );`
            );
            for (const row of (viewRes.recordset ?? []) as Array<{ schema_name: string; view_name: string; view_definition: string | null }>) {
                const key = `${row.schema_name.toLowerCase()}.${row.view_name.toLowerCase()}`;
                viewHashes.set(key, ExtractRLSRuleHashFromSQL(row.view_definition));
            }

            const idxRes = await conn.query(
                `SELECT
                    s.name AS schema_name,
                    t.name AS table_name,
                    STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal) AS cols
                 FROM sys.indexes i
                 INNER JOIN sys.tables t ON t.object_id = i.object_id
                 INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
                 INNER JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 AND ic.key_ordinal > 0
                 INNER JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
                 WHERE i.name IS NOT NULL
                 GROUP BY s.name, t.name, i.index_id;`
            );
            for (const row of (idxRes.recordset ?? []) as Array<{ schema_name: string; table_name: string; cols: string | null }>) {
                if (row.cols) {
                    indexSigs.add(`${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}:${row.cols.toLowerCase()}`);
                }
            }
        }
    } catch (e) {
        LogWarning(`   RLS live catalog inspection skipped: ${e instanceof Error ? e.message : String(e)}`);
    }

    return {
        PolicyHashesByTable: policyHashes,
        ViewWrapperHashesByView: viewHashes,
        ExistingIndexSignatures: indexSigs,
    };
}

/**
 * CodeGen pass for Row-Level Security enforcement (Master Plan §4.3):
 *
 * 1. **Deterministic classification (always runs when `classifyFilters !== false`):**
 *    Re-classifies every `MJ: Row Level Security Filters` record against its bound entities
 *    across both SQL Server and PostgreSQL using `@memberjunction/sql-parser`, persisting
 *    `EnforcementAnalysis`, `EnforcementLayer`, and `EnforcementAnalyzedAt` only when the
 *    semantic analysis changed (preserving warm-twice CodeGen idempotency).
 *
 * 2. **Rollout-gated DDL generation (`Config/config.ts` defaults to `'sensitive'`; direct calls
 *    omitting `config` default to `'off'`):**
 *    When `config.mode` is `'sensitive'` or `'all'` (or specific entities are enabled via
 *    `config.entityOverrides`), invokes the platform's {@link IRowLevelSecurityEnforcementDriver}
 *    to emit native RLS policies (or filtered view wrappers) and missing filter/join indexes.
 */
export async function ReconcileRLSEnforcement(
    provider: IMetadataProvider,
    currentUser: UserInfo,
    config?: Partial<RLSEnforcementConfig>,
    sqlOutputDir?: string | null,
    conn?: CodeGenConnection | null
): Promise<RLSEnforcementReconciliationResult> {
    const effectiveConfig: RLSEnforcementConfig = {
        mode: config?.mode ?? 'off',
        entityOverrides: config?.entityOverrides,
        allowBootstrapEntities: config?.allowBootstrapEntities ?? false,
        bypassRoleName: config?.bypassRoleName ?? 'mj_rls_bypass',
        classifyFilters: config?.classifyFilters ?? true,
    };

    const entities: EntityInfo[] = provider?.Entities ?? [];
    const filters: RowLevelSecurityFilterInfo[] = provider?.RowLevelSecurityFilters ?? [];
    const catalog = BuildRLSFilterCatalogFromMetadata(entities);
    const activePlatform = resolveActivePlatform(provider);

    let filtersClassified = 0;
    let filtersUpdated = 0;
    let failures = 0;
    const warnings: string[] = [];

    // 1. Re-classify every RLS filter record deterministically.
    if (effectiveConfig.classifyFilters && filters.length > 0) {
        const boundByFilterId = buildBoundEntitiesByFilterMap(entities);

        for (const filterInfo of filters) {
            try {
                const boundEntities = boundByFilterId.get(NormalizeUUID(filterInfo.ID)) ?? [];
                const analysis = ClassifyRLSFilterRecord(filterInfo, boundEntities, catalog);
                filtersClassified++;

                const newLayer = analysis.Platforms[activePlatform].Layer;
                if (!hasSemanticAnalysisChanged(filterInfo, newLayer, analysis)) {
                    continue;
                }

                const filterEntity = await provider.GetEntityObject<MJRowLevelSecurityFilterEntity>(
                    'MJ: Row Level Security Filters',
                    currentUser
                );
                const loaded = await filterEntity.Load(filterInfo.ID);
                if (!loaded) {
                    warnings.push(`Could not load RLS filter '${filterInfo.Name}' (${filterInfo.ID}) to persist EnforcementAnalysis.`);
                    continue;
                }

                filterEntity.EnforcementAnalysis = JSON.stringify(analysis);
                filterEntity.EnforcementLayer = newLayer;
                filterEntity.EnforcementAnalyzedAt = new Date(analysis.AnalyzedAt);

                const saved = await filterEntity.Save();
                if (saved) {
                    filtersUpdated++;
                    // Keep in-memory metadata synchronized so step 2 apply-time compile checks observe the persisted analysis.
                    filterInfo.EnforcementAnalysis = JSON.stringify(analysis);
                    filterInfo.EnforcementLayer = newLayer;
                    filterInfo.EnforcementAnalyzedAt = new Date(analysis.AnalyzedAt);
                } else {
                    failures++;
                    const errMsg = filterEntity.LatestResult?.CompleteMessage || filterEntity.LatestResult?.Message || 'unknown save error';
                    logError(`   RLS classification save failed for filter '${filterInfo.Name}': ${errMsg}`);
                }
            } catch (e) {
                failures++;
                logError(`   RLS classification failed for filter '${filterInfo.Name}': ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }

    // 2. Evaluate rollout switch and emit platform DDL for enabled entities (0 when mode === 'off' and no 'on' overrides).
    const rolloutConfig: RLSEnforcementRolloutConfig = {
        Mode: effectiveConfig.mode,
        EntityOverrides: effectiveConfig.entityOverrides,
        AllowBootstrapEntities: effectiveConfig.allowBootstrapEntities,
    };
    const driver: IRowLevelSecurityEnforcementDriver =
        activePlatform === 'postgresql'
            ? new PostgreSQLRLSEnforcementDriver()
            : new SQLServerRLSEnforcementDriver();

    const filtersById = new Map<string, RowLevelSecurityFilterInfo>();
    for (const f of filters) {
        filtersById.set(NormalizeUUID(f.ID), f);
    }

    const plansGenerated: RLSEntityDDLPlan[] = [];
    const filesWritten: string[] = [];
    const failedApplyEntities: string[] = [];
    const policiesApplied: string[] = [];
    const policiesSkippedUnchanged: string[] = [];
    const policiesDropped: string[] = [];

    const liveState: LiveRLSEnforcementDBState | null = conn
        ? await LoadLiveRLSEnforcementState(conn, activePlatform)
        : null;

    const hasAnyEnabledOverride = Object.values(effectiveConfig.entityOverrides ?? {}).some(v => v === 'on');
    const shouldInspectEntities =
        effectiveConfig.mode !== 'off' ||
        hasAnyEnabledOverride ||
        (liveState !== null && (liveState.PolicyHashesByTable.size > 0 || liveState.ViewWrapperHashesByView.size > 0));

    if (shouldInspectEntities) {
        for (const entity of entities) {
            try {
                const entityPerms: EntityPermissionInfo[] = entity.Permissions ?? [];
                const baseViewSelectSQL = sqlOutputDir
                    ? extractGeneratedBaseViewSelectBody(sqlOutputDir, entity)
                    : undefined;
                const plan = GenerateEntityRLSEnforcementPlan(
                    driver,
                    entity,
                    entityPerms,
                    filtersById,
                    catalog,
                    rolloutConfig,
                    {
                        BypassRoleName: effectiveConfig.bypassRoleName,
                        ...(baseViewSelectSQL ? { BaseViewSelectSQL: baseViewSelectSQL } : {}),
                        ...(liveState ? { ExistingIndexSignatures: liveState.ExistingIndexSignatures } : {}),
                    },
                    entities
                );

                const tableKey = `${entity.SchemaName.toLowerCase()}.${entity.BaseTable.toLowerCase()}`;
                const viewKey = `${entity.SchemaName.toLowerCase()}.${entity.BaseView.toLowerCase()}`;
                const hasLiveNativePolicy = liveState?.PolicyHashesByTable.has(tableKey) ?? false;
                const hasLiveViewWrapper = liveState?.ViewWrapperHashesByView.has(viewKey) ?? false;

                if (!plan.Enabled) {
                    // W1: When mode === 'off' (or an entity override sets 'off'), actually drop any
                    // live DB RLS policies / view wrappers so DB state always matches config.
                    if ((hasLiveNativePolicy || hasLiveViewWrapper) && conn && typeof driver.GenerateDropEnforcement === 'function') {
                        const dropDDL = driver.GenerateDropEnforcement(
                            entity,
                            { SchemaName: entity.SchemaName, BaseTable: entity.BaseTable, BaseView: entity.BaseView },
                            baseViewSelectSQL ? { BaseViewSelectSQL: baseViewSelectSQL } : undefined
                        );
                        if (dropDDL.trim().length > 0) {
                            const dropRes = await applyEntityRLSDDLAtomically(conn, dropDDL, activePlatform);
                            if (dropRes.Applied) {
                                policiesDropped.push(entity.Name);
                            } else {
                                failures++;
                                logError(
                                    `   RLS drop failed for entity '${entity.Name}': ${dropRes.ErrorMessage ?? 'unknown database error'}`
                                );
                            }
                        }
                    }
                    if (sqlOutputDir) {
                        const staleFile = path.join(sqlOutputDir, entity.SchemaName, `_rls_enforcement.${entity.BaseTable}.sql`);
                        if (fs.existsSync(staleFile)) {
                            try {
                                fs.unlinkSync(staleFile);
                            } catch {
                                // Best-effort cleanup of stale generated SQL file when enforcement is turned off.
                            }
                        }
                    }
                    continue;
                }
                if (plan.Rules.Operations.Read.EffectiveLayer === 'View' && !baseViewSelectSQL) {
                    const missingViewMsg =
                        `Entity '${entity.Name}' requires a View-layer RLS wrapper, but its unfiltered base-view SELECT body ` +
                        `could not be extracted from '${entity.SchemaName}/${entity.BaseView}.view.generated.sql'; skipping wrapper ` +
                        `emission rather than overwriting joined/virtual columns with SELECT * FROM BaseTable.`;
                    warnings.push(missingViewMsg);
                    LogWarning(`   RLS enforcement warning: ${missingViewMsg}`);
                    continue;
                }
                if (plan.Warning) {
                    warnings.push(plan.Warning);
                    LogWarning(`   RLS enforcement warning: ${plan.Warning}`);
                }

                const combinedDDL = [plan.EnforcementDDL, plan.IndexDDL]
                    .map(s => s.trim())
                    .filter(s => s.length > 0)
                    .join('\n\n');

                // W5 warm-twice idempotency: compare compiled RuleHash against the live DB hash.
                // Skip re-applying when the DB already holds the exact rule set and all required indexes exist.
                const needsNative = plan.NativeOperations.length > 0;
                const needsView = plan.Rules.Operations.Read.EffectiveLayer === 'View';
                const liveNativeHash = liveState?.PolicyHashesByTable.get(tableKey) ?? null;
                const liveViewHash = liveState?.ViewWrapperHashesByView.get(viewKey) ?? null;
                const nativeMatches = !needsNative || (hasLiveNativePolicy && liveNativeHash === plan.RuleHash);
                const viewMatches = !needsView || (hasLiveViewWrapper && liveViewHash === plan.RuleHash);
                const indexPending = plan.IndexDDL.trim().length > 0;

                if (combinedDDL.length > 0 && conn) {
                    if (nativeMatches && viewMatches && !indexPending) {
                        policiesSkippedUnchanged.push(entity.Name);
                    } else {
                        // Compile check at apply time (Wave 3 carry-over #1): apply DDL atomically inside a
                        // transaction BEFORE updating the generated SQL file on disk. If the database rejects
                        // the generated policy, predicate function, or wrapper, roll back so the entity stays
                        // on its previous enforcement, report a warning, and mark its bound filter(s) not Native.
                        const applyResult = await applyEntityRLSDDLAtomically(conn, combinedDDL, activePlatform);
                        if (!applyResult.Applied) {
                            failedApplyEntities.push(entity.Name);
                            const rejectMsg =
                                `Database rejected generated ${plan.EffectiveLayer} RLS DDL for entity '${entity.Name}' ` +
                                `(${entity.SchemaName}.${entity.BaseTable}); rolled back to previous enforcement and ` +
                                `downgraded bound filter(s) from Native: ${applyResult.ErrorMessage ?? 'unknown database error'}`;
                            warnings.push(rejectMsg);
                            LogWarning(`   RLS enforcement apply warning: ${rejectMsg}`);

                            const downgraded = await downgradeEntityFiltersOnApplyFailure(
                                provider,
                                currentUser,
                                entity,
                                filtersById,
                                activePlatform,
                                applyResult.ErrorMessage ?? 'unknown database error',
                                warnings
                            );
                            filtersUpdated += downgraded;
                            continue;
                        }
                        policiesApplied.push(entity.Name);
                    }
                }

                plansGenerated.push(plan);

                if (combinedDDL.length > 0 && sqlOutputDir) {
                    const schemaDir = path.join(sqlOutputDir, entity.SchemaName);
                    fs.mkdirSync(schemaDir, { recursive: true });
                    const filePath = path.join(schemaDir, `_rls_enforcement.${entity.BaseTable}.sql`);
                    let existing: string | null = null;
                    try {
                        existing = fs.readFileSync(filePath, 'utf8');
                    } catch {
                        existing = null;
                    }
                    if (existing !== combinedDDL) {
                        fs.writeFileSync(filePath, combinedDDL, 'utf8');
                        filesWritten.push(filePath);
                    }
                }
            } catch (e) {
                failures++;
                logError(`   RLS DDL generation failed for entity '${entity.Name}': ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }

    if (
        filtersUpdated > 0 ||
        policiesApplied.length > 0 ||
        policiesDropped.length > 0 ||
        failedApplyEntities.length > 0 ||
        filesWritten.length > 0
    ) {
        logStatus(
            `   Row-level security: classified ${filtersClassified} filter(s) (${filtersUpdated} updated), ` +
            `applied ${policiesApplied.length}, skipped ${policiesSkippedUnchanged.length} unchanged, dropped ${policiesDropped.length}` +
            `${failedApplyEntities.length > 0 ? `, ${failedApplyEntities.length} entity(ies) rolled back after DB compile rejection` : ''} ` +
            `[mode=${effectiveConfig.mode}]`
        );
    }

    return {
        Success: failures === 0,
        FiltersClassified: filtersClassified,
        FiltersUpdated: filtersUpdated,
        PlansGenerated: plansGenerated,
        FilesWritten: filesWritten,
        Warnings: warnings,
        FailedApplyEntities: failedApplyEntities,
        PoliciesApplied: policiesApplied,
        PoliciesSkippedUnchanged: policiesSkippedUnchanged,
        PoliciesDropped: policiesDropped,
    };
}

interface RLSApplyResult {
    readonly Applied: boolean;
    readonly ErrorMessage?: string;
}

/**
 * Applies an entity's generated RLS enforcement + index DDL inside a single database transaction so
 * any database compile/bind rejection leaves the entity on its previous enforcement cleanly.
 */
async function applyEntityRLSDDLAtomically(
    conn: CodeGenConnection,
    combinedDDL: string,
    activePlatform: 'sqlserver' | 'postgresql'
): Promise<RLSApplyResult> {
    const batches = activePlatform === 'sqlserver'
        ? combinedDDL.split(/^\s*GO\s*$/gim).map(b => b.trim()).filter(b => b.length > 0)
        : [combinedDDL];

    if (typeof conn.beginTransaction === 'function') {
        const tx = await conn.beginTransaction();
        try {
            for (const batch of batches) {
                await tx.query(batch);
            }
            await tx.commit();
            return { Applied: true };
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            try {
                await tx.rollback();
            } catch (rollbackErr) {
                LogWarning(
                    `   RLS enforcement rollback warning: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`
                );
            }
            return { Applied: false, ErrorMessage: errorMessage };
        }
    }

    try {
        for (const batch of batches) {
            await conn.query(batch);
        }
        return { Applied: true };
    } catch (err) {
        return { Applied: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
}

/**
 * When the database rejects generated RLS DDL for `entity`, downgrades every bound filter whose
 * active-platform layer was `'Native'` to `'Application'` and records the database error reason in
 * `EnforcementAnalysis` so the filter badge truthfully reflects that native enforcement did not compile.
 */
async function downgradeEntityFiltersOnApplyFailure(
    provider: IMetadataProvider,
    currentUser: UserInfo,
    entity: EntityInfo,
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    activePlatform: 'sqlserver' | 'postgresql',
    errorMessage: string,
    warnings: string[]
): Promise<number> {
    const boundFilterIds = new Set<string>();
    for (const perm of entity.Permissions ?? []) {
        const ids = [
            perm.ReadRLSFilterID,
            perm.CreateRLSFilterID,
            perm.UpdateRLSFilterID,
            perm.DeleteRLSFilterID,
        ];
        for (const id of ids) {
            if (id) {
                boundFilterIds.add(NormalizeUUID(id));
            }
        }
    }

    let updatedCount = 0;
    const reason = `Database rejected generated RLS DDL for '${entity.Name}' at apply time: ${errorMessage}`;
    const analyzedAt = new Date();

    for (const normId of boundFilterIds) {
        const filterInfo = filtersById.get(normId);
        if (!filterInfo) {
            continue;
        }

        let parsedAnalysis: IRowLevelSecurityEnforcementAnalysis | null = null;
        if (filterInfo.EnforcementAnalysis) {
            try {
                parsedAnalysis = JSON.parse(filterInfo.EnforcementAnalysis) as IRowLevelSecurityEnforcementAnalysis;
            } catch {
                parsedAnalysis = null;
            }
        }

        const currentPlatformLayer = parsedAnalysis?.Platforms?.[activePlatform]?.Layer ?? filterInfo.EnforcementLayer;
        if (currentPlatformLayer === 'Application' && filterInfo.EnforcementLayer === 'Application') {
            continue;
        }

        const nextAnalysis: IRowLevelSecurityEnforcementAnalysis | null = parsedAnalysis
            ? {
                ...parsedAnalysis,
                AnalyzedAt: analyzedAt.toISOString(),
                Platforms: {
                    ...parsedAnalysis.Platforms,
                    [activePlatform]: {
                        ...parsedAnalysis.Platforms[activePlatform],
                        Layer: 'Application' as const,
                        Reasons: parsedAnalysis.Platforms[activePlatform].Reasons.includes(reason)
                            ? parsedAnalysis.Platforms[activePlatform].Reasons
                            : [...parsedAnalysis.Platforms[activePlatform].Reasons, reason],
                    },
                },
            }
            : null;
        const nextAnalysisJSON = nextAnalysis ? JSON.stringify(nextAnalysis) : filterInfo.EnforcementAnalysis;

        // Update in-memory metadata immediately so subsequent entities in the same run observe the downgrade.
        filterInfo.EnforcementLayer = 'Application';
        if (nextAnalysisJSON) {
            filterInfo.EnforcementAnalysis = nextAnalysisJSON;
        }
        filterInfo.EnforcementAnalyzedAt = analyzedAt;

        if (typeof provider.GetEntityObject !== 'function') {
            continue;
        }

        try {
            const filterEntity = await provider.GetEntityObject<MJRowLevelSecurityFilterEntity>(
                'MJ: Row Level Security Filters',
                currentUser
            );
            const loaded = await filterEntity.Load(filterInfo.ID);
            if (!loaded) {
                warnings.push(`Could not load RLS filter '${filterInfo.Name}' (${filterInfo.ID}) to downgrade EnforcementLayer after apply failure.`);
                continue;
            }
            filterEntity.EnforcementLayer = 'Application';
            if (nextAnalysisJSON) {
                filterEntity.EnforcementAnalysis = nextAnalysisJSON;
            }
            filterEntity.EnforcementAnalyzedAt = analyzedAt;
            const saved = await filterEntity.Save();
            if (saved) {
                updatedCount++;
            } else {
                const errMsg = filterEntity.LatestResult?.CompleteMessage || filterEntity.LatestResult?.Message || 'unknown save error';
                warnings.push(`Could not persist downgraded EnforcementLayer for RLS filter '${filterInfo.Name}': ${errMsg}`);
            }
        } catch (e) {
            warnings.push(
                `Could not persist downgraded EnforcementLayer for RLS filter '${filterInfo.Name}': ${e instanceof Error ? e.message : String(e)}`
            );
        }
    }

    return updatedCount;
}

/**
 * Extracts the unfiltered `SELECT ...` body from CodeGen's generated base view script
 * (`<sqlOutputDir>/<SchemaName>/<BaseView>.view.generated.sql`) so `View`-layer RLS wrappers
 * preserve every joined and virtual column in `vwX_Unfiltered`.
 */
function extractGeneratedBaseViewSelectBody(
    sqlOutputDir: string,
    entity: Pick<EntityInfo, 'SchemaName' | 'BaseView'>
): string | undefined {
    const viewPath = path.join(sqlOutputDir, entity.SchemaName, `${entity.BaseView}.view.generated.sql`);
    let content: string;
    try {
        content = fs.readFileSync(viewPath, 'utf8');
    } catch {
        return undefined;
    }
    // Match the CREATE [OR REPLACE|OR ALTER] VIEW ... AS <body up to PG $vsql$, SQL Server GO, or trailing semicolon>
    const createMatch = /CREATE\s+(?:OR\s+(?:ALTER|REPLACE)\s+)?VIEW\s+[\s\S]*?\bAS\b\s*([\s\S]*?)(?:\s*\$vsql\$|\r?\n\s*GO\b|;\s*(?:\r?\n|$)|$)/i.exec(content);
    const body = createMatch?.[1]?.trim();
    if (!body || !/^SELECT\b|^WITH\b/i.test(body)) {
        return undefined;
    }
    return body.replace(/;\s*$/, '').trim();
}

function resolveActivePlatform(provider: IMetadataProvider): 'sqlserver' | 'postgresql' {
    if (provider instanceof DatabaseProviderBase && provider.PlatformKey === 'postgresql') {
        return 'postgresql';
    }
    const platformCarrier = provider as { PlatformKey?: string };
    if (platformCarrier?.PlatformKey === 'postgresql') {
        return 'postgresql';
    }
    return 'sqlserver';
}

function buildBoundEntitiesByFilterMap(entities: readonly EntityInfo[]): Map<string, EntityInfo[]> {
    const map = new Map<string, EntityInfo[]>();
    for (const entity of entities) {
        const seenForEntity = new Set<string>();
        for (const perm of entity.Permissions ?? []) {
            const ids = [
                perm.ReadRLSFilterID,
                perm.CreateRLSFilterID,
                perm.UpdateRLSFilterID,
                perm.DeleteRLSFilterID,
            ];
            for (const rawId of ids) {
                if (!rawId) continue;
                const normId = NormalizeUUID(rawId);
                if (seenForEntity.has(normId)) continue;
                seenForEntity.add(normId);
                let list = map.get(normId);
                if (!list) {
                    list = [];
                    map.set(normId, list);
                }
                list.push(entity);
            }
        }
    }
    return map;
}

/**
 * Compares the existing stored analysis against the freshly computed analysis ignoring `AnalyzedAt`
 * so repeated CodeGen runs do not rewrite unchanged rows (warm-twice idempotency).
 */
function hasSemanticAnalysisChanged(
    existing: RowLevelSecurityFilterInfo,
    newLayer: 'Native' | 'View' | 'Application',
    nextAnalysis: IRowLevelSecurityEnforcementAnalysis
): boolean {
    if (existing.EnforcementLayer !== newLayer) {
        return true;
    }
    if (!existing.EnforcementAnalysis) {
        return true;
    }
    try {
        const parsed = JSON.parse(existing.EnforcementAnalysis) as Partial<IRowLevelSecurityEnforcementAnalysis>;
        const prevCanonical = JSON.stringify({
            ClassifierVersion: parsed.ClassifierVersion,
            Platforms: parsed.Platforms,
            BoundEntities: parsed.BoundEntities,
        });
        const nextCanonical = JSON.stringify({
            ClassifierVersion: nextAnalysis.ClassifierVersion,
            Platforms: nextAnalysis.Platforms,
            BoundEntities: nextAnalysis.BoundEntities,
        });
        return prevCanonical !== nextCanonical;
    } catch {
        return true;
    }
}
