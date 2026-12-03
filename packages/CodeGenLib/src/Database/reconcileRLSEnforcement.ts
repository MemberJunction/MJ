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
 * 2. **Rollout-gated DDL generation (ships switched `'off'` by default):**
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
                plansGenerated.push(plan);
                if (plan.Warning) {
                    warnings.push(plan.Warning);
                    LogWarning(`   RLS enforcement warning: ${plan.Warning}`);
                }

                const combinedDDL = [plan.EnforcementDDL, plan.IndexDDL]
                    .map(s => s.trim())
                    .filter(s => s.length > 0)
                    .join('\n\n');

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

                if (combinedDDL.length > 0 && conn) {
                    const batches = activePlatform === 'sqlserver'
                        ? combinedDDL.split(/^\s*GO\s*$/gim).map(b => b.trim()).filter(b => b.length > 0)
                        : [combinedDDL];
                    for (const batch of batches) {
                        await conn.query(batch);
                    }
                }
            } catch (e) {
                failures++;
                logError(`   RLS DDL generation failed for entity '${entity.Name}': ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }

    if (filtersUpdated > 0 || plansGenerated.length > 0) {
        logStatus(
            `   Row-level security: classified ${filtersClassified} filter(s) (${filtersUpdated} updated), ` +
            `generated enforcement DDL for ${plansGenerated.length} entity(ies) [mode=${effectiveConfig.mode}]`
        );
    }

    return {
        Success: failures === 0,
        FiltersClassified: filtersClassified,
        FiltersUpdated: filtersUpdated,
        PlansGenerated: plansGenerated,
        FilesWritten: filesWritten,
        Warnings: warnings,
    };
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
