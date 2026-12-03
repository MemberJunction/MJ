import {
    AssertEntityEligibleForRLSEnforcement,
    EntityInfo,
    EntityPermissionInfo,
    ParsePlatformVariants,
    ResolvePlatformVariant,
    RowLevelSecurityFilterInfo,
    type DatabasePlatform,
    type RLSEnforcementRolloutConfig,
    type RLSSessionStamp,
    type RLSStampScope,
    type RLSStampSQLParts,
} from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    ClassifyRowLevelSecurityFilterForPlatform,
    MostRestrictiveRLSLayer,
    RewriteFilterForNativeEnforcement,
    RLS_FILTER_CLASSIFIER_VERSION,
    type IRowLevelSecurityEnforcementAnalysis,
    type IRowLevelSecurityPlatformClassification,
    type RLSFilterCatalog,
    type RLSFilterEnforcementLayer,
    type RLSFilterEntitySchema,
    type RLSFilterParentTableSchema,
    type RLSFilterPlatform,
    type RLSFilterRequiredIndex,
} from '@memberjunction/sql-parser';

/**
 * Default database role name whose members bypass database-enforced RLS policies
 * (used by CodeGen, migrations, and MetadataSync).
 */
export const DEFAULT_RLS_BYPASS_ROLE = 'mj_rls_bypass';

/**
 * Canonical set of sensitive core MJ entities enabled when `RLSEnforcementRolloutConfig.Mode === 'sensitive'`
 * (Master Plan §5.2).
 */
export const SENSITIVE_RLS_ENTITY_NAMES: ReadonlySet<string> = new Set([
    'MJ: Conversations',
    'MJ: Conversation Details',
    'MJ: Conversation Detail Attachments',
    'MJ: Conversation Detail Artifacts',
    'MJ: Conversation Detail Ratings',
    'MJ: Conversation Artifacts',
    'MJ: Conversation Branches',
    'MJ: Comments',
    'MJ: Field Suggestions',
    'MJ: Agent Channels',
    'MJ: Agent Channel Participants',
    'MJ: AI Prompt Runs',
    'MJ: AI Agent Runs',
    'MJ: AI Agent Run Steps',
]);

/**
 * Checks a list of `BaseEngine` property configs and returns any entity names that belong to
 * `sensitiveEntities` (Master Plan §5.2). Process-global server `BaseEngine` caches MUST NOT
 * load user-scoped sensitive entities because one request's ambient RLS identity would poison
 * or expose rows across users.
 */
export function AuditBaseEngineConfigsForSensitiveEntities(
    configs: ReadonlyArray<{ readonly EntityName?: string | null }>,
    sensitiveEntities: ReadonlySet<string> = SENSITIVE_RLS_ENTITY_NAMES
): string[] {
    const violations: string[] = [];
    for (const cfg of configs) {
        const name = cfg.EntityName?.trim();
        if (name && sensitiveEntities.has(name) && !violations.includes(name)) {
            violations.push(name);
        }
    }
    return violations;
}

/**
 * CRUD operation targeted by an RLS enforcement rule.
 */
export type RLSOperationType = 'Read' | 'Create' | 'Update' | 'Delete';

/**
 * Platform-specific capability flags reported by an {@link IRowLevelSecurityEnforcementDriver}.
 */
export interface RLSEnforcementDriverCapabilities {
    readonly SupportsNativeBaseTableRLS: boolean;
    readonly SupportsSelfReferenceInNativePolicy: boolean;
    readonly SupportsSchemaBoundViews: boolean;
    readonly SupportsBypassRole: boolean;
    readonly SupportsSecurityInvokerViews: boolean;
}

/**
 * One role's filtered access clause for a single CRUD operation on an entity.
 */
export interface RLSRoleFilterClause {
    readonly RoleID: string;
    readonly RoleName: string;
    readonly FilterID: string;
    readonly FilterName: string;
    readonly RawFilterText: string;
    /** Filter SQL with eligible `vw*` references and `{{Token}}` placeholders rewritten for DB evaluation. */
    readonly RewrittenFilterSQL: string;
    /** Filter SQL preserving views (for `View` wrapper enforcement). */
    readonly ViewWrapperFilterSQL: string;
    readonly Classification: IRowLevelSecurityPlatformClassification;
}

/**
 * Compiled permission rules for one CRUD operation (`Read`, `Create`, `Update`, `Delete`) on an entity.
 */
export interface RLSOperationEnforcementRule {
    readonly Operation: RLSOperationType;
    /** Roles that grant this operation with NO RLS filter (exempt — see/write all rows). */
    readonly ExemptRoleIDs: readonly string[];
    /** Roles that grant this operation gated by an RLS filter (OR-composed across roles). */
    readonly FilteredRoles: readonly RLSRoleFilterClause[];
    /** True when at least one role grants this operation with an RLS filter. */
    readonly HasAnyFilter: boolean;
    /** True when at least one role grants this operation (exempt or filtered). */
    readonly HasAnyGrant: boolean;
    /** Effective layer for this operation (most restrictive across its filtered roles). */
    readonly EffectiveLayer: RLSFilterEnforcementLayer;
    readonly RequiresSelfReferenceHelper: boolean;
}

/**
 * Complete compiled RLS enforcement specification for one entity on one database platform.
 */
export interface RLSEntityEnforcementRules {
    readonly Platform: RLSFilterPlatform;
    readonly EntityName: string;
    readonly SchemaName: string;
    readonly BaseTable: string;
    readonly BaseView: string;
    readonly EntitySchema: RLSFilterEntitySchema;
    /** Full workspace entity catalog so platform drivers preserve cross-entity `vw*` -> `BaseTable` rewrites. */
    readonly Catalog: RLSFilterCatalog;
    readonly Operations: Readonly<Record<RLSOperationType, RLSOperationEnforcementRule>>;
    /** True when at least one operation has at least one RLS filter attached. */
    readonly HasAnyRLSFilter: boolean;
    /** Most restrictive layer across all filtered operations on this entity. */
    readonly EffectiveLayer: RLSFilterEnforcementLayer;
    /** Deduplicated base-table columns referenced across all operations (used by SQL Server TVF signatures). */
    readonly BaseTableColumnsUsed: readonly string[];
    /** Deduplicated `schema.table` parent tables needed for IS-A joins. */
    readonly RequiredParentJoins: readonly string[];
    /** Deduplicated index recommendations extracted from all operations' filters. */
    readonly RequiredIndexes: readonly RLSFilterRequiredIndex[];
    /** True when PostgreSQL needs a `SECURITY DEFINER` helper function for self-referencing subqueries. */
    readonly RequiresSelfReferenceHelper: boolean;
}

/**
 * Optional DDL generation settings passed to {@link IRowLevelSecurityEnforcementDriver}.
 */
export interface RLSEnforcementDDLOptions {
    /** Database role name granted RLS bypass (defaults to {@link DEFAULT_RLS_BYPASS_ROLE}). */
    readonly BypassRoleName?: string;
    /**
     * Optional unfiltered base-view SELECT body (without `CREATE VIEW ... AS`) used when generating
     * `vwX_Unfiltered` + filtered `vwX` wrapper DDL for `View`-layer entities.
     */
    readonly BaseViewSelectSQL?: string;
    /** Optional SQL type lookup by base-table column name (lowercased) for SQL Server TVF parameter types. */
    readonly ColumnSQLTypes?: Readonly<Record<string, string>>;
    /** Existing index column signatures (`schema.table:col1,col2` lowercased) to skip emitting duplicates. */
    readonly ExistingIndexSignatures?: ReadonlySet<string>;
}

/**
 * Database-platform driver contract for Row-Level Security enforcement (Master Plan §4.3).
 *
 * Strictly follows the generic/driver boundary:
 * - Generic orchestration (rollout switch, bootstrap-entity guard, multi-entity filter analysis,
 *   permission compilation, parity checks) lives in this module.
 * - Each database provider implements ONLY its platform-specific DDL emitters, capability flags,
 *   and session-identity SQL builder.
 */
export interface IRowLevelSecurityEnforcementDriver {
    readonly Platform: DatabasePlatform;
    readonly Capabilities: RLSEnforcementDriverCapabilities;

    /** Pure deterministic classification of one filter against an entity on this platform. */
    Classify(
        filter: RowLevelSecurityFilterInfo,
        entity: EntityInfo | null,
        catalog: RLSFilterCatalog
    ): IRowLevelSecurityPlatformClassification;

    /** Emits platform DDL for native base-table RLS enforcement (functions/policies + security_invoker views). */
    GenerateNativeEnforcement(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string;

    /** Emits platform DDL for filtered view wrapper enforcement (`vwX_Unfiltered` + filtered `vwX`). */
    GenerateViewWrapper(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string;

    /** Emits idempotent DDL creating missing indexes needed by the entity's RLS predicates. */
    GenerateRequiredIndexes(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        existingIndexSignatures?: ReadonlySet<string>
    ): string;

    /** Builds the dialect SQL payload that stamps `identity` on a database connection/transaction. */
    BuildIdentityStamp(identity: RLSSessionStamp, scope?: RLSStampScope): RLSStampSQLParts;
}

/**
 * Output of the generic {@link GenerateEntityRLSEnforcementPlan} orchestrator.
 */
export interface RLSEntityDDLPlan {
    readonly EntityName: string;
    readonly Platform: RLSFilterPlatform;
    readonly Enabled: boolean;
    readonly RolloutReason: string;
    readonly EffectiveLayer: RLSFilterEnforcementLayer;
    readonly EnforcementDDL: string;
    readonly IndexDDL: string;
    readonly Rules: RLSEntityEnforcementRules;
    readonly Warning?: string;
}

/**
 * Result of evaluating whether database-level RLS enforcement is enabled for an entity.
 */
export interface RLSEntityRolloutDecision {
    readonly Enabled: boolean;
    readonly Reason: string;
}

/**
 * Builds a pure {@link RLSFilterEntitySchema} from MJ's in-memory {@link EntityInfo} metadata,
 * including any IS-A parent chain when `entitiesById` is supplied.
 */
export function BuildRLSFilterEntitySchema(
    entity: EntityInfo,
    entitiesById?: ReadonlyMap<string, EntityInfo>
): RLSFilterEntitySchema {
    const baseCols: string[] = [];
    const viewOnlyCols: string[] = [];

    for (const field of entity.Fields ?? []) {
        if (field.IsVirtual) {
            viewOnlyCols.push(field.Name);
        } else {
            baseCols.push(field.Name);
        }
    }

    const parentChain: RLSFilterParentTableSchema[] = [];
    if (entitiesById && entity.ParentID) {
        const visited = new Set<string>([NormalizeUUID(entity.ID)]);
        let currentParentId: string | null | undefined = entity.ParentID;
        while (currentParentId) {
            const normId = NormalizeUUID(currentParentId);
            if (visited.has(normId)) {
                break;
            }
            visited.add(normId);
            const parent = entitiesById.get(normId);
            if (!parent) {
                break;
            }
            const pkCol = parent.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: IS-A parent-child hierarchy uses MJ single-column shared primary key
            parentChain.push({
                EntityName: parent.Name,
                SchemaName: parent.SchemaName,
                BaseTable: parent.BaseTable,
                JoinColumn: pkCol,
                BaseTableColumns: (parent.Fields ?? []).filter(f => !f.IsVirtual).map(f => f.Name),
            });
            currentParentId = parent.ParentID;
        }
    }

    return {
        EntityName: entity.Name,
        SchemaName: entity.SchemaName,
        BaseTable: entity.BaseTable,
        BaseView: entity.BaseView,
        BaseTableColumns: baseCols,
        ViewOnlyColumns: viewOnlyCols,
        ...(parentChain.length > 0 ? { ParentChain: parentChain } : {}),
    };
}

/**
 * Builds an {@link RLSFilterCatalog} from all entities in metadata for deterministic `vw*` base-view
 * resolution during RLS filter classification and rewriting.
 */
export function BuildRLSFilterCatalogFromMetadata(
    entities: readonly EntityInfo[],
    defaultSchema = '__mj'
): RLSFilterCatalog {
    const entitiesById = new Map<string, EntityInfo>();
    for (const e of entities) {
        if (e.ID) {
            entitiesById.set(NormalizeUUID(e.ID), e);
        }
    }
    return {
        DefaultSchema: defaultSchema,
        Entities: entities.map(e => BuildRLSFilterEntitySchema(e, entitiesById)),
    };
}

/**
 * Resolves the effective SQL text of a {@link RowLevelSecurityFilterInfo} for a specific platform,
 * honouring `PlatformVariants.FilterText[platform]` with fallback to base `FilterText`.
 */
export function GetEffectiveRLSFilterTextForPlatform(
    filter: Pick<RowLevelSecurityFilterInfo, 'FilterText' | 'PlatformVariants'>,
    platform: RLSFilterPlatform
): string {
    const variants = ParsePlatformVariants(filter.PlatformVariants);
    return ResolvePlatformVariant(variants, 'FilterText', platform) ?? filter.FilterText ?? '';
}

/**
 * Helper for database drivers to classify one filter against an optional entity using `@memberjunction/sql-parser`
 * without requiring each concrete provider package to depend on `@memberjunction/sql-parser` directly.
 */
export function ClassifyRLSFilterForDriver(
    filter: Pick<RowLevelSecurityFilterInfo, 'FilterText' | 'PlatformVariants'>,
    platform: RLSFilterPlatform,
    entity: EntityInfo | null,
    catalog: RLSFilterCatalog
): IRowLevelSecurityPlatformClassification {
    const rawSQL = GetEffectiveRLSFilterTextForPlatform(filter, platform);
    const entitySchema = entity
        ? catalog.Entities.find(ce => ce.EntityName.toLowerCase() === entity.Name.toLowerCase()) ??
          BuildRLSFilterEntitySchema(entity)
        : null;
    return ClassifyRowLevelSecurityFilterForPlatform(rawSQL, platform, entitySchema, catalog);
}

/**
 * Helper for database drivers (e.g. SQL Server inline TVF or PostgreSQL `SECURITY DEFINER` helper)
 * to rewrite a filter's outer base-table column references into function parameter names while
 * preserving all subquery/token/view rewrites from `@memberjunction/sql-parser`.
 */
export function RewriteRLSFilterWithOuterColumnMap(
    rawFilterText: string,
    platform: RLSFilterPlatform,
    entitySchema: RLSFilterEntitySchema,
    catalog: RLSFilterCatalog,
    outerColumnReplacements: Readonly<Record<string, string>>,
    preserveViews = false
): string {
    return RewriteFilterForNativeEnforcement(rawFilterText, platform, entitySchema, catalog, {
        PreserveViews: preserveViews,
        OuterColumnReplacements: outerColumnReplacements,
    }).SQL;
}

/**
 * Classifies one {@link RowLevelSecurityFilterInfo} record across BOTH SQL Server and PostgreSQL,
 * aggregating across all bound entities (taking the most restrictive layer `Application > View > Native`).
 *
 * Used by both CodeGenLib (on every run) and `MJRowLevelSecurityFilterEntityServer` (on save).
 */
export function ClassifyRLSFilterRecord(
    filter: Pick<RowLevelSecurityFilterInfo, 'FilterText' | 'PlatformVariants'>,
    boundEntities: readonly EntityInfo[],
    catalog: RLSFilterCatalog,
    analyzedAt?: string
): IRowLevelSecurityEnforcementAnalysis {
    const timestamp = analyzedAt ?? new Date().toISOString();
    const entitiesById = new Map<string, EntityInfo>();
    for (const e of boundEntities) {
        if (e.ID) {
            entitiesById.set(NormalizeUUID(e.ID), e);
        }
    }

    const targets: Array<RLSFilterEntitySchema | null> = boundEntities.length > 0
        ? boundEntities.map(e => {
            const fromCatalog = catalog.Entities.find(ce => ce.EntityName.toLowerCase() === e.Name.toLowerCase());
            return fromCatalog ?? BuildRLSFilterEntitySchema(e, entitiesById);
        })
        : [null];

    const classifyPlatform = (platform: RLSFilterPlatform): IRowLevelSecurityPlatformClassification => {
        const sqlText = GetEffectiveRLSFilterTextForPlatform(filter, platform);
        const perTarget = targets.map(schema =>
            ClassifyRowLevelSecurityFilterForPlatform(sqlText, platform, schema, catalog)
        );
        return mergePlatformClassifications(platform, perTarget);
    };

    return {
        ClassifierVersion: RLS_FILTER_CLASSIFIER_VERSION,
        AnalyzedAt: timestamp,
        Platforms: {
            sqlserver: classifyPlatform('sqlserver'),
            postgresql: classifyPlatform('postgresql'),
        },
        ...(boundEntities.length > 0 ? { BoundEntities: boundEntities.map(e => e.Name).sort((a, b) => a.localeCompare(b)) } : {}),
    };
}

/**
 * Generic rollout switch evaluator (`off` / `sensitive` / `all` + per-entity overrides)
 * enforcing the bootstrap-entity lockout guard (`MJ: Users`, `MJ: User Roles`).
 */
export function EvaluateRLSEntityRollout(
    entity: Pick<EntityInfo, 'Name'>,
    config: RLSEnforcementRolloutConfig,
    sensitiveEntities: ReadonlySet<string> = SENSITIVE_RLS_ENTITY_NAMES
): RLSEntityRolloutDecision {
    const override = config.EntityOverrides?.[entity.Name];
    let enabled = false;
    let reason = `Rollout mode is '${config.Mode}'.`;

    if (override === 'off') {
        enabled = false;
        reason = `Explicitly disabled via EntityOverrides['${entity.Name}'] = 'off'.`;
    } else if (override === 'on') {
        enabled = true;
        reason = `Explicitly enabled via EntityOverrides['${entity.Name}'] = 'on'.`;
    } else if (config.Mode === 'all') {
        enabled = true;
        reason = `Enabled by rollout mode 'all'.`;
    } else if (config.Mode === 'sensitive') {
        enabled = sensitiveEntities.has(entity.Name);
        reason = enabled
            ? `Enabled by rollout mode 'sensitive' (entity is in the sensitive entity set).`
            : `Not enabled: rollout mode is 'sensitive' and entity is outside the sensitive entity set.`;
    } else {
        enabled = false;
        reason = `Disabled: rollout mode is 'off'.`;
    }

    if (enabled) {
        // Carry-over Item 5: never enable database RLS on cold-boot bootstrap entities unless explicitly opted in.
        AssertEntityEligibleForRLSEnforcement(entity.Name, config);
    }

    return { Enabled: enabled, Reason: reason };
}

/**
 * Compiles all `EntityPermission` rows and attached `RowLevelSecurityFilter` definitions for an
 * entity into a normalized, platform-specific {@link RLSEntityEnforcementRules} bundle ready for
 * a database driver's DDL emitter.
 */
export function CompileRLSEntityEnforcementRules(
    entity: EntityInfo,
    permissions: readonly EntityPermissionInfo[],
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    catalog: RLSFilterCatalog,
    platform: RLSFilterPlatform
): RLSEntityEnforcementRules {
    const entitySchema =
        catalog.Entities.find(ce => ce.EntityName.toLowerCase() === entity.Name.toLowerCase()) ??
        BuildRLSFilterEntitySchema(entity);

    const entityPerms = permissions.filter(p => UUIDsEqual(p.EntityID, entity.ID));
    const operations: Record<RLSOperationType, RLSOperationEnforcementRule> = {
        Read: compileOperationRule('Read', entityPerms, filtersById, entitySchema, catalog, platform),
        Create: compileOperationRule('Create', entityPerms, filtersById, entitySchema, catalog, platform),
        Update: compileOperationRule('Update', entityPerms, filtersById, entitySchema, catalog, platform),
        Delete: compileOperationRule('Delete', entityPerms, filtersById, entitySchema, catalog, platform),
    };

    const opList = [operations.Read, operations.Create, operations.Update, operations.Delete];
    const hasAnyRLSFilter = opList.some(op => op.HasAnyFilter);
    let effectiveLayer: RLSFilterEnforcementLayer = 'Native';
    const baseColsUsed = new Set<string>();
    const parentJoins = new Set<string>();
    const indexMap = new Map<string, { SchemaName: string; TableName: string; Columns: Set<string>; Reason: string }>();
    let requiresSelfRefHelper = false;

    for (const op of opList) {
        if (op.HasAnyFilter) {
            effectiveLayer = MostRestrictiveRLSLayer(effectiveLayer, op.EffectiveLayer);
        }
        if (op.RequiresSelfReferenceHelper) {
            requiresSelfRefHelper = true;
        }
        for (const clause of op.FilteredRoles) {
            for (const c of clause.Classification.BaseTableColumnsUsed) {
                baseColsUsed.add(c);
            }
            for (const p of clause.Classification.RequiredParentJoins) {
                parentJoins.add(p);
            }
            for (const idx of clause.Classification.RequiredIndexes) {
                const key = `${idx.SchemaName.toLowerCase()}.${idx.TableName.toLowerCase()}`;
                let entry = indexMap.get(key);
                if (!entry) {
                    entry = {
                        SchemaName: idx.SchemaName,
                        TableName: idx.TableName,
                        Columns: new Set<string>(),
                        Reason: idx.Reason,
                    };
                    indexMap.set(key, entry);
                }
                for (const col of idx.Columns) {
                    entry.Columns.add(col);
                }
            }
        }
    }

    // Ensure primary key column is available when parent IS-A joins are required.
    if (parentJoins.size > 0) {
        const pk = entity.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: IS-A parent-child join uses MJ single-column shared primary key
        baseColsUsed.add(pk);
    }

    const requiredIndexes: RLSFilterRequiredIndex[] = [...indexMap.values()]
        .map(entry => ({
            SchemaName: entry.SchemaName,
            TableName: entry.TableName,
            Columns: [...entry.Columns].sort((a, b) => a.localeCompare(b)),
            Reason: entry.Reason,
        }))
        .sort((a, b) => `${a.SchemaName}.${a.TableName}`.localeCompare(`${b.SchemaName}.${b.TableName}`));

    return {
        Platform: platform,
        EntityName: entity.Name,
        SchemaName: entity.SchemaName,
        BaseTable: entity.BaseTable,
        BaseView: entity.BaseView,
        EntitySchema: entitySchema,
        Catalog: catalog,
        Operations: operations,
        HasAnyRLSFilter: hasAnyRLSFilter,
        EffectiveLayer: effectiveLayer,
        BaseTableColumnsUsed: [...baseColsUsed].sort((a, b) => a.localeCompare(b)),
        RequiredParentJoins: [...parentJoins].sort((a, b) => a.localeCompare(b)),
        RequiredIndexes: requiredIndexes,
        RequiresSelfReferenceHelper: requiresSelfRefHelper,
    };
}

/**
 * Generic end-to-end DDL generation orchestrator:
 * 1. Compiles the entity's RLS rules.
 * 2. Checks the rollout switch (`off` / `sensitive` / `all` + overrides + bootstrap guard).
 * 3. Delegates pure SQL emission to `driver.GenerateNativeEnforcement` or `driver.GenerateViewWrapper`
 *    plus `driver.GenerateRequiredIndexes`.
 */
export function GenerateEntityRLSEnforcementPlan(
    driver: IRowLevelSecurityEnforcementDriver,
    entity: EntityInfo,
    permissions: readonly EntityPermissionInfo[],
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    catalog: RLSFilterCatalog,
    rolloutConfig: RLSEnforcementRolloutConfig,
    options?: RLSEnforcementDDLOptions
): RLSEntityDDLPlan {
    const platform: RLSFilterPlatform = driver.Platform === 'postgresql' ? 'postgresql' : 'sqlserver';
    const rules = CompileRLSEntityEnforcementRules(entity, permissions, filtersById, catalog, platform);
    const rollout = EvaluateRLSEntityRollout(entity, rolloutConfig);

    if (!rollout.Enabled) {
        return {
            EntityName: entity.Name,
            Platform: platform,
            Enabled: false,
            RolloutReason: rollout.Reason,
            EffectiveLayer: rules.EffectiveLayer,
            EnforcementDDL: '',
            IndexDDL: '',
            Rules: rules,
        };
    }

    if (!rules.HasAnyRLSFilter) {
        return {
            EntityName: entity.Name,
            Platform: platform,
            Enabled: false,
            RolloutReason: `Entity '${entity.Name}' has no attached Row-Level Security filters; skipping DB RLS DDL.`,
            EffectiveLayer: 'Native',
            EnforcementDDL: '',
            IndexDDL: '',
            Rules: rules,
        };
    }

    if (rules.EffectiveLayer === 'Application') {
        return {
            EntityName: entity.Name,
            Platform: platform,
            Enabled: true,
            RolloutReason: rollout.Reason,
            EffectiveLayer: 'Application',
            EnforcementDDL: '',
            IndexDDL: '',
            Rules: rules,
            Warning:
                `Entity '${entity.Name}' is enabled for database RLS enforcement on ${platform}, ` +
                `but at least one filter classified as 'Application' and cannot be enforced by the database.`,
        };
    }

    const enforcementDDL = rules.EffectiveLayer === 'Native'
        ? driver.GenerateNativeEnforcement(entity, rules, options)
        : driver.GenerateViewWrapper(entity, rules, options);

    const indexDDL = driver.GenerateRequiredIndexes(entity, rules, options?.ExistingIndexSignatures);

    return {
        EntityName: entity.Name,
        Platform: platform,
        Enabled: true,
        RolloutReason: rollout.Reason,
        EffectiveLayer: rules.EffectiveLayer,
        EnforcementDDL: enforcementDDL,
        IndexDDL: indexDDL,
        Rules: rules,
    };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function compileOperationRule(
    operation: RLSOperationType,
    entityPerms: readonly EntityPermissionInfo[],
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    entitySchema: RLSFilterEntitySchema,
    catalog: RLSFilterCatalog,
    platform: RLSFilterPlatform
): RLSOperationEnforcementRule {
    const exemptRoleSet = new Set<string>();
    const filteredRoles: RLSRoleFilterClause[] = [];
    let effectiveLayer: RLSFilterEnforcementLayer = 'Native';
    let requiresSelfRefHelper = false;

    for (const perm of entityPerms) {
        const granted = isOperationGranted(perm, operation);
        if (!granted) {
            continue;
        }
        const roleId = NormalizeUUID(perm.RoleID);
        const filterId = getOperationFilterID(perm, operation);
        if (!filterId) {
            exemptRoleSet.add(roleId);
            continue;
        }

        const filter = findFilterById(filtersById, filterId);
        if (!filter) {
            // Fail closed: permission references a missing filter ID -> classify as Application so we never over-expose.
            effectiveLayer = 'Application';
            continue;
        }

        const rawSQL = GetEffectiveRLSFilterTextForPlatform(filter, platform);
        const classification = ClassifyRowLevelSecurityFilterForPlatform(rawSQL, platform, entitySchema, catalog);
        effectiveLayer = MostRestrictiveRLSLayer(effectiveLayer, classification.Layer);
        if (classification.RequiresSelfReferenceHelper) {
            requiresSelfRefHelper = true;
        }

        const nativeRewritten = RewriteFilterForNativeEnforcement(rawSQL, platform, entitySchema, catalog, {
            PreserveViews: false,
        });
        const viewRewritten = RewriteFilterForNativeEnforcement(rawSQL, platform, entitySchema, catalog, {
            PreserveViews: true,
        });

        filteredRoles.push({
            RoleID: roleId,
            RoleName: perm.Role ?? roleId,
            FilterID: NormalizeUUID(filter.ID),
            FilterName: filter.Name ?? filter.ID,
            RawFilterText: rawSQL,
            RewrittenFilterSQL: nativeRewritten.SQL,
            ViewWrapperFilterSQL: viewRewritten.SQL,
            Classification: classification,
        });
    }

    const exemptRoleIDs = [...exemptRoleSet].sort((a, b) => a.localeCompare(b));
    filteredRoles.sort((a, b) => a.RoleID.localeCompare(b.RoleID));

    return {
        Operation: operation,
        ExemptRoleIDs: exemptRoleIDs,
        FilteredRoles: filteredRoles,
        HasAnyFilter: filteredRoles.length > 0,
        HasAnyGrant: exemptRoleIDs.length > 0 || filteredRoles.length > 0,
        EffectiveLayer: effectiveLayer,
        RequiresSelfReferenceHelper: requiresSelfRefHelper,
    };
}

function isOperationGranted(perm: EntityPermissionInfo, op: RLSOperationType): boolean {
    switch (op) {
        case 'Read':
            return Boolean(perm.CanRead);
        case 'Create':
            return Boolean(perm.CanCreate);
        case 'Update':
            return Boolean(perm.CanUpdate);
        case 'Delete':
            return Boolean(perm.CanDelete);
    }
}

function getOperationFilterID(perm: EntityPermissionInfo, op: RLSOperationType): string | null {
    switch (op) {
        case 'Read':
            return perm.ReadRLSFilterID || null;
        case 'Create':
            return perm.CreateRLSFilterID || null;
        case 'Update':
            return perm.UpdateRLSFilterID || null;
        case 'Delete':
            return perm.DeleteRLSFilterID || null;
    }
}

function findFilterById(
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    filterId: string
): RowLevelSecurityFilterInfo | undefined {
    const normalized = NormalizeUUID(filterId);
    const direct = filtersById.get(normalized) ?? filtersById.get(filterId);
    if (direct) {
        return direct;
    }
    for (const f of filtersById.values()) {
        if (UUIDsEqual(f.ID, filterId)) {
            return f;
        }
    }
    return undefined;
}

function mergePlatformClassifications(
    platform: RLSFilterPlatform,
    results: readonly IRowLevelSecurityPlatformClassification[]
): IRowLevelSecurityPlatformClassification {
    if (results.length === 1) {
        return results[0];
    }

    let layer: RLSFilterEnforcementLayer = 'Native';
    const reasons: string[] = [];
    const tokens = new Set<string>();
    const baseCols = new Set<string>();
    const parentJoins = new Set<string>();
    const objectMap = new Map<string, IRowLevelSecurityPlatformClassification['ReferencedObjects'][number]>();
    const colMap = new Map<string, IRowLevelSecurityPlatformClassification['ReferencedColumns'][number]>();
    const rewriteMap = new Map<string, IRowLevelSecurityPlatformClassification['RewritableViews'][number]>();
    const indexMap = new Map<string, { SchemaName: string; TableName: string; Columns: Set<string>; Reason: string }>();
    let requiresSelfRefHelper = false;

    for (const r of results) {
        layer = MostRestrictiveRLSLayer(layer, r.Layer);
        if (r.RequiresSelfReferenceHelper) {
            requiresSelfRefHelper = true;
        }
        for (const reason of r.Reasons) {
            if (!reasons.includes(reason)) {
                reasons.push(reason);
            }
        }
        for (const t of r.Tokens) tokens.add(t);
        for (const c of r.BaseTableColumnsUsed) baseCols.add(c);
        for (const p of r.RequiredParentJoins) parentJoins.add(p);
        for (const o of r.ReferencedObjects) {
            objectMap.set(`${o.Kind}:${(o.Schema ?? '').toLowerCase()}.${o.Name.toLowerCase()}`, o);
        }
        for (const col of r.ReferencedColumns) {
            colMap.set(`${col.TargetScope}:${(col.TableOrAlias ?? '').toLowerCase()}.${col.Column.toLowerCase()}`, col);
        }
        for (const rw of r.RewritableViews) {
            rewriteMap.set(`${(rw.FromSchema ?? '').toLowerCase()}.${rw.FromName.toLowerCase()}`, rw);
        }
        for (const idx of r.RequiredIndexes) {
            const key = `${idx.SchemaName.toLowerCase()}.${idx.TableName.toLowerCase()}`;
            let entry = indexMap.get(key);
            if (!entry) {
                entry = { SchemaName: idx.SchemaName, TableName: idx.TableName, Columns: new Set<string>(), Reason: idx.Reason };
                indexMap.set(key, entry);
            }
            for (const c of idx.Columns) entry.Columns.add(c);
        }
    }

    return {
        Platform: platform,
        Layer: layer,
        Reasons: reasons,
        ReferencedObjects: [...objectMap.values()],
        ReferencedColumns: [...colMap.values()],
        Tokens: [...tokens],
        BaseTableColumnsUsed: [...baseCols].sort((a, b) => a.localeCompare(b)),
        RequiredParentJoins: [...parentJoins].sort((a, b) => a.localeCompare(b)),
        RewritableViews: [...rewriteMap.values()],
        RequiredIndexes: [...indexMap.values()]
            .map(e => ({
                SchemaName: e.SchemaName,
                TableName: e.TableName,
                Columns: [...e.Columns].sort((a, b) => a.localeCompare(b)),
                Reason: e.Reason,
            }))
            .sort((a, b) => `${a.SchemaName}.${a.TableName}`.localeCompare(`${b.SchemaName}.${b.TableName}`)),
        RequiresSelfReferenceHelper: requiresSelfRefHelper,
    };
}
