import fs from 'fs';
import path from 'path';
import {
    DatabaseProviderBase,
    EntityInfo,
    EntityPermissionInfo,
    IMetadataProvider,
    RowLevelSecurityFilterInfo,
    UserInfo,
    type EntityRecordAccessModel,
    type RLSEnforcementRolloutConfig,
} from '@memberjunction/core';
import { MJRowLevelSecurityFilterEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { GetDialect } from '@memberjunction/sql-dialect';
import {
    BuildRLSFilterCatalogFromMetadata,
    ClassifyRLSFilterRecord,
    FormatRLSLoginExemptionError,
    GenerateEntityRLSEnforcementPlan,
    type IRowLevelSecurityEnforcementDriver,
    type RLSEntityDDLPlan,
    type RLSLiveEnforcementState,
} from '@memberjunction/generic-database-provider';
import { SQLServerDataProvider, SQLServerRLSEnforcementDriver } from '@memberjunction/sqlserver-dataprovider';
import { PostgreSQLDataProvider, PostgreSQLRLSEnforcementDriver } from '@memberjunction/postgresql-dataprovider';
import type { IRowLevelSecurityEnforcementAnalysis } from '@memberjunction/sql-parser';
import type { EntityAccessPolicyInput } from '@memberjunction/core-entities-server';
import { MjCoreSchema, type RLSEnforcementConfig } from '../Config/config';
import type { CodeGenConnection } from './codeGenDatabaseProvider';
import {
    ReconcileDeclarativeRecordAccess,
    type DeclarativeTriggerApplyResult,
} from './recordAccessTriggerCompiler';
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
    /** Declarative `MaintainClosure` + `EntityAccessPolicy` trigger reconciliation summary. */
    readonly DeclarativeTriggers?: DeclarativeTriggerApplyResult;
}

export interface RecordAccessModelInvariantResult {
    /** Entity names whose `Entity.RecordAccessModel` was transitioned from `'Catalog'` to `'LegacyRowFilter'`. */
    readonly EntitiesTransitioned: readonly string[];
    readonly Warnings: readonly string[];
}

/**
 * Returns `true` when `entity` carries at least one non-`Deny` `CanRead` permission with a
 * non-empty `ReadRLSFilterID`. Any entity matching this check MUST NEVER hold `RecordAccessModel = 'Catalog'`.
 */
export function EntityHasActiveReadRLSFilter(entity: Pick<EntityInfo, 'Permissions'>): boolean {
    return (entity.Permissions ?? []).some(
        (perm) =>
            !perm.IsDeny &&
            (perm.Type ?? 'Allow').trim().toLowerCase() !== 'deny' &&
            Boolean(perm.CanRead) &&
            Boolean(perm.ReadRLSFilterID)
    );
}

/**
 * Enforces the hard `Entity.RecordAccessModel` invariant (`'Catalog' | 'LegacyRowFilter' | 'RecordGrant'`):
 * - An entity with any active `Allow` `ReadRLSFilterID` MUST NEVER stay in `'Catalog'`. When currently
 *   `'Catalog'`, this transitions it strictly to `'LegacyRowFilter'`.
 * - NEVER auto-flips `'Catalog'` or `'LegacyRowFilter'` into `'RecordGrant'` (that transition requires
 *   explicit grant backfill + `--commit-model` or the same-transaction backfill migration).
 */
export async function EnforceRecordAccessModelInvariant(
    entities: readonly EntityInfo[],
    options: {
        conn?: CodeGenConnection | null;
        platform: 'sqlserver' | 'postgresql';
        mjSchema?: string;
        persistEntityModel?: (entity: EntityInfo, nextModel: EntityRecordAccessModel) => Promise<boolean>;
    }
): Promise<RecordAccessModelInvariantResult> {
    const transitioned: string[] = [];
    const warnings: string[] = [];
    const coreSchema = options.mjSchema ?? MjCoreSchema();
    const dialect = GetDialect(options.platform);

    for (const entity of entities) {
        if (!EntityHasActiveReadRLSFilter(entity)) {
            continue;
        }
        if (entity.RecordAccessModel !== 'Catalog') {
            continue;
        }

        const nextModel: EntityRecordAccessModel = 'LegacyRowFilter';
        let persisted = false;
        if (options.persistEntityModel) {
            persisted = await options.persistEntityModel(entity, nextModel);
        } else if (options.conn && entity.ID) {
            try {
                const sql =
                    `UPDATE ${dialect.QuoteSchema(coreSchema, 'Entity')} ` +
                    `SET ${dialect.QuoteIdentifier('RecordAccessModel')} = ${dialect.QuoteStringLiteral(nextModel)} ` +
                    `WHERE ${dialect.QuoteIdentifier('ID')} = ${dialect.QuoteStringLiteral(entity.ID)} ` +
                    `AND ${dialect.QuoteIdentifier('RecordAccessModel')} = ${dialect.QuoteStringLiteral('Catalog')}`;
                await options.conn.query(sql);
                persisted = true;
            } catch (e) {
                warnings.push(
                    `Could not persist RecordAccessModel='LegacyRowFilter' for entity '${entity.Name}': ${e instanceof Error ? e.message : String(e)}`
                );
            }
        }

        if (persisted || (!options.conn && !options.persistEntityModel)) {
            entity.RecordAccessModel = nextModel;
            transitioned.push(entity.Name);
        }
    }

    return {
        EntitiesTransitioned: transitioned,
        Warnings: warnings,
    };
}

export interface LiveRLSEnforcementDBState {
    /** Database login name reported by the target server. */
    readonly LoginName: string;
    /** Whether the current login is exempt from RLS (`mj_rls_bypass` / `BYPASSRLS` / `SUPERUSER`). */
    readonly LoginExempt: boolean;
    /** Number of active MJ RLS policies found in the live database catalog. */
    readonly ActivePolicyCount: number;
    /** Map of lowercased `schema.basetable` -> compiled rule hash extracted from DB catalog (or `null` if legacy/unhashed). */
    readonly PolicyHashesByTable: ReadonlyMap<string, string | null>;
    /** Map of lowercased `schema.baseview` -> compiled rule hash extracted from DB view wrapper (or `null`). */
    readonly ViewWrapperHashesByView: ReadonlyMap<string, string | null>;
    /** Existing index column signatures (`schema.table:col1,col2` lowercased) to avoid re-emitting existing indexes. */
    readonly ExistingIndexSignatures: ReadonlySet<string>;
    /** Live database RLS integrity violations per lowercased `schema.basetable` (e.g. disabled RLS, missing security_invoker on views, altered policy predicates). */
    readonly IntegrityViolationsByTable: ReadonlyMap<string, readonly string[]>;
}

export interface DBLoginRLSExemptionCheckOptions {
    /**
     * When `true` (used when enabling/creating RLS policies for the first time), reports an error
     * even when 0 policies currently exist so a non-exempt login never creates policies that lock
     * out future `migrate`, `sync push`, and `codegen` runs.
     */
    readonly RequireExemptionEvenWithoutPolicies?: boolean;
    /** Core MJ schema name for SQL Server VIEW DEFINITION check (default `__mj`). */
    readonly CoreSchemaName?: string;
}

export interface ReconcileRLSEnforcementOptions {
    /**
     * Must be `true` to drop live database RLS policies when `mode === 'off'` (or entity override
     * is `'off'`). Defaults to `false` so `mj codegen` never drops live protection as a side effect;
     * only explicit `mj rls reconcile --mode off` removes protection.
     */
    readonly AllowDropPolicies?: boolean;
    /** Skip pre-create login-exemption enforcement (used only in unit tests with mocked connections). */
    readonly SkipExemptionCheck?: boolean;
    /** Explicit active `EntityAccessPolicy` rows (primarily for tests without a live DB table query). */
    readonly AccessPolicies?: readonly EntityAccessPolicyInput[];
    /** When `false`, skips declarative `MaintainClosure` + `EntityAccessPolicy` trigger reconciliation. */
    readonly ReconcileDeclarativeTriggers?: boolean;
    /**
     * Optional case-insensitive list of entity names to reconcile. When non-empty, only matching
     * entities are inspected/reconciled while the full metadata list is still provided for
     * cross-entity catalog resolution.
     */
    readonly OnlyEntities?: ReadonlyArray<string>;
}

export interface DBLoginRLSExemptionCheckResult {
    readonly HasActivePolicies: boolean;
    readonly ActivePolicyCount: number;
    readonly IsLoginExempt: boolean;
    readonly CurrentLoginName: string;
    readonly BypassRoleName: string;
    readonly ErrorMessage?: string;
}

async function introspectViaProviderMethod(
    conn: CodeGenConnection,
    activePlatform: 'sqlserver' | 'postgresql',
    bypassRoleName: string,
    includeIndexSignatures: boolean,
    coreSchemaName = '__mj'
): Promise<RLSLiveEnforcementState> {
    const queryRunner = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
        const res = await conn.query(sql);
        return (res.recordset ?? []) as T[];
    };
    return activePlatform === 'postgresql'
        ? PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner, bypassRoleName, {
              IncludeIndexSignatures: includeIndexSignatures,
          })
        : SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
              queryRunner,
              bypassRoleName,
              coreSchemaName,
              { IncludeIndexSignatures: includeIndexSignatures }
          );
}

/**
 * Verifies that the active database connection is exempt (`mj_rls_bypass` member on SQL Server/
 * PostgreSQL, or `BYPASSRLS` / superuser on PostgreSQL) whenever policies are active or about to
 * be enabled. Delegates catalog/login queries to the canonical provider method per dialect.
 */
export async function CheckDBLoginRLSExemption(
    conn: CodeGenConnection,
    activePlatform: 'sqlserver' | 'postgresql',
    bypassRoleName = 'mj_rls_bypass',
    options?: DBLoginRLSExemptionCheckOptions
): Promise<DBLoginRLSExemptionCheckResult> {
    const state = await introspectViaProviderMethod(
        conn,
        activePlatform,
        bypassRoleName,
        false,
        options?.CoreSchemaName ?? '__mj'
    );
    if (state.CatalogWarning) {
        throw new Error(`RLS catalog inspection failed: ${state.CatalogWarning}`);
    }
    const hasActivePolicies = state.ActivePolicyCount > 0;
    const requireExemption = hasActivePolicies || options?.RequireExemptionEvenWithoutPolicies === true;
    if (requireExemption && !state.LoginExempt) {
        return {
            HasActivePolicies: hasActivePolicies,
            ActivePolicyCount: state.ActivePolicyCount,
            IsLoginExempt: false,
            CurrentLoginName: state.LoginName,
            BypassRoleName: bypassRoleName,
            ErrorMessage: FormatRLSLoginExemptionError(
                state,
                activePlatform,
                bypassRoleName,
                hasActivePolicies ? 'active-policies' : 'enabling-policies'
            ),
        };
    }
    return {
        HasActivePolicies: hasActivePolicies,
        ActivePolicyCount: state.ActivePolicyCount,
        IsLoginExempt: state.LoginExempt,
        CurrentLoginName: state.LoginName,
        BypassRoleName: bypassRoleName,
    };
}

/**
 * Inspects the live database catalog for existing MJ RLS policies (`sp_rls_*` / `pol_rls_*`),
 * embedded `@mj-rls-rule-hash:` markers, filtered view wrappers (`*_Unfiltered`), login exemption,
 * and existing index column signatures via the canonical provider introspection method per dialect.
 * Throws on inspection failure so callers never act on incomplete/empty state.
 */
export async function LoadLiveRLSEnforcementState(
    conn: CodeGenConnection,
    activePlatform: 'sqlserver' | 'postgresql',
    bypassRoleName = 'mj_rls_bypass',
    coreSchemaName = '__mj'
): Promise<LiveRLSEnforcementDBState> {
    const state = await introspectViaProviderMethod(conn, activePlatform, bypassRoleName, true, coreSchemaName);
    if (state.CatalogWarning) {
        throw new Error(`RLS live catalog inspection failed: ${state.CatalogWarning}`);
    }
    return {
        LoginName: state.LoginName,
        LoginExempt: state.LoginExempt,
        ActivePolicyCount: state.ActivePolicyCount,
        PolicyHashesByTable: state.PolicyHashes,
        ViewWrapperHashesByView: state.ViewHashes,
        ExistingIndexSignatures: state.ExistingIndexSignatures,
        IntegrityViolationsByTable: state.IntegrityViolationsByTable ?? new Map<string, readonly string[]>(),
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
 * 2. **Rollout-gated DDL generation (defaults to `'sensitive'`; explicit `mode: 'off'` opts out):**
 *    When `config.mode` is `'sensitive'` or `'all'` (or specific entities are enabled via
 *    `config.entityOverrides`), invokes the platform's {@link IRowLevelSecurityEnforcementDriver}
 *    to emit native RLS policies (or filtered view wrappers) and missing filter/join indexes.
 */
export async function ReconcileRLSEnforcement(
    provider: IMetadataProvider,
    currentUser: UserInfo,
    config?: Partial<RLSEnforcementConfig>,
    sqlOutputDir?: string | null,
    conn?: CodeGenConnection | null,
    options?: ReconcileRLSEnforcementOptions
): Promise<RLSEnforcementReconciliationResult> {
    const effectiveConfig: RLSEnforcementConfig = {
        mode: config?.mode ?? 'sensitive',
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

    const onlyEntitySet =
        options?.OnlyEntities && options.OnlyEntities.length > 0
            ? new Set(options.OnlyEntities.map(name => name.trim().toLowerCase()))
            : null;
    const targetEntities = onlyEntitySet
        ? entities.filter(e => onlyEntitySet.has(e.Name.trim().toLowerCase()))
        : entities;

    // 1b. Enforce the Entity.RecordAccessModel invariant when running against a database connection:
    //     any entity carrying a ReadRLSFilterID never stays 'Catalog' (transitions to 'LegacyRowFilter'
    //     only; never auto-flips to 'RecordGrant').
    if (conn && targetEntities.length > 0) {
        const modelResult = await EnforceRecordAccessModelInvariant(targetEntities, {
            conn,
            platform: activePlatform,
        });
        warnings.push(...modelResult.Warnings);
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
    const coreSchema = MjCoreSchema() || '__mj';
    const reconciledNonCoreSchemas = new Set<string>();

    const liveState: LiveRLSEnforcementDBState | null = conn
        ? await LoadLiveRLSEnforcementState(conn, activePlatform, effectiveConfig.bypassRoleName)
        : null;

    const hasAnyEnabledOverride = Object.values(effectiveConfig.entityOverrides ?? {}).some(v => v === 'on');
    const allowDropPolicies = options?.AllowDropPolicies === true;

    // W2 (first-enable guard): Refuse creating or reconciling RLS policies if the active login
    // is NOT exempt — even when 0 policies currently exist — so we never lock out future runs.
    if (
        liveState &&
        (effectiveConfig.mode !== 'off' || hasAnyEnabledOverride) &&
        !options?.SkipExemptionCheck &&
        !liveState.LoginExempt
    ) {
        const msg = FormatRLSLoginExemptionError(
            liveState,
            activePlatform,
            effectiveConfig.bypassRoleName,
            liveState.ActivePolicyCount > 0 ? 'active-policies' : 'enabling-policies'
        );
        logError(`   RLS reconciliation refused: ${msg}`);
        return {
            Success: false,
            FiltersClassified: filtersClassified,
            FiltersUpdated: filtersUpdated,
            PlansGenerated: plansGenerated,
            FilesWritten: filesWritten,
            Warnings: [...warnings, msg],
            FailedApplyEntities: failedApplyEntities,
            PoliciesApplied: policiesApplied,
            PoliciesSkippedUnchanged: policiesSkippedUnchanged,
            PoliciesDropped: policiesDropped,
        };
    }

    // W1 (no accidental side-effect drop): `mj codegen` (AllowDropPolicies=false) must NEVER drop
    // live database RLS policies when `mode === 'off'`. Only explicit `mj rls reconcile --mode off`
    // removes database-level protection.
    if (
        liveState &&
        effectiveConfig.mode === 'off' &&
        !hasAnyEnabledOverride &&
        (liveState.PolicyHashesByTable.size > 0 || liveState.ViewWrapperHashesByView.size > 0) &&
        !allowDropPolicies
    ) {
        const liveTargets = [
            ...liveState.PolicyHashesByTable.keys(),
            ...liveState.ViewWrapperHashesByView.keys(),
        ].sort();
        const msg =
            `Live database RLS policies exist (${liveTargets.join(', ')}) while rlsEnforcement.mode='off'. ` +
            `Refusing to drop database RLS protection as a side effect. ` +
            `Run \`mj rls reconcile --mode off\` explicitly to remove protection, or update mj.config.cjs (\`rlsEnforcement: { mode: 'sensitive' }\`) to match the database.`;
        logError(`   RLS reconciliation refused: ${msg}`);
        return {
            Success: false,
            FiltersClassified: filtersClassified,
            FiltersUpdated: filtersUpdated,
            PlansGenerated: plansGenerated,
            FilesWritten: filesWritten,
            Warnings: [...warnings, msg],
            FailedApplyEntities: failedApplyEntities,
            PoliciesApplied: policiesApplied,
            PoliciesSkippedUnchanged: policiesSkippedUnchanged,
            PoliciesDropped: policiesDropped,
        };
    }

    const shouldInspectEntities =
        effectiveConfig.mode !== 'off' ||
        hasAnyEnabledOverride ||
        (liveState !== null && (liveState.PolicyHashesByTable.size > 0 || liveState.ViewWrapperHashesByView.size > 0));

    if (shouldInspectEntities) {
        for (const entity of targetEntities) {
            try {
                const entityPerms: EntityPermissionInfo[] = entity.Permissions ?? [];
                let baseViewSelectSQL = sqlOutputDir
                    ? extractGeneratedBaseViewSelectBody(sqlOutputDir, entity)
                    : undefined;
                let plan = GenerateEntityRLSEnforcementPlan(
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

                // When running standalone `mj rls reconcile` without generated `.view.generated.sql`
                // files on disk, fall back to inspecting the live DB catalog (`${BaseView}_Unfiltered`
                // first, else `${BaseView}`) so View-layer entities wrap AND restore cleanly.
                if (
                    !baseViewSelectSQL &&
                    conn &&
                    ((plan.Enabled && plan.Rules.Operations.Read.EffectiveLayer === 'View') ||
                        (!plan.Enabled && hasLiveViewWrapper && allowDropPolicies))
                ) {
                    baseViewSelectSQL = await extractLiveBaseViewSelectBody(conn, activePlatform, entity);
                    if (baseViewSelectSQL && plan.Enabled) {
                        plan = GenerateEntityRLSEnforcementPlan(
                            driver,
                            entity,
                            entityPerms,
                            filtersById,
                            catalog,
                            rolloutConfig,
                            {
                                BypassRoleName: effectiveConfig.bypassRoleName,
                                BaseViewSelectSQL: baseViewSelectSQL,
                                ...(liveState ? { ExistingIndexSignatures: liveState.ExistingIndexSignatures } : {}),
                            },
                            entities
                        );
                    }
                }

                if (!plan.Enabled) {
                    // W1: Dropping live DB RLS policies / view wrappers requires AllowDropPolicies=true
                    // (passed only by explicit `mj rls reconcile --mode off` / entity override reconciliation).
                    if ((hasLiveNativePolicy || hasLiveViewWrapper) && conn && typeof driver.GenerateDropEnforcement === 'function') {
                        if (!allowDropPolicies) {
                            failures++;
                            const msg =
                                `Entity '${entity.Name}' has live database RLS policies while disabled in config; ` +
                                `refusing to drop policies as a side effect. Run \`mj rls reconcile\` explicitly to drop.`;
                            warnings.push(msg);
                            logError(`   ${msg}`);
                            continue;
                        }
                        const dropDDL = driver.GenerateDropEnforcement(
                            entity,
                            { SchemaName: entity.SchemaName, BaseTable: entity.BaseTable, BaseView: entity.BaseView },
                            hasLiveViewWrapper && baseViewSelectSQL ? { BaseViewSelectSQL: baseViewSelectSQL } : undefined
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

                const ddlSeparator = activePlatform === 'sqlserver' ? '\nGO\n' : '\n\n';
                const combinedDDL = [plan.EnforcementDDL, plan.IndexDDL]
                    .map(s => s.trim())
                    .filter(s => s.length > 0)
                    .join(ddlSeparator);

                // W5 warm-twice idempotency: compare compiled RuleHash against the live DB hash AND
                // verify live DB RLS integrity (relrowsecurity, relforcerowsecurity, policy expression
                // digest, command coverage, and PostgreSQL dependent-view security_invoker/security_barrier).
                // Skip re-applying ONLY when the hash matches, integrity is intact, and no indexes are pending.
                const needsNative = plan.NativeOperations.length > 0;
                const needsView = plan.Rules.Operations.Read.EffectiveLayer === 'View';
                const liveNativeHash = liveState?.PolicyHashesByTable.get(tableKey) ?? null;
                const liveViewHash = liveState?.ViewWrapperHashesByView.get(viewKey) ?? null;
                const tableIntegrityViolations = liveState?.IntegrityViolationsByTable.get(tableKey) ?? [];
                const viewIntegrityViolations = liveState?.IntegrityViolationsByTable.get(viewKey) ?? [];
                const integrityIntact = tableIntegrityViolations.length === 0;
                const viewIntegrityIntact = viewIntegrityViolations.length === 0;
                const nativeMatches = !needsNative || (hasLiveNativePolicy && liveNativeHash === plan.RuleHash && integrityIntact);
                const viewMatches = !needsView || (hasLiveViewWrapper && liveViewHash === plan.RuleHash && viewIntegrityIntact);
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
                if (combinedDDL.length > 0 && entity.SchemaName.trim().toLowerCase() !== coreSchema.toLowerCase()) {
                    reconciledNonCoreSchemas.add(entity.SchemaName.trim());
                }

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

    // 3. Reconcile declarative `MaintainClosure` hierarchy triggers and Tier-1 `EntityAccessPolicy`
    //    projection triggers independently of RLS rollout mode so `RecordAccessGrant` & closures stay hot
    //    prior to activating `RecordAccessModel = 'RecordGrant'`.
    let declarativeResult: DeclarativeTriggerApplyResult | undefined;
    const hasClosureOrPolicyMetadata =
        options?.AccessPolicies !== undefined ||
        entities.some(
            (e) =>
                e.Name === 'MJ: Entity Access Policies' ||
                e.Name === 'MJ: Record Access Grants' ||
                (e.Fields ?? []).some((f) => f.ConfigurationObject?.Hierarchy?.MaintainClosure === true)
        );
    if (effectiveConfig && options?.ReconcileDeclarativeTriggers !== false && hasClosureOrPolicyMetadata) {
        const { Policies: loadedPolicies, Errors: loadErrors } = await loadActiveEntityAccessPoliciesForReconcile(
            conn ?? null,
            activePlatform,
            coreSchema,
            options?.AccessPolicies
        );
        if (loadErrors.length > 0) {
            failures += loadErrors.length;
            for (const err of loadErrors) {
                warnings.push(err);
                logError(`   ${err}`);
            }
        } else {
            declarativeResult = await ReconcileDeclarativeRecordAccess({
                Entities: entities,
                AccessPolicies: loadedPolicies,
                Platform: activePlatform,
                Conn: conn ?? null,
                SqlOutputDir: sqlOutputDir ?? null,
                CoreSchema: coreSchema,
                BypassRoleName: effectiveConfig.bypassRoleName,
            });
            filesWritten.push(...declarativeResult.FilesWritten);
            warnings.push(...declarativeResult.Warnings);
            if (!declarativeResult.Success) {
                failures += declarativeResult.Errors.length;
                for (const err of declarativeResult.Errors) {
                    warnings.push(err);
                    logError(`   ${err}`);
                }
            }
            if (
                declarativeResult.TriggersApplied.length > 0 ||
                declarativeResult.TriggersDropped.length > 0 ||
                declarativeResult.TriggersSkippedUnchanged.length > 0 ||
                declarativeResult.ContainmentEntitiesSynced.length > 0 ||
                declarativeResult.DriftProbeHelperApplied
            ) {
                logStatus(
                    `   RecordAccess declarative triggers [${activePlatform}]: applied ${declarativeResult.TriggersApplied.length}, ` +
                    `skipped ${declarativeResult.TriggersSkippedUnchanged.length} unchanged, dropped ${declarativeResult.TriggersDropped.length}` +
                    `${declarativeResult.ContainmentEntitiesSynced.length > 0 ? `, synced HasContainmentClosure on ${declarativeResult.ContainmentEntitiesSynced.join(', ')}` : ''}` +
                    `${declarativeResult.DriftProbeHelperApplied ? ', applied count-only drift probe helper' : ''}`
                );
            }
        }
    }

    if (activePlatform === 'sqlserver' && reconciledNonCoreSchemas.size > 0) {
        const schemaGrants = [...reconciledNonCoreSchemas]
            .sort()
            .map((schemaName) => `GRANT VIEW DEFINITION ON SCHEMA::[${schemaName}] TO [<runtime-login>];`)
            .join(' ');
        logStatus(
            `   Note: Applied SQL Server RLS policies outside [${coreSchema}]. Grant catalog visibility to your MJAPI runtime login so startup health checks can inspect them: ${schemaGrants}`
        );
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
        ...(declarativeResult ? { DeclarativeTriggers: declarativeResult } : {}),
    };
}

async function loadActiveEntityAccessPoliciesForReconcile(
    conn: CodeGenConnection | null,
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    explicitPolicies?: readonly EntityAccessPolicyInput[]
): Promise<{ Policies: EntityAccessPolicyInput[]; Errors: string[] }> {
    if (explicitPolicies !== undefined) {
        return {
            Policies: explicitPolicies.filter((p) => p.IsActive !== false),
            Errors: [],
        };
    }
    if (!conn) {
        return { Policies: [], Errors: [] };
    }
    const dialect = GetDialect(platform);
    const q = (c: string): string => dialect.Writer.QuoteIdentifier(c);
    const tbl = dialect.Writer.QuoteSchema(coreSchema, 'EntityAccessPolicy');
    const activePred = platform === 'postgresql' ? 'TRUE' : '1';
    try {
        const res = await conn.query(
            `SELECT ${q('ID')}, ${q('EntityID')}, ${q('Name')}, ${q('Description')}, ${q('PolicyKind')}, ` +
                `${q('SourceEntityID')}, ${q('TargetRecordField')}, ${q('PrincipalSourceType')}, ${q('PrincipalIDField')}, ` +
                `${q('VisibilityField')}, ${q('VisibilityTierMapJSON')}, ${q('DefaultMaxVisibilityTier')}, ` +
                `${q('InheritUpHierarchy')}, ${q('PropagatesToLinked')}, ${q('CanRead')}, ${q('CanUpdate')}, ` +
                `${q('CanDelete')}, ${q('CanShare')}, ${q('ParentEntityField')}, ${q('ConditionRulesJSON')}, ` +
                `${q('IsActive')}, ${q('Sequence')} FROM ${tbl} WHERE ${q('IsActive')} = ${activePred} ` +
                `ORDER BY ${q('EntityID')}, ${q('Sequence')}, ${q('Name')}`
        );
        const rows = (res.recordset ?? []) as Array<Record<string, unknown>>;
        const policies: EntityAccessPolicyInput[] = rows.map((r) => ({
            ID: typeof r.ID === 'string' ? r.ID : null,
            EntityID: String(r.EntityID ?? ''),
            Name: typeof r.Name === 'string' ? r.Name : null,
            Description: typeof r.Description === 'string' ? r.Description : null,
            PolicyKind: String(r.PolicyKind ?? '') as EntityAccessPolicyInput['PolicyKind'],
            SourceEntityID: typeof r.SourceEntityID === 'string' ? r.SourceEntityID : null,
            TargetRecordField: String(r.TargetRecordField ?? ''),
            PrincipalSourceType:
                typeof r.PrincipalSourceType === 'string'
                    ? (r.PrincipalSourceType as EntityAccessPolicyInput['PrincipalSourceType'])
                    : null,
            PrincipalIDField: typeof r.PrincipalIDField === 'string' ? r.PrincipalIDField : null,
            VisibilityField: typeof r.VisibilityField === 'string' ? r.VisibilityField : null,
            VisibilityTierMapJSON: typeof r.VisibilityTierMapJSON === 'string' ? r.VisibilityTierMapJSON : null,
            DefaultMaxVisibilityTier: Number(r.DefaultMaxVisibilityTier ?? 1) as EntityAccessPolicyInput['DefaultMaxVisibilityTier'],
            InheritUpHierarchy: r.InheritUpHierarchy === true || r.InheritUpHierarchy === 1,
            PropagatesToLinked: r.PropagatesToLinked !== false && r.PropagatesToLinked !== 0,
            CanRead: r.CanRead === true || r.CanRead === 1,
            CanUpdate: r.CanUpdate === true || r.CanUpdate === 1,
            CanDelete: r.CanDelete === true || r.CanDelete === 1,
            CanShare: r.CanShare === true || r.CanShare === 1,
            ParentEntityField: typeof r.ParentEntityField === 'string' ? r.ParentEntityField : null,
            ConditionRulesJSON: typeof r.ConditionRulesJSON === 'string' ? r.ConditionRulesJSON : null,
            IsActive: r.IsActive !== false && r.IsActive !== 0,
            Sequence: typeof r.Sequence === 'number' ? r.Sequence : Number(r.Sequence ?? 0),
        }));
        return { Policies: policies, Errors: [] };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Invalid object name|does not exist|relation .* does not exist/i.test(msg)) {
            return { Policies: [], Errors: [] };
        }
        return { Policies: [], Errors: [`Failed loading EntityAccessPolicy metadata: ${msg}`] };
    }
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
    return body
        .replace(/\$\{flyway:defaultSchema\}/g, () => entity.SchemaName)
        .replace(/;\s*$/, '')
        .trim();
}

/**
 * Strips leading SQL whitespace, `--` single-line comments, and `/* ... *\/` block comments
 * in strict O(n) linear time (avoiding regex backtracking on pathological comment sequences).
 */
function stripLeadingSQLCommentsAndWhitespace(sql: string): string {
    let i = 0;
    const n = sql.length;
    while (i < n) {
        const ch = sql[i];
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            i++;
        } else if (ch === '-' && i + 1 < n && sql[i + 1] === '-') {
            const nl = sql.indexOf('\n', i + 2);
            i = nl === -1 ? n : nl + 1;
        } else if (ch === '/' && i + 1 < n && sql[i + 1] === '*') {
            const close = sql.indexOf('*/', i + 2);
            i = close === -1 ? n : close + 2;
        } else {
            break;
        }
    }
    return sql.slice(i);
}

/**
 * Fallback view-body extractor for standalone `mj rls reconcile` (when `sqlOutputDir` is null or
 * `.view.generated.sql` is absent): reads `${BaseView}_Unfiltered` first (preserving the original
 * unfiltered SELECT if already wrapped), else `${BaseView}`, from the live database catalog.
 */
async function extractLiveBaseViewSelectBody(
    conn: CodeGenConnection,
    platform: 'sqlserver' | 'postgresql',
    entity: Pick<EntityInfo, 'SchemaName' | 'BaseView'>
): Promise<string | undefined> {
    if (!entity.BaseView) {
        return undefined;
    }
    const candidates = [`${entity.BaseView}_Unfiltered`, entity.BaseView];
    const escSchema = entity.SchemaName.replace(/'/g, "''");
    for (const viewName of candidates) {
        const escView = viewName.replace(/'/g, "''");
        try {
            if (platform === 'sqlserver') {
                const res = await conn.query(
                    `SELECT m.definition AS def ` +
                    `FROM sys.views v ` +
                    `INNER JOIN sys.schemas s ON s.schema_id = v.schema_id ` +
                    `INNER JOIN sys.sql_modules m ON m.object_id = v.object_id ` +
                    `WHERE s.name = N'${escSchema}' AND v.name = N'${escView}'`
                );
                const def = res.recordset?.[0]?.def;
                if (typeof def !== 'string' || !def.trim()) continue;
                // Strip leading line/block comments in O(n) before matching the CREATE [OR ALTER] VIEW header
                // so a comment containing the word "AS" or WITH SCHEMABINDING options cannot confuse extraction.
                const strippedHeader = stripLeadingSQLCommentsAndWhitespace(def);
                const match =
                    /^CREATE\s+(?:OR\s+ALTER\s+)?VIEW\s+(?:\[[^\]]+\]|"[^"]+"|[^\s(]+)(?:\s*\.\s*(?:\[[^\]]+\]|"[^"]+"|[^\s(]+))?(?:\s*\([^)]*\))?(?:\s+WITH\s+(?:ENCRYPTION|SCHEMABINDING|VIEW_METADATA)(?:\s*,\s*(?:ENCRYPTION|SCHEMABINDING|VIEW_METADATA))*)?\s+AS\b\s*([\s\S]*)$/i.exec(
                        strippedHeader
                    );
                const body = match?.[1]?.trim().replace(/;\s*$/, '').trim();
                const strippedBody = body ? stripLeadingSQLCommentsAndWhitespace(body) : '';
                if (body && /^(?:SELECT|WITH)\b/i.test(strippedBody)) {
                    return body;
                }
            } else {
                const res = await conn.query(
                    `SELECT pg_catalog.pg_get_viewdef(c.oid, true) AS def ` +
                    `FROM pg_catalog.pg_class c ` +
                    `INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ` +
                    `WHERE n.nspname = '${escSchema}' AND c.relname = '${escView}' AND c.relkind = 'v'`
                );
                const def = res.recordset?.[0]?.def;
                if (typeof def !== 'string' || !def.trim()) continue;
                const body = def.trim().replace(/;\s*$/, '').trim();
                if (body && /^(?:SELECT|WITH)\b/i.test(body)) {
                    return body;
                }
            }
        } catch {
            // Try next candidate view name
        }
    }
    return undefined;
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
