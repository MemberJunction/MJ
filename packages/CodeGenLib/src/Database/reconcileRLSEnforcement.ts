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
import { NormalizeUUID } from '@memberjunction/global';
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

/** Summary of a full {@link ReconcileRLSEnforcement} pass across classification, DDL, and declarative triggers. */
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

/** Outcome of enforcing the `Entity.RecordAccessModel` invariant across target entities. */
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
    const persistContext: ModelPersistenceContext = {
        conn: options.conn ?? null,
        coreSchema: options.mjSchema ?? MjCoreSchema(),
        dialect: GetDialect(options.platform),
        persistEntityModel: options.persistEntityModel,
    };

    for (const entity of entities) {
        if (!EntityHasActiveReadRLSFilter(entity) || entity.RecordAccessModel !== 'Catalog') {
            continue;
        }
        if (await persistLegacyRowFilterModel(entity, persistContext, warnings)) {
            entity.RecordAccessModel = 'LegacyRowFilter';
            transitioned.push(entity.Name);
        }
    }

    return { EntitiesTransitioned: transitioned, Warnings: warnings };
}

/** Snapshot of active RLS policies, view wrappers, index signatures, and integrity violations from the live database. */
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

/** Options controlling {@link CheckDBLoginRLSExemption} catalog inspection behavior. */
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

/** Options controlling {@link ReconcileRLSEnforcement} drop safety, entity scoping, and trigger passes. */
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

/** Result returned by {@link CheckDBLoginRLSExemption} summarizing policy presence and bypass status. */
export interface DBLoginRLSExemptionCheckResult {
    readonly HasActivePolicies: boolean;
    readonly ActivePolicyCount: number;
    readonly IsLoginExempt: boolean;
    readonly CurrentLoginName: string;
    readonly BypassRoleName: string;
    readonly ErrorMessage?: string;
}

type ActivePlatform = 'sqlserver' | 'postgresql';

interface ModelPersistenceContext {
    conn: CodeGenConnection | null;
    coreSchema: string;
    dialect: ReturnType<typeof GetDialect>;
    persistEntityModel?: (entity: EntityInfo, nextModel: EntityRecordAccessModel) => Promise<boolean>;
}

interface ProviderIntrospectionRequest {
    conn: CodeGenConnection;
    platform: ActivePlatform;
    bypassRoleName: string;
    includeIndexSignatures: boolean;
    coreSchemaName: string;
}

interface ReconciliationContext {
    provider: IMetadataProvider;
    currentUser: UserInfo;
    effectiveConfig: RLSEnforcementConfig;
    rolloutConfig: RLSEnforcementRolloutConfig;
    activePlatform: ActivePlatform;
    coreSchema: string;
    driver: IRowLevelSecurityEnforcementDriver;
    entities: EntityInfo[];
    targetEntities: EntityInfo[];
    catalog: ReturnType<typeof BuildRLSFilterCatalogFromMetadata>;
    filtersById: Map<string, RowLevelSecurityFilterInfo>;
    sqlOutputDir: string | null;
    conn: CodeGenConnection | null;
    liveState: LiveRLSEnforcementDBState | null;
    options?: ReconcileRLSEnforcementOptions;
}

interface ReconciliationAccumulator {
    filtersClassified: number;
    filtersUpdated: number;
    failures: number;
    warnings: string[];
    plansGenerated: RLSEntityDDLPlan[];
    filesWritten: string[];
    failedApplyEntities: string[];
    policiesApplied: string[];
    policiesSkippedUnchanged: string[];
    policiesDropped: string[];
    reconciledNonCoreSchemas: Set<string>;
}

interface ResolvedEntityPlan {
    entity: EntityInfo;
    plan: RLSEntityDDLPlan;
    baseViewSelectSQL: string | undefined;
    tableKey: string;
    viewKey: string;
    hasLiveNativePolicy: boolean;
    hasLiveViewWrapper: boolean;
}

interface DowngradeFiltersInput {
    provider: IMetadataProvider;
    currentUser: UserInfo;
    entity: EntityInfo;
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>;
    activePlatform: ActivePlatform;
    errorMessage: string;
}

interface RLSApplyResult {
    readonly Applied: boolean;
    readonly ErrorMessage?: string;
}

const ENTITY_ACCESS_POLICY_COLUMNS = [
    'ID',
    'EntityID',
    'Name',
    'Description',
    'PolicyKind',
    'SourceEntityID',
    'TargetRecordField',
    'PrincipalSourceType',
    'PrincipalIDField',
    'VisibilityField',
    'VisibilityTierMapJSON',
    'DefaultMaxVisibilityTier',
    'InheritUpHierarchy',
    'PropagatesToLinked',
    'CanRead',
    'CanUpdate',
    'CanDelete',
    'CanShare',
    'ParentEntityField',
    'ConditionRulesJSON',
    'IsActive',
    'Sequence',
] as const;

function getErrorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

async function persistLegacyRowFilterModel(
    entity: EntityInfo,
    ctx: ModelPersistenceContext,
    warnings: string[]
): Promise<boolean> {
    const nextModel: EntityRecordAccessModel = 'LegacyRowFilter';
    if (ctx.persistEntityModel) {
        return ctx.persistEntityModel(entity, nextModel);
    }
    if (!ctx.conn || !entity.ID) {
        return !ctx.conn;
    }
    try {
        const sql =
            `UPDATE ${ctx.dialect.QuoteSchema(ctx.coreSchema, 'Entity')} ` +
            `SET ${ctx.dialect.QuoteIdentifier('RecordAccessModel')} = ${ctx.dialect.QuoteStringLiteral(nextModel)} ` +
            `WHERE ${ctx.dialect.QuoteIdentifier('ID')} = ${ctx.dialect.QuoteStringLiteral(entity.ID)} ` +
            `AND ${ctx.dialect.QuoteIdentifier('RecordAccessModel')} = ${ctx.dialect.QuoteStringLiteral('Catalog')}`;
        await ctx.conn.query(sql);
        return true;
    } catch (e) {
        warnings.push(`Could not persist RecordAccessModel='LegacyRowFilter' for entity '${entity.Name}': ${getErrorMessage(e)}`);
        return false;
    }
}

async function introspectViaProviderMethod(req: ProviderIntrospectionRequest): Promise<RLSLiveEnforcementState> {
    const queryRunner = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
        const res = await req.conn.query(sql);
        return (res.recordset ?? []) as T[];
    };
    return req.platform === 'postgresql'
        ? PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner, req.bypassRoleName, {
              IncludeIndexSignatures: req.includeIndexSignatures,
          })
        : SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
              queryRunner,
              req.bypassRoleName,
              req.coreSchemaName,
              { IncludeIndexSignatures: req.includeIndexSignatures }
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
    const state = await introspectViaProviderMethod({
        conn,
        platform: activePlatform,
        bypassRoleName,
        includeIndexSignatures: false,
        coreSchemaName: options?.CoreSchemaName ?? '__mj',
    });
    if (state.CatalogWarning) {
        throw new Error(`RLS catalog inspection failed: ${state.CatalogWarning}`);
    }
    const hasActivePolicies = state.ActivePolicyCount > 0;
    const requireExemption = hasActivePolicies || options?.RequireExemptionEvenWithoutPolicies === true;
    const ErrorMessage = requireExemption && !state.LoginExempt
        ? FormatRLSLoginExemptionError(
              state,
              activePlatform,
              bypassRoleName,
              hasActivePolicies ? 'active-policies' : 'enabling-policies'
          )
        : undefined;
    return {
        HasActivePolicies: hasActivePolicies,
        ActivePolicyCount: state.ActivePolicyCount,
        IsLoginExempt: state.LoginExempt,
        CurrentLoginName: state.LoginName,
        BypassRoleName: bypassRoleName,
        ...(ErrorMessage ? { ErrorMessage } : {}),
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
    const state = await introspectViaProviderMethod({
        conn,
        platform: activePlatform,
        bypassRoleName,
        includeIndexSignatures: true,
        coreSchemaName,
    });
    if (state.CatalogWarning) {
        throw new Error(`RLS live catalog inspection failed: ${state.CatalogWarning}`);
    }
    const { LoginName, LoginExempt, ActivePolicyCount, PolicyHashes, ViewHashes, ExistingIndexSignatures } = state;
    return {
        LoginName,
        LoginExempt,
        ActivePolicyCount,
        PolicyHashesByTable: PolicyHashes,
        ViewWrapperHashesByView: ViewHashes,
        ExistingIndexSignatures,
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
    const ctx = buildReconciliationContext({
        provider,
        currentUser,
        config,
        sqlOutputDir: sqlOutputDir ?? null,
        conn: conn ?? null,
        options,
    });
    const acc: ReconciliationAccumulator = {
        filtersClassified: 0,
        filtersUpdated: 0,
        failures: 0,
        warnings: [],
        plansGenerated: [],
        filesWritten: [],
        failedApplyEntities: [],
        policiesApplied: [],
        policiesSkippedUnchanged: [],
        policiesDropped: [],
        reconciledNonCoreSchemas: new Set<string>(),
    };

    await classifyAllRLSFilters(ctx, provider?.RowLevelSecurityFilters ?? [], acc);

    if (ctx.conn && ctx.targetEntities.length > 0) {
        const modelResult = await EnforceRecordAccessModelInvariant(ctx.targetEntities, {
            conn: ctx.conn,
            platform: ctx.activePlatform,
        });
        acc.warnings.push(...modelResult.Warnings);
    }

    ctx.liveState = ctx.conn
        ? await LoadLiveRLSEnforcementState(ctx.conn, ctx.activePlatform, ctx.effectiveConfig.bypassRoleName)
        : null;

    if (!validatePreReconcileGuards(ctx, acc)) {
        return toReconciliationResult(acc);
    }

    await reconcileEnabledOrLiveEntities(ctx, acc);
    const declarativeResult = await reconcileDeclarativeTriggersPass(ctx, acc);
    logReconciliationSummaries(ctx, acc);

    return toReconciliationResult(acc, declarativeResult);
}

function buildReconciliationContext(input: {
    provider: IMetadataProvider;
    currentUser: UserInfo;
    config?: Partial<RLSEnforcementConfig>;
    sqlOutputDir: string | null;
    conn: CodeGenConnection | null;
    options?: ReconcileRLSEnforcementOptions;
}): ReconciliationContext {
    const effectiveConfig: RLSEnforcementConfig = {
        mode: input.config?.mode ?? 'sensitive',
        entityOverrides: input.config?.entityOverrides,
        allowBootstrapEntities: input.config?.allowBootstrapEntities ?? false,
        bypassRoleName: input.config?.bypassRoleName ?? 'mj_rls_bypass',
        classifyFilters: input.config?.classifyFilters ?? true,
    };
    const entities = input.provider?.Entities ?? [];
    const filters = input.provider?.RowLevelSecurityFilters ?? [];
    const activePlatform = resolveActivePlatform(input.provider);
    const onlyList = input.options?.OnlyEntities;
    const onlySet = onlyList && onlyList.length > 0 ? new Set(onlyList.map((n) => n.trim().toLowerCase())) : null;

    return {
        provider: input.provider,
        currentUser: input.currentUser,
        effectiveConfig,
        rolloutConfig: {
            Mode: effectiveConfig.mode,
            EntityOverrides: effectiveConfig.entityOverrides,
            AllowBootstrapEntities: effectiveConfig.allowBootstrapEntities,
        },
        activePlatform,
        coreSchema: MjCoreSchema() || '__mj',
        driver: activePlatform === 'postgresql'
            ? new PostgreSQLRLSEnforcementDriver()
            : new SQLServerRLSEnforcementDriver(),
        entities,
        targetEntities: onlySet ? entities.filter((e) => onlySet.has(e.Name.trim().toLowerCase())) : entities,
        catalog: BuildRLSFilterCatalogFromMetadata(entities),
        filtersById: new Map(filters.map((f) => [NormalizeUUID(f.ID), f])),
        sqlOutputDir: input.sqlOutputDir,
        conn: input.conn,
        liveState: null,
        options: input.options,
    };
}

function toReconciliationResult(
    acc: ReconciliationAccumulator,
    declarativeResult?: DeclarativeTriggerApplyResult
): RLSEnforcementReconciliationResult {
    return {
        Success: acc.failures === 0,
        FiltersClassified: acc.filtersClassified,
        FiltersUpdated: acc.filtersUpdated,
        PlansGenerated: acc.plansGenerated,
        FilesWritten: acc.filesWritten,
        Warnings: acc.warnings,
        FailedApplyEntities: acc.failedApplyEntities,
        PoliciesApplied: acc.policiesApplied,
        PoliciesSkippedUnchanged: acc.policiesSkippedUnchanged,
        PoliciesDropped: acc.policiesDropped,
        ...(declarativeResult ? { DeclarativeTriggers: declarativeResult } : {}),
    };
}

async function classifyAllRLSFilters(
    ctx: ReconciliationContext,
    filters: readonly RowLevelSecurityFilterInfo[],
    acc: ReconciliationAccumulator
): Promise<void> {
    if (!ctx.effectiveConfig.classifyFilters || filters.length === 0) {
        return;
    }
    const boundByFilterId = buildBoundEntitiesByFilterMap(ctx.entities);
    for (const filterInfo of filters) {
        await classifyAndPersistSingleFilter(ctx, filterInfo, boundByFilterId, acc);
    }
}

async function classifyAndPersistSingleFilter(
    ctx: ReconciliationContext,
    filterInfo: RowLevelSecurityFilterInfo,
    boundByFilterId: ReadonlyMap<string, EntityInfo[]>,
    acc: ReconciliationAccumulator
): Promise<void> {
    try {
        const boundEntities = boundByFilterId.get(NormalizeUUID(filterInfo.ID)) ?? [];
        const analysis = ClassifyRLSFilterRecord(filterInfo, boundEntities, ctx.catalog);
        acc.filtersClassified++;

        const newLayer = analysis.Platforms[ctx.activePlatform].Layer;
        if (!hasSemanticAnalysisChanged(filterInfo, newLayer, analysis)) {
            return;
        }

        const filterEntity = await ctx.provider.GetEntityObject<MJRowLevelSecurityFilterEntity>(
            'MJ: Row Level Security Filters',
            ctx.currentUser
        );
        if (!(await filterEntity.Load(filterInfo.ID))) {
            acc.warnings.push(`Could not load RLS filter '${filterInfo.Name}' (${filterInfo.ID}) to persist EnforcementAnalysis.`);
            return;
        }

        const analysisJson = JSON.stringify(analysis);
        const analyzedAt = new Date(analysis.AnalyzedAt);
        filterEntity.EnforcementAnalysis = analysisJson;
        filterEntity.EnforcementLayer = newLayer;
        filterEntity.EnforcementAnalyzedAt = analyzedAt;

        if (await filterEntity.Save()) {
            acc.filtersUpdated++;
            filterInfo.EnforcementAnalysis = analysisJson;
            filterInfo.EnforcementLayer = newLayer;
            filterInfo.EnforcementAnalyzedAt = analyzedAt;
            return;
        }

        acc.failures++;
        const errMsg = filterEntity.LatestResult?.CompleteMessage || filterEntity.LatestResult?.Message || 'unknown save error';
        logError(`   RLS classification save failed for filter '${filterInfo.Name}': ${errMsg}`);
    } catch (e) {
        acc.failures++;
        logError(`   RLS classification failed for filter '${filterInfo.Name}': ${getErrorMessage(e)}`);
    }
}

function validatePreReconcileGuards(ctx: ReconciliationContext, acc: ReconciliationAccumulator): boolean {
    if (!ctx.liveState) {
        return true;
    }
    const hasEnabledOverride = Object.values(ctx.effectiveConfig.entityOverrides ?? {}).some((v) => v === 'on');
    const modeActive = ctx.effectiveConfig.mode !== 'off' || hasEnabledOverride;

    // W2 (first-enable guard): Refuse creating or reconciling RLS policies if the active login
    // is NOT exempt — even when 0 policies currently exist — so we never lock out future runs.
    if (modeActive && !ctx.options?.SkipExemptionCheck && !ctx.liveState.LoginExempt) {
        const reason = ctx.liveState.ActivePolicyCount > 0 ? 'active-policies' : 'enabling-policies';
        const msg = FormatRLSLoginExemptionError(ctx.liveState, ctx.activePlatform, ctx.effectiveConfig.bypassRoleName, reason);
        acc.failures++;
        acc.warnings.push(msg);
        logError(`   RLS reconciliation refused: ${msg}`);
        return false;
    }

    const hasLivePolicies = ctx.liveState.PolicyHashesByTable.size > 0 || ctx.liveState.ViewWrapperHashesByView.size > 0;
    // W1 (no accidental side-effect drop): `mj codegen` (AllowDropPolicies=false) must NEVER drop
    // live database RLS policies when `mode === 'off'`.
    if (!modeActive && hasLivePolicies && ctx.options?.AllowDropPolicies !== true) {
        const liveTargets = [...ctx.liveState.PolicyHashesByTable.keys(), ...ctx.liveState.ViewWrapperHashesByView.keys()].sort();
        const msg =
            `Live database RLS policies exist (${liveTargets.join(', ')}) while rlsEnforcement.mode='off'. ` +
            `Refusing to drop database RLS protection as a side effect. ` +
            `Run \`mj rls reconcile --mode off\` explicitly to remove protection, or update mj.config.cjs (\`rlsEnforcement: { mode: 'sensitive' }\`) to match the database.`;
        acc.failures++;
        acc.warnings.push(msg);
        logError(`   RLS reconciliation refused: ${msg}`);
        return false;
    }

    return true;
}

async function reconcileEnabledOrLiveEntities(ctx: ReconciliationContext, acc: ReconciliationAccumulator): Promise<void> {
    const hasEnabledOverride = Object.values(ctx.effectiveConfig.entityOverrides ?? {}).some((v) => v === 'on');
    const hasLive = ctx.liveState !== null && (ctx.liveState.PolicyHashesByTable.size > 0 || ctx.liveState.ViewWrapperHashesByView.size > 0);
    if (ctx.effectiveConfig.mode === 'off' && !hasEnabledOverride && !hasLive) {
        return;
    }

    for (const entity of ctx.targetEntities) {
        try {
            await reconcileSingleEntity(ctx, entity, acc);
        } catch (e) {
            acc.failures++;
            logError(`   RLS DDL generation failed for entity '${entity.Name}': ${getErrorMessage(e)}`);
        }
    }
}

async function reconcileSingleEntity(
    ctx: ReconciliationContext,
    entity: EntityInfo,
    acc: ReconciliationAccumulator
): Promise<void> {
    const resolved = await resolveEntityPlanWithFallback(ctx, entity);
    if (!resolved.plan.Enabled) {
        await handleDisabledEntityPlan(ctx, resolved, acc);
        return;
    }

    if (resolved.plan.Rules.Operations.Read.EffectiveLayer === 'View' && !resolved.baseViewSelectSQL) {
        const missingViewMsg =
            `Entity '${entity.Name}' requires a View-layer RLS wrapper, but its unfiltered base-view SELECT body ` +
            `could not be extracted from '${entity.SchemaName}/${entity.BaseView}.view.generated.sql'; skipping wrapper ` +
            `emission rather than overwriting joined/virtual columns with SELECT * FROM BaseTable.`;
        acc.warnings.push(missingViewMsg);
        LogWarning(`   RLS enforcement warning: ${missingViewMsg}`);
        return;
    }

    if (resolved.plan.Warning) {
        acc.warnings.push(resolved.plan.Warning);
        LogWarning(`   RLS enforcement warning: ${resolved.plan.Warning}`);
    }

    const combinedDDL = [resolved.plan.EnforcementDDL, resolved.plan.IndexDDL]
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .join(ctx.activePlatform === 'sqlserver' ? '\nGO\n' : '\n\n');

    if (combinedDDL.length > 0 && ctx.conn && !(await applyOrSkipEntityDDL(ctx, resolved, combinedDDL, acc))) {
        return;
    }

    acc.plansGenerated.push(resolved.plan);
    recordAndWriteEntityDDL(ctx, entity, combinedDDL, acc);
}

async function resolveEntityPlanWithFallback(ctx: ReconciliationContext, entity: EntityInfo): Promise<ResolvedEntityPlan> {
    let baseViewSelectSQL = ctx.sqlOutputDir ? extractGeneratedBaseViewSelectBody(ctx.sqlOutputDir, entity) : undefined;
    let plan = buildPlanForEntity(ctx, entity, baseViewSelectSQL);

    const tableKey = `${entity.SchemaName.toLowerCase()}.${entity.BaseTable.toLowerCase()}`;
    const viewKey = `${entity.SchemaName.toLowerCase()}.${entity.BaseView.toLowerCase()}`;
    const hasLiveNativePolicy = ctx.liveState?.PolicyHashesByTable.has(tableKey) ?? false;
    const hasLiveViewWrapper = ctx.liveState?.ViewWrapperHashesByView.has(viewKey) ?? false;

    const needsWrap = plan.Enabled && plan.Rules.Operations.Read.EffectiveLayer === 'View';
    const needsDrop = !plan.Enabled && hasLiveViewWrapper && ctx.options?.AllowDropPolicies === true;
    if (!baseViewSelectSQL && ctx.conn && (needsWrap || needsDrop)) {
        baseViewSelectSQL = await extractLiveBaseViewSelectBody(ctx.conn, ctx.activePlatform, entity);
        if (baseViewSelectSQL && plan.Enabled) {
            plan = buildPlanForEntity(ctx, entity, baseViewSelectSQL);
        }
    }

    return { entity, plan, baseViewSelectSQL, tableKey, viewKey, hasLiveNativePolicy, hasLiveViewWrapper };
}

function buildPlanForEntity(ctx: ReconciliationContext, entity: EntityInfo, baseViewSelectSQL?: string): RLSEntityDDLPlan {
    return GenerateEntityRLSEnforcementPlan(
        ctx.driver,
        entity,
        entity.Permissions ?? [],
        ctx.filtersById,
        ctx.catalog,
        ctx.rolloutConfig,
        {
            BypassRoleName: ctx.effectiveConfig.bypassRoleName,
            ...(baseViewSelectSQL ? { BaseViewSelectSQL: baseViewSelectSQL } : {}),
            ...(ctx.liveState ? { ExistingIndexSignatures: ctx.liveState.ExistingIndexSignatures } : {}),
        },
        ctx.entities
    );
}

async function applyDropEnforcementDDL(
    ctx: ReconciliationContext,
    entityName: string,
    dropDDL: string,
    acc: ReconciliationAccumulator
): Promise<void> {
    if (dropDDL.trim().length === 0) {
        return;
    }
    const dropRes = await applyEntityRLSDDLAtomically(ctx.conn!, dropDDL, ctx.activePlatform);
    if (dropRes.Applied) {
        acc.policiesDropped.push(entityName);
        return;
    }
    acc.failures++;
    logError(`   RLS drop failed for entity '${entityName}': ${dropRes.ErrorMessage ?? 'unknown database error'}`);
}

function cleanupStaleEnforcementFile(sqlOutputDir: string | null, entity: EntityInfo): void {
    if (!sqlOutputDir) {
        return;
    }
    const staleFile = path.join(sqlOutputDir, entity.SchemaName, `_rls_enforcement.${entity.BaseTable}.sql`);
    if (fs.existsSync(staleFile)) {
        try {
            fs.unlinkSync(staleFile);
        } catch {
            // Best-effort cleanup of stale generated SQL file when enforcement is turned off.
        }
    }
}

async function handleDisabledEntityPlan(
    ctx: ReconciliationContext,
    resolved: ResolvedEntityPlan,
    acc: ReconciliationAccumulator
): Promise<void> {
    const { entity, hasLiveNativePolicy, hasLiveViewWrapper, baseViewSelectSQL } = resolved;
    const canDrop =
        (hasLiveNativePolicy || hasLiveViewWrapper) &&
        Boolean(ctx.conn) &&
        typeof ctx.driver.GenerateDropEnforcement === 'function';
    if (canDrop && ctx.options?.AllowDropPolicies !== true) {
        acc.failures++;
        const msg =
            `Entity '${entity.Name}' has live database RLS policies while disabled in config; ` +
            `refusing to drop policies as a side effect. Run \`mj rls reconcile\` explicitly to drop.`;
        acc.warnings.push(msg);
        logError(`   ${msg}`);
        return;
    }
    if (canDrop) {
        const dropOptions = hasLiveViewWrapper && baseViewSelectSQL ? { BaseViewSelectSQL: baseViewSelectSQL } : undefined;
        const dropDDL = ctx.driver.GenerateDropEnforcement!(
            entity,
            { SchemaName: entity.SchemaName, BaseTable: entity.BaseTable, BaseView: entity.BaseView },
            dropOptions
        );
        await applyDropEnforcementDDL(ctx, entity.Name, dropDDL, acc);
    }
    cleanupStaleEnforcementFile(ctx.sqlOutputDir, entity);
}

function isLayerValidInLiveState(
    needed: boolean,
    hasLive: boolean,
    liveHash: string | null | undefined,
    meta: { expectedHash: string; violations: readonly string[] | undefined }
): boolean {
    if (!needed) {
        return true;
    }
    return hasLive && liveHash === meta.expectedHash && (meta.violations ?? []).length === 0;
}

function isLiveEnforcementUpToDate(liveState: LiveRLSEnforcementDBState | null, resolved: ResolvedEntityPlan): boolean {
    if (!liveState || resolved.plan.IndexDDL.trim().length > 0) {
        return false;
    }
    const { plan, tableKey, viewKey, hasLiveNativePolicy, hasLiveViewWrapper } = resolved;
    const nativeOk = isLayerValidInLiveState(
        plan.NativeOperations.length > 0,
        hasLiveNativePolicy,
        liveState.PolicyHashesByTable.get(tableKey),
        { expectedHash: plan.RuleHash, violations: liveState.IntegrityViolationsByTable.get(tableKey) }
    );
    const viewOk = isLayerValidInLiveState(
        plan.Rules.Operations.Read.EffectiveLayer === 'View',
        hasLiveViewWrapper,
        liveState.ViewWrapperHashesByView.get(viewKey),
        { expectedHash: plan.RuleHash, violations: liveState.IntegrityViolationsByTable.get(viewKey) }
    );
    return nativeOk && viewOk;
}

async function applyOrSkipEntityDDL(
    ctx: ReconciliationContext,
    resolved: ResolvedEntityPlan,
    combinedDDL: string,
    acc: ReconciliationAccumulator
): Promise<boolean> {
    if (isLiveEnforcementUpToDate(ctx.liveState, resolved)) {
        acc.policiesSkippedUnchanged.push(resolved.entity.Name);
        return true;
    }

    const applyResult = await applyEntityRLSDDLAtomically(ctx.conn!, combinedDDL, ctx.activePlatform);
    if (applyResult.Applied) {
        acc.policiesApplied.push(resolved.entity.Name);
        return true;
    }

    const errorMsg = applyResult.ErrorMessage ?? 'unknown database error';
    acc.failedApplyEntities.push(resolved.entity.Name);
    const rejectMsg =
        `Database rejected generated ${resolved.plan.EffectiveLayer} RLS DDL for entity '${resolved.entity.Name}' ` +
        `(${resolved.entity.SchemaName}.${resolved.entity.BaseTable}); rolled back to previous enforcement and ` +
        `downgraded bound filter(s) from Native: ${errorMsg}`;
    acc.warnings.push(rejectMsg);
    LogWarning(`   RLS enforcement apply warning: ${rejectMsg}`);

    acc.filtersUpdated += await downgradeEntityFiltersOnApplyFailure(
        {
            provider: ctx.provider,
            currentUser: ctx.currentUser,
            entity: resolved.entity,
            filtersById: ctx.filtersById,
            activePlatform: ctx.activePlatform,
            errorMessage: errorMsg,
        },
        acc.warnings
    );
    return false;
}

function recordAndWriteEntityDDL(
    ctx: ReconciliationContext,
    entity: EntityInfo,
    combinedDDL: string,
    acc: ReconciliationAccumulator
): void {
    if (combinedDDL.length === 0) {
        return;
    }
    if (entity.SchemaName.trim().toLowerCase() !== ctx.coreSchema.toLowerCase()) {
        acc.reconciledNonCoreSchemas.add(entity.SchemaName.trim());
    }
    if (!ctx.sqlOutputDir) {
        return;
    }
    const schemaDir = path.join(ctx.sqlOutputDir, entity.SchemaName);
    fs.mkdirSync(schemaDir, { recursive: true });
    const filePath = path.join(schemaDir, `_rls_enforcement.${entity.BaseTable}.sql`);
    let existing: string | null = null;
    try {
        existing = fs.readFileSync(filePath, 'utf8');
    } catch {
        // File does not exist yet
    }
    if (existing !== combinedDDL) {
        fs.writeFileSync(filePath, combinedDDL, 'utf8');
        acc.filesWritten.push(filePath);
    }
}

async function reconcileDeclarativeTriggersPass(
    ctx: ReconciliationContext,
    acc: ReconciliationAccumulator
): Promise<DeclarativeTriggerApplyResult | undefined> {
    const hasMetadata =
        ctx.options?.AccessPolicies !== undefined ||
        ctx.entities.some(
            (e) =>
                e.Name === 'MJ: Entity Access Policies' ||
                e.Name === 'MJ: Record Access Grants' ||
                (e.Fields ?? []).some((f) => f.ConfigurationObject?.Hierarchy?.MaintainClosure === true)
        );
    if (ctx.options?.ReconcileDeclarativeTriggers === false || !hasMetadata) {
        return undefined;
    }

    const { Policies: loadedPolicies, Errors: loadErrors } = await loadActiveEntityAccessPoliciesForReconcile(
        ctx.conn,
        ctx.activePlatform,
        ctx.coreSchema,
        ctx.options?.AccessPolicies
    );
    if (loadErrors.length > 0) {
        recordErrors(acc, loadErrors);
        return undefined;
    }

    const declarativeResult = await ReconcileDeclarativeRecordAccess({
        Entities: ctx.entities,
        AccessPolicies: loadedPolicies,
        Platform: ctx.activePlatform,
        Conn: ctx.conn,
        SqlOutputDir: ctx.sqlOutputDir,
        CoreSchema: ctx.coreSchema,
        BypassRoleName: ctx.effectiveConfig.bypassRoleName,
    });
    acc.filesWritten.push(...declarativeResult.FilesWritten);
    acc.warnings.push(...declarativeResult.Warnings);
    if (!declarativeResult.Success) {
        recordErrors(acc, declarativeResult.Errors);
    }
    const triggerActivity =
        declarativeResult.DriftProbeHelperApplied ||
        [
            declarativeResult.TriggersApplied,
            declarativeResult.TriggersDropped,
            declarativeResult.TriggersSkippedUnchanged,
            declarativeResult.ContainmentEntitiesSynced,
        ].some((items) => items.length > 0);
    if (triggerActivity) {
        logStatus(
            `   RecordAccess declarative triggers [${ctx.activePlatform}]: applied ${declarativeResult.TriggersApplied.length}, ` +
                `skipped ${declarativeResult.TriggersSkippedUnchanged.length} unchanged, dropped ${declarativeResult.TriggersDropped.length}` +
                `${declarativeResult.ContainmentEntitiesSynced.length > 0 ? `, synced HasContainmentClosure on ${declarativeResult.ContainmentEntitiesSynced.join(', ')}` : ''}` +
                `${declarativeResult.DriftProbeHelperApplied ? ', applied count-only drift probe helper' : ''}`
        );
    }
    return declarativeResult;
}

function recordErrors(acc: ReconciliationAccumulator, errors: readonly string[]): void {
    acc.failures += errors.length;
    for (const err of errors) {
        acc.warnings.push(err);
        logError(`   ${err}`);
    }
}

function logReconciliationSummaries(ctx: ReconciliationContext, acc: ReconciliationAccumulator): void {
    if (ctx.activePlatform === 'sqlserver' && acc.reconciledNonCoreSchemas.size > 0) {
        const schemaGrants = [...acc.reconciledNonCoreSchemas]
            .sort()
            .map((schemaName) => `GRANT VIEW DEFINITION ON SCHEMA::[${schemaName}] TO [<runtime-login>];`)
            .join(' ');
        logStatus(
            `   Note: Applied SQL Server RLS policies outside [${ctx.coreSchema}]. Grant catalog visibility to your MJAPI runtime login so startup health checks can inspect them: ${schemaGrants}`
        );
    }

    const rlsActivity =
        acc.filtersUpdated > 0 ||
        acc.failedApplyEntities.length > 0 ||
        [acc.policiesApplied, acc.policiesDropped, acc.filesWritten].some((items) => items.length > 0);
    if (rlsActivity) {
        logStatus(
            `   Row-level security: classified ${acc.filtersClassified} filter(s) (${acc.filtersUpdated} updated), ` +
                `applied ${acc.policiesApplied.length}, skipped ${acc.policiesSkippedUnchanged.length} unchanged, dropped ${acc.policiesDropped.length}` +
                `${acc.failedApplyEntities.length > 0 ? `, ${acc.failedApplyEntities.length} entity(ies) rolled back after DB compile rejection` : ''} [mode=${ctx.effectiveConfig.mode}]`
        );
    }
}

function readOptionalBool(value: unknown, fallback: boolean): boolean {
    return fallback ? value !== false && value !== 0 : value === true || value === 1;
}

function readOptionalStr(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

function mapRowToEntityAccessPolicyInput(r: Record<string, unknown>): EntityAccessPolicyInput {
    const seq = typeof r.Sequence === 'number' ? r.Sequence : Number(r.Sequence ?? 0);
    return {
        ID: readOptionalStr(r.ID),
        EntityID: String(r.EntityID ?? ''),
        Name: readOptionalStr(r.Name),
        Description: readOptionalStr(r.Description),
        PolicyKind: String(r.PolicyKind ?? '') as EntityAccessPolicyInput['PolicyKind'],
        SourceEntityID: readOptionalStr(r.SourceEntityID),
        TargetRecordField: String(r.TargetRecordField ?? ''),
        PrincipalSourceType: readOptionalStr(r.PrincipalSourceType) as EntityAccessPolicyInput['PrincipalSourceType'],
        PrincipalIDField: readOptionalStr(r.PrincipalIDField),
        VisibilityField: readOptionalStr(r.VisibilityField),
        VisibilityTierMapJSON: readOptionalStr(r.VisibilityTierMapJSON),
        DefaultMaxVisibilityTier: Number(r.DefaultMaxVisibilityTier ?? 1) as EntityAccessPolicyInput['DefaultMaxVisibilityTier'],
        InheritUpHierarchy: readOptionalBool(r.InheritUpHierarchy, false),
        PropagatesToLinked: readOptionalBool(r.PropagatesToLinked, true),
        CanRead: readOptionalBool(r.CanRead, false),
        CanUpdate: readOptionalBool(r.CanUpdate, false),
        CanDelete: readOptionalBool(r.CanDelete, false),
        CanShare: readOptionalBool(r.CanShare, false),
        ParentEntityField: readOptionalStr(r.ParentEntityField),
        ConditionRulesJSON: readOptionalStr(r.ConditionRulesJSON),
        IsActive: readOptionalBool(r.IsActive, true),
        Sequence: seq,
    };
}

async function loadActiveEntityAccessPoliciesForReconcile(
    conn: CodeGenConnection | null,
    platform: ActivePlatform,
    coreSchema: string,
    explicitPolicies?: readonly EntityAccessPolicyInput[]
): Promise<{ Policies: EntityAccessPolicyInput[]; Errors: string[] }> {
    if (explicitPolicies !== undefined) {
        return { Policies: explicitPolicies.filter((p) => p.IsActive !== false), Errors: [] };
    }
    if (!conn) {
        return { Policies: [], Errors: [] };
    }

    const dialect = GetDialect(platform);
    const quote = (col: string): string => dialect.Writer.QuoteIdentifier(col);
    const tbl = dialect.Writer.QuoteSchema(coreSchema, 'EntityAccessPolicy');
    const activePred = platform === 'postgresql' ? 'TRUE' : '1';
    try {
        const res = await conn.query(
            `SELECT ${ENTITY_ACCESS_POLICY_COLUMNS.map(quote).join(', ')} FROM ${tbl} WHERE ${quote('IsActive')} = ${activePred} ` +
                `ORDER BY ${quote('EntityID')}, ${quote('Sequence')}, ${quote('Name')}`
        );
        const rows = (res.recordset ?? []) as Array<Record<string, unknown>>;
        return { Policies: rows.map(mapRowToEntityAccessPolicyInput), Errors: [] };
    } catch (err) {
        const msg = getErrorMessage(err);
        if (/Invalid object name|does not exist|relation .* does not exist/i.test(msg)) {
            return { Policies: [], Errors: [] };
        }
        return { Policies: [], Errors: [`Failed loading EntityAccessPolicy metadata: ${msg}`] };
    }
}

async function runDDLBatches(
    runner: { query: (sql: string) => Promise<unknown> },
    batches: readonly string[],
    commit?: () => Promise<void>
): Promise<RLSApplyResult> {
    try {
        for (const batch of batches) {
            await runner.query(batch);
        }
        if (commit) {
            await commit();
        }
        return { Applied: true };
    } catch (err) {
        return { Applied: false, ErrorMessage: getErrorMessage(err) };
    }
}

async function applyEntityRLSDDLAtomically(
    conn: CodeGenConnection,
    combinedDDL: string,
    activePlatform: ActivePlatform
): Promise<RLSApplyResult> {
    const batches = activePlatform === 'sqlserver'
        ? combinedDDL.split(/^\s*GO\s*$/gim).map((b) => b.trim()).filter((b) => b.length > 0)
        : [combinedDDL];

    if (typeof conn.beginTransaction !== 'function') {
        return runDDLBatches(conn, batches);
    }

    const tx = await conn.beginTransaction();
    const result = await runDDLBatches(tx, batches, () => tx.commit());
    if (result.Applied) {
        return result;
    }
    try {
        await tx.rollback();
    } catch (rollbackErr) {
        LogWarning(`   RLS enforcement rollback warning: ${getErrorMessage(rollbackErr)}`);
    }
    return result;
}

async function downgradeEntityFiltersOnApplyFailure(
    input: DowngradeFiltersInput,
    warnings: string[]
): Promise<number> {
    const boundFilterIds = collectNormalizedPermissionFilterIds(input.entity.Permissions ?? []);
    const reason = `Database rejected generated RLS DDL for '${input.entity.Name}' at apply time: ${input.errorMessage}`;
    const analyzedAt = new Date();
    let updatedCount = 0;

    for (const normId of boundFilterIds) {
        const filterInfo = input.filtersById.get(normId);
        if (filterInfo && (await downgradeSingleFilterRecord(input, filterInfo, { reason, analyzedAt }, warnings))) {
            updatedCount++;
        }
    }
    return updatedCount;
}

function buildDowngradedAnalysisJson(
    filterInfo: RowLevelSecurityFilterInfo,
    activePlatform: ActivePlatform,
    meta: { reason: string; analyzedAt: Date }
): { shouldDowngrade: boolean; nextAnalysisJson: string | null | undefined } {
    let parsed: IRowLevelSecurityEnforcementAnalysis | null = null;
    if (filterInfo.EnforcementAnalysis) {
        try {
            parsed = JSON.parse(filterInfo.EnforcementAnalysis) as IRowLevelSecurityEnforcementAnalysis;
        } catch {
            parsed = null;
        }
    }
    const currentLayer = parsed?.Platforms?.[activePlatform]?.Layer ?? filterInfo.EnforcementLayer;
    if (currentLayer === 'Application' && filterInfo.EnforcementLayer === 'Application') {
        return { shouldDowngrade: false, nextAnalysisJson: filterInfo.EnforcementAnalysis };
    }
    if (!parsed) {
        return { shouldDowngrade: true, nextAnalysisJson: filterInfo.EnforcementAnalysis };
    }
    const prevPlatform = parsed.Platforms[activePlatform];
    const reasons = prevPlatform.Reasons.includes(meta.reason)
        ? prevPlatform.Reasons
        : [...prevPlatform.Reasons, meta.reason];
    const nextAnalysis: IRowLevelSecurityEnforcementAnalysis = {
        ...parsed,
        AnalyzedAt: meta.analyzedAt.toISOString(),
        Platforms: {
            ...parsed.Platforms,
            [activePlatform]: { ...prevPlatform, Layer: 'Application', Reasons: reasons },
        },
    };
    return { shouldDowngrade: true, nextAnalysisJson: JSON.stringify(nextAnalysis) };
}

async function downgradeSingleFilterRecord(
    input: DowngradeFiltersInput,
    filterInfo: RowLevelSecurityFilterInfo,
    meta: { reason: string; analyzedAt: Date },
    warnings: string[]
): Promise<boolean> {
    const { shouldDowngrade, nextAnalysisJson } = buildDowngradedAnalysisJson(filterInfo, input.activePlatform, meta);
    if (!shouldDowngrade) {
        return false;
    }

    filterInfo.EnforcementLayer = 'Application';
    if (nextAnalysisJson) {
        filterInfo.EnforcementAnalysis = nextAnalysisJson;
    }
    filterInfo.EnforcementAnalyzedAt = meta.analyzedAt;

    if (typeof input.provider.GetEntityObject !== 'function') {
        return false;
    }

    try {
        const filterEntity = await input.provider.GetEntityObject<MJRowLevelSecurityFilterEntity>(
            'MJ: Row Level Security Filters',
            input.currentUser
        );
        if (!(await filterEntity.Load(filterInfo.ID))) {
            warnings.push(`Could not load RLS filter '${filterInfo.Name}' (${filterInfo.ID}) to downgrade EnforcementLayer after apply failure.`);
            return false;
        }
        filterEntity.EnforcementLayer = 'Application';
        if (nextAnalysisJson) {
            filterEntity.EnforcementAnalysis = nextAnalysisJson;
        }
        filterEntity.EnforcementAnalyzedAt = meta.analyzedAt;
        if (await filterEntity.Save()) {
            return true;
        }
        const errMsg = filterEntity.LatestResult?.CompleteMessage || filterEntity.LatestResult?.Message || 'unknown save error';
        warnings.push(`Could not persist downgraded EnforcementLayer for RLS filter '${filterInfo.Name}': ${errMsg}`);
        return false;
    } catch (e) {
        warnings.push(`Could not persist downgraded EnforcementLayer for RLS filter '${filterInfo.Name}': ${getErrorMessage(e)}`);
        return false;
    }
}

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

function skipCommentUntil(sql: string, start: number, closeToken: string): number {
    const idx = sql.indexOf(closeToken, start + 2);
    return idx === -1 ? sql.length : idx + closeToken.length;
}

function stripLeadingSQLCommentsAndWhitespace(sql: string): string {
    let i = 0;
    while (i < sql.length) {
        if (' \t\r\n'.includes(sql[i])) {
            i++;
        } else if (sql.startsWith('--', i)) {
            i = skipCommentUntil(sql, i, '\n');
        } else if (sql.startsWith('/*', i)) {
            i = skipCommentUntil(sql, i, '*/');
        } else {
            return sql.slice(i);
        }
    }
    return '';
}

function extractBodyFromViewDefinition(def: string, platform: ActivePlatform): string | undefined {
    if (platform === 'postgresql') {
        const body = def.trim().replace(/;\s*$/, '').trim();
        return body && /^(?:SELECT|WITH)\b/i.test(body) ? body : undefined;
    }
    const strippedHeader = stripLeadingSQLCommentsAndWhitespace(def);
    const headerMatch =
        /^CREATE\s+(?:OR\s+ALTER\s+)?VIEW\s+(?:\[(?:[^\]]|\]\])+\]|"(?:[^"]|"")+"|[^\s.(]+)(?:\s*\.\s*(?:\[(?:[^\]]|\]\])+\]|"(?:[^"]|"")+"|[^\s.(]+))?(?:\s*\([^)]*\))?/i.exec(
            strippedHeader
        );
    if (!headerMatch) {
        return undefined;
    }
    let pos = headerMatch[0].length;
    const withMatch = /^\s+WITH\s+(?:ENCRYPTION|SCHEMABINDING|VIEW_METADATA)\b/i.exec(strippedHeader.slice(pos));
    if (withMatch) {
        pos += withMatch[0].length;
        const nextOptRe = /\s*,\s*(?:ENCRYPTION|SCHEMABINDING|VIEW_METADATA)\b/iy;
        for (nextOptRe.lastIndex = pos; nextOptRe.exec(strippedHeader); nextOptRe.lastIndex = pos) {
            pos = nextOptRe.lastIndex;
        }
    }
    const asMatch = /^\s+AS\b\s*/i.exec(strippedHeader.slice(pos));
    const body = asMatch ? strippedHeader.slice(pos + asMatch[0].length).trim().replace(/;\s*$/, '').trim() : '';
    const strippedBody = body ? stripLeadingSQLCommentsAndWhitespace(body) : '';
    return body && /^(?:SELECT|WITH)\b/i.test(strippedBody) ? body : undefined;
}

async function extractLiveBaseViewSelectBody(
    conn: CodeGenConnection,
    platform: ActivePlatform,
    entity: Pick<EntityInfo, 'SchemaName' | 'BaseView'>
): Promise<string | undefined> {
    if (!entity.BaseView) {
        return undefined;
    }
    const candidates = [`${entity.BaseView}_Unfiltered`, entity.BaseView];
    const escSchema = entity.SchemaName.replace(/'/g, "''");
    for (const viewName of candidates) {
        const escView = viewName.replace(/'/g, "''");
        const query = platform === 'sqlserver'
            ? `SELECT m.definition AS def FROM sys.views v INNER JOIN sys.schemas s ON s.schema_id = v.schema_id INNER JOIN sys.sql_modules m ON m.object_id = v.object_id WHERE s.name = N'${escSchema}' AND v.name = N'${escView}'`
            : `SELECT pg_catalog.pg_get_viewdef(c.oid, true) AS def FROM pg_catalog.pg_class c INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${escSchema}' AND c.relname = '${escView}' AND c.relkind = 'v'`;
        try {
            const res = await conn.query(query);
            const def = res.recordset?.[0]?.def;
            const body = typeof def === 'string' && def.trim() ? extractBodyFromViewDefinition(def, platform) : undefined;
            if (body) {
                return body;
            }
        } catch {
            // Try next candidate view name
        }
    }
    return undefined;
}

function resolveActivePlatform(provider: IMetadataProvider): ActivePlatform {
    if (provider instanceof DatabaseProviderBase && provider.PlatformKey === 'postgresql') {
        return 'postgresql';
    }
    const platformCarrier = provider as { PlatformKey?: string };
    return platformCarrier?.PlatformKey === 'postgresql' ? 'postgresql' : 'sqlserver';
}

function collectNormalizedPermissionFilterIds(perms: readonly EntityPermissionInfo[]): Set<string> {
    const ids = new Set<string>();
    for (const perm of perms) {
        for (const rawId of [
            perm.ReadRLSFilterID,
            perm.CreateRLSFilterID,
            perm.UpdateRLSFilterID,
            perm.DeleteRLSFilterID,
        ]) {
            if (rawId) {
                ids.add(NormalizeUUID(rawId));
            }
        }
    }
    return ids;
}

function buildBoundEntitiesByFilterMap(entities: readonly EntityInfo[]): Map<string, EntityInfo[]> {
    const map = new Map<string, EntityInfo[]>();
    for (const entity of entities) {
        for (const normId of collectNormalizedPermissionFilterIds(entity.Permissions ?? [])) {
            const list = map.get(normId);
            if (list) {
                list.push(entity);
            } else {
                map.set(normId, [entity]);
            }
        }
    }
    return map;
}

function hasSemanticAnalysisChanged(
    existing: RowLevelSecurityFilterInfo,
    newLayer: 'Native' | 'View' | 'Application',
    nextAnalysis: IRowLevelSecurityEnforcementAnalysis
): boolean {
    if (existing.EnforcementLayer !== newLayer || !existing.EnforcementAnalysis) {
        return true;
    }
    try {
        const parsed = JSON.parse(existing.EnforcementAnalysis) as Partial<IRowLevelSecurityEnforcementAnalysis>;
        const canonical = (a: Partial<IRowLevelSecurityEnforcementAnalysis>) =>
            JSON.stringify({ ClassifierVersion: a.ClassifierVersion, Platforms: a.Platforms, BoundEntities: a.BoundEntities });
        return canonical(parsed) !== canonical(nextAnalysis);
    } catch {
        return true;
    }
}
