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

    const hasAnyEnabledOverride = Object.values(effectiveConfig.entityOverrides ?? {}).some(v => v === 'on');
    if (effectiveConfig.mode !== 'off' || hasAnyEnabledOverride) {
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
                    },
                    entities
                );
                if (!plan.Enabled) {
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

                // Compile check at apply time (Wave 3 carry-over #1): apply DDL atomically inside a
                // transaction BEFORE updating the generated SQL file on disk. If the database rejects
                // the generated policy, predicate function, or wrapper, roll back so the entity stays
                // on its previous enforcement, report a warning, and mark its bound filter(s) not Native.
                if (combinedDDL.length > 0 && conn) {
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

    if (filtersUpdated > 0 || plansGenerated.length > 0 || failedApplyEntities.length > 0) {
        logStatus(
            `   Row-level security: classified ${filtersClassified} filter(s) (${filtersUpdated} updated), ` +
            `generated enforcement DDL for ${plansGenerated.length} entity(ies)` +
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
