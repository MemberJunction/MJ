import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { FindForbiddenFunctionCalls } from './callerSqlFunctions.js';
import { SqlDocument } from './sql/sqlDocument.js';
import type { ColumnReference, TableReference } from './sql/analyses/analysisTypes.js';

/**
 * Current deterministic RLS filter classifier version recorded in
 * `MJ: Row Level Security Filters.EnforcementAnalysis`.
 */
export const RLS_FILTER_CLASSIFIER_VERSION = '1.0.0';

/**
 * Supported target database platforms for deterministic RLS filter classification.
 */
export type RLSFilterPlatform = 'sqlserver' | 'postgresql';

/**
 * Enforcement layer produced by the deterministic SQL parser for a filter on a database platform:
 * - `'Native'`: enforceable directly on the base table via database-native RLS policy.
 * - `'View'`: enforceable via a CodeGen-generated filtered view wrapper (`vwX_Unfiltered` + filtered `vwX`).
 * - `'Application'`: cannot be enforced in SQL on this platform; remains server-enforced only (surfaced as a warning in UI).
 */
export type RLSFilterEnforcementLayer = 'Native' | 'View' | 'Application';

/**
 * Mapping from canonical row-filter `{{Token}}` names to their stamped database session key
 * (`mj.*`) and value kind. Only tokens present in this map can be evaluated natively by the DB.
 */
export const RLS_STAMPED_TOKEN_MAP: Readonly<
    Record<string, { readonly SessionKey: string; readonly ValueKind: 'uuid' | 'text' | 'csv' }>
> = Object.freeze({
    UserID: { SessionKey: 'mj.user_id', ValueKind: 'uuid' },
    UserEmail: { SessionKey: 'mj.user_email', ValueKind: 'text' },
    RoleIDs: { SessionKey: 'mj.role_ids', ValueKind: 'csv' },
    ScopeResourceID: { SessionKey: 'mj.scope_resource_id', ValueKind: 'text' },
    ScopeResourceType: { SessionKey: 'mj.scope_resource_type', ValueKind: 'text' },
    ActingOrganizationID: { SessionKey: 'mj.acting_organization_id', ValueKind: 'uuid' },
    ActingPersonID: { SessionKey: 'mj.acting_person_id', ValueKind: 'uuid' },
    ActingScopeID: { SessionKey: 'mj.acting_scope_id', ValueKind: 'text' },
});

/** Built-in table-valued functions that are schema-bindable / safe inside native RLS predicates. */
const SAFE_BUILTIN_TVFS: Readonly<Record<RLSFilterPlatform, ReadonlySet<string>>> = Object.freeze({
    sqlserver: new Set(['string_split', 'openjson']),
    postgresql: new Set(['unnest', 'jsonb_array_elements', 'jsonb_array_elements_text', 'json_array_elements', 'json_array_elements_text', 'regexp_split_to_table']),
});

/**
 * Parent table link in an IS-A inheritance chain for a target entity.
 */
export interface RLSFilterParentTableSchema {
    readonly EntityName: string;
    readonly SchemaName: string;
    readonly BaseTable: string;
    readonly JoinColumn: string;
    readonly BaseTableColumns: readonly string[];
}

/**
 * Entity table/view metadata consumed by the pure SQL-parser classifier (no DB access).
 */
export interface RLSFilterEntitySchema {
    readonly EntityName: string;
    readonly SchemaName: string;
    readonly BaseTable: string;
    readonly BaseView: string;
    /** Physical non-virtual columns on `BaseTable`. */
    readonly BaseTableColumns: readonly string[];
    /** Virtual / denormalized / related-entity columns present on `BaseView` but NOT on `BaseTable`. */
    readonly ViewOnlyColumns: readonly string[];
    /** Optional IS-A parent chain (nearest parent first). */
    readonly ParentChain?: readonly RLSFilterParentTableSchema[];
}

/**
 * Catalog of known entities used to resolve `vw*` base-view references inside subqueries
 * so eligible view reads can be deterministically rewritten to base tables.
 */
export interface RLSFilterCatalog {
    readonly DefaultSchema?: string;
    readonly Entities: readonly RLSFilterEntitySchema[];
}

/**
 * One object (table, view, function, CTE) referenced inside an RLS filter.
 */
export interface RLSFilterReferencedObject {
    readonly Schema: string | null;
    readonly Name: string;
    readonly Kind: 'Table' | 'View' | 'Function' | 'CTE';
    readonly IsSelfReference: boolean;
    /** When a base view can be deterministically rewritten to its base table, names the target `schema.table`. */
    readonly RewrittenBaseTable?: string;
}

/**
 * One column reference extracted from an RLS filter.
 */
export interface RLSFilterReferencedColumn {
    readonly TableOrAlias: string | null;
    readonly Column: string;
    readonly TargetScope: 'EntityBaseTable' | 'EntityParentTable' | 'EntityViewOnly' | 'SubqueryObject' | 'Unknown';
}

/**
 * A view reference inside a filter that can be deterministically rewritten to a base table
 * for native enforcement (avoiding view-to-view cascading and SQL Server schema-binding rejections).
 */
export interface RLSFilterViewRewrite {
    readonly FromSchema: string | null;
    readonly FromName: string;
    readonly ToSchema: string;
    readonly ToTable: string;
    readonly EntityName: string;
}

/**
 * Recommended index extracted from columns filtered or joined by an RLS predicate.
 */
export interface RLSFilterRequiredIndex {
    readonly SchemaName: string;
    readonly TableName: string;
    readonly Columns: readonly string[];
    readonly Reason: string;
}

/**
 * Classification result for a single database platform.
 */
export interface IRowLevelSecurityPlatformClassification {
    readonly Platform: RLSFilterPlatform;
    readonly Layer: RLSFilterEnforcementLayer;
    readonly Reasons: readonly string[];
    readonly ReferencedObjects: readonly RLSFilterReferencedObject[];
    readonly ReferencedColumns: readonly RLSFilterReferencedColumn[];
    readonly Tokens: readonly string[];
    readonly BaseTableColumnsUsed: readonly string[];
    readonly RequiredParentJoins: readonly string[];
    readonly RewritableViews: readonly RLSFilterViewRewrite[];
    readonly RequiredIndexes: readonly RLSFilterRequiredIndex[];
    readonly RequiresSelfReferenceHelper: boolean;
}

/**
 * Full cross-platform enforcement analysis stored as JSON in
 * `MJ: Row Level Security Filters.EnforcementAnalysis`.
 */
export interface IRowLevelSecurityEnforcementAnalysis {
    readonly ClassifierVersion: string;
    readonly AnalyzedAt: string;
    readonly Platforms: Readonly<Record<RLSFilterPlatform, IRowLevelSecurityPlatformClassification>>;
    /** Optional per-entity breakdown when a single filter is bound to multiple entities. */
    readonly BoundEntities?: readonly string[];
}

/**
 * Input for {@link ClassifyRowLevelSecurityFilter}.
 */
export interface RLSFilterClassificationInput {
    /** Default SQL Server / base filter text (`FilterText`). */
    readonly FilterText: string;
    /** Optional platform-specific override texts (e.g. `PlatformVariants.FilterText`). */
    readonly PlatformFilterText?: Readonly<Partial<Record<RLSFilterPlatform, string | null | undefined>>>;
    /** Target entity metadata when classifying against a specific entity; omit for unbound filters. */
    readonly Entity?: RLSFilterEntitySchema | null;
    /** Catalog of all entities in the workspace/metadata for `vw*` base-view resolution. */
    readonly Catalog?: RLSFilterCatalog | null;
    /** Optional timestamp override for deterministic tests. */
    readonly AnalyzedAt?: string;
}

/**
 * Result of {@link RewriteFilterForNativeEnforcement}.
 */
export interface RLSFilterNativeRewriteResult {
    readonly SQL: string;
    readonly RewrittenViews: readonly RLSFilterViewRewrite[];
    readonly ReplacedTokens: readonly string[];
    readonly UnmappedTokens: readonly string[];
}

/** Layer severity order: Application (most restrictive) > View > Native. */
const LAYER_RANK: Readonly<Record<RLSFilterEnforcementLayer, number>> = Object.freeze({
    Native: 0,
    View: 1,
    Application: 2,
});

const SYNTHETIC_TARGET_ALIAS = '__mj_rls_target__';
const PLACEHOLDER_UUID = '00000000-0000-0000-0000-000000000000';
const SQL_SERVER_DIALECT = new SQLServerDialect();
const POSTGRESQL_DIALECT = new PostgreSQLDialect();

interface RLSPlatformProfile {
    readonly Dialect: SQLServerDialect | PostgreSQLDialect;
    readonly CrossDatabaseLayer: RLSFilterEnforcementLayer;
    readonly SupportsSelfReferenceHelper: boolean;
    readonly SelfReferenceReason: (schema: string, objectName: string) => string;
    readonly FormatSessionExpr: (sessionKey: string, valueKind: 'uuid' | 'text' | 'csv') => string;
    readonly QuoteIdent: (name: string) => string;
}

const PG_UUID_REGEX = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

const RLS_PLATFORM_PROFILES: Readonly<Record<RLSFilterPlatform, RLSPlatformProfile>> = Object.freeze({
    sqlserver: {
        Dialect: SQL_SERVER_DIALECT,
        CrossDatabaseLayer: 'View',
        SupportsSelfReferenceHelper: false,
        SelfReferenceReason: (schema, objectName) =>
            `SQL Server security policy predicates cannot self-reference protected table '${schema}.${objectName}' (error 33503); enforced via filtered view wrapper.`,
        FormatSessionExpr: (sessionKey, valueKind) =>
            valueKind === 'uuid'
                ? `TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'${sessionKey}'))`
                : `NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'${sessionKey}')), N'')`,
        QuoteIdent: (name) => `[${name.replace(/\]/g, ']]')}]`,
    },
    postgresql: {
        Dialect: POSTGRESQL_DIALECT,
        CrossDatabaseLayer: 'Application',
        SupportsSelfReferenceHelper: true,
        SelfReferenceReason: (schema, objectName) =>
            `Self-reference to '${formatObjName(schema, objectName)}' requires a generated SECURITY DEFINER helper function on PostgreSQL.`,
        FormatSessionExpr: (sessionKey, valueKind) => {
            const base = `NULLIF(current_setting('${sessionKey}', true), '')`;
            if (valueKind === 'uuid') {
                return `(CASE WHEN ${base} ~* '${PG_UUID_REGEX}' THEN (${base})::uuid ELSE NULL END)`;
            }
            return base;
        },
        QuoteIdent: (name) => `"${name.replace(/"/g, '""')}"`,
    },
});

/**
 * Returns the more restrictive of two enforcement layers (`Application` > `View` > `Native`).
 */
export function MostRestrictiveRLSLayer(
    a: RLSFilterEnforcementLayer,
    b: RLSFilterEnforcementLayer
): RLSFilterEnforcementLayer {
    return LAYER_RANK[a] >= LAYER_RANK[b] ? a : b;
}

/**
 * Classifies an RLS filter deterministically across BOTH SQL Server and PostgreSQL using
 * MJ's lossless SQL parser (`SqlDocument`). Pure function — no LLM, no database I/O.
 */
export function ClassifyRowLevelSecurityFilter(
    input: RLSFilterClassificationInput
): IRowLevelSecurityEnforcementAnalysis {
    const analyzedAt = input.AnalyzedAt ?? new Date().toISOString();
    const sqlServerText = resolvePlatformText(input.FilterText, input.PlatformFilterText?.sqlserver);
    const postgresText = resolvePlatformText(input.FilterText, input.PlatformFilterText?.postgresql);

    const sqlserver = ClassifyRowLevelSecurityFilterForPlatform(
        sqlServerText,
        'sqlserver',
        input.Entity ?? null,
        input.Catalog ?? null
    );
    const postgresql = ClassifyRowLevelSecurityFilterForPlatform(
        postgresText,
        'postgresql',
        input.Entity ?? null,
        input.Catalog ?? null
    );

    return {
        ClassifierVersion: RLS_FILTER_CLASSIFIER_VERSION,
        AnalyzedAt: analyzedAt,
        Platforms: {
            sqlserver,
            postgresql,
        },
        ...(input.Entity ? { BoundEntities: [input.Entity.EntityName] } : {}),
    };
}

/**
 * Classifies a single filter SQL fragment for one database platform (`'sqlserver'` or `'postgresql'`).
 */
export function ClassifyRowLevelSecurityFilterForPlatform(
    filterText: string,
    platform: RLSFilterPlatform,
    entity: RLSFilterEntitySchema | null = null,
    catalog: RLSFilterCatalog | null = null
): IRowLevelSecurityPlatformClassification {
    const trimmed = typeof filterText === 'string' ? filterText.trim() : '';
    if (trimmed.length === 0) {
        return {
            Platform: platform,
            Layer: 'Application',
            Reasons: ['FilterText is empty.'],
            ReferencedObjects: [],
            ReferencedColumns: [],
            Tokens: [],
            BaseTableColumnsUsed: [],
            RequiredParentJoins: [],
            RewritableViews: [],
            RequiredIndexes: [],
            RequiresSelfReferenceHelper: false,
        };
    }

    const profile = RLS_PLATFORM_PROFILES[platform];
    const dialect = profile.Dialect;
    const reasons: string[] = [];
    let layer: RLSFilterEnforcementLayer = 'Native';
    const elevate = (next: RLSFilterEnforcementLayer, reason: string): void => {
        layer = MostRestrictiveRLSLayer(layer, next);
        if (!reasons.includes(reason)) {
            reasons.push(reason);
        }
    };

    // 1. Scan {{Token}} occurrences (outside SQL comments) and verify against stamped session keys.
    const placeholderScan = buildSpanTrackedPlaceholderSQL(trimmed);
    const tokens: string[] = [];
    const seenTokens = new Set<string>();
    for (const span of placeholderScan.TokenSpans) {
        if (!seenTokens.has(span.Token)) {
            seenTokens.add(span.Token);
            tokens.push(span.Token);
        }
        if (!(span.Token in RLS_STAMPED_TOKEN_MAP)) {
            elevate(
                'Application',
                `Token '{{${span.Token}}}' does not map to a stamped database session key (${Object.keys(RLS_STAMPED_TOKEN_MAP).map(k => `{{${k}}}`).join(', ')}).`
            );
        }
        if (span.EmbeddedInLiteral) {
            elevate(
                'Application',
                `Token '{{${span.Token}}}' is embedded inside a larger string literal and cannot be rewritten safely into a database session expression.`
            );
        }
    }

    // 2. Substitute tokens with valid SQL literals so SqlDocument can parse cleanly without template errors.
    const substituted = placeholderScan.Substituted;

    // 3. Screen for forbidden session-tampering functions.
    const forbidden = FindForbiddenFunctionCalls(substituted, dialect);
    if (forbidden.length > 0) {
        elevate(
            'Application',
            `Filter invokes forbidden session/identity function(s): ${forbidden.join(', ')}.`
        );
    }

    // 4. Parse as a synthetic SELECT over the target entity's view/table.
    const defaultSchema = entity?.SchemaName ?? catalog?.DefaultSchema ?? '__mj';
    const targetTableName = entity?.BaseTable ?? '__mj_rls_synthetic_entity__';
    const quotedTarget = quoteQualified(defaultSchema, targetTableName, platform);
    const prefix = `SELECT 1 FROM ${quotedTarget} AS ${quoteIdent(SYNTHETIC_TARGET_ALIAS, platform)} WHERE (`;
    const syntheticSQL = `${prefix}${substituted})`;
    const filterStartOffset = prefix.length;
    const filterEndOffset = prefix.length + substituted.length;

    const doc = SqlDocument.Parse(syntheticSQL, dialect);
    if (!doc.IsComplete) {
        const diagSummary = doc.Diagnostics
            .filter(d => d.Severity !== 'Info')
            .slice(0, 3)
            .map(d => d.Message)
            .join('; ');
        elevate(
            'Application',
            `Filter SQL could not be parsed cleanly for ${platform}: ${diagSummary || 'incomplete syntax tree'}.`
        );
        return {
            Platform: platform,
            Layer: layer,
            Reasons: reasons,
            ReferencedObjects: [],
            ReferencedColumns: [],
            Tokens: tokens,
            BaseTableColumnsUsed: [],
            RequiredParentJoins: [],
            RewritableViews: [],
            RequiredIndexes: [],
            RequiresSelfReferenceHelper: false,
        };
    }

    if (doc.HasStackedStatements().Value) {
        elevate('Application', 'Filter contains stacked SQL statements.');
    }
    const readOnly = doc.IsReadOnly().Value;
    if (!readOnly.IsReadOnly) {
        elevate('Application', `Filter is not read-only: ${readOnly.Reason ?? 'write construct detected'}.`);
    }

    // Build fast catalog lookup maps.
    const catalogIndex = buildCatalogIndex(catalog, entity);

    // 5. Analyze table, view, and function references inside the filter span.
    const allTableRefs = doc.TableReferences().Value.filter(
        ref => ref.Span.Start >= filterStartOffset && ref.Span.End <= filterEndOffset
    );
    const allColumnRefs = doc.ColumnReferences().Value.filter(
        ref => ref.Span.Start >= filterStartOffset && ref.Span.End <= filterEndOffset
    );

    const referencedObjects: RLSFilterReferencedObject[] = [];
    const seenObjectKeys = new Set<string>();
    const rewritableViews: RLSFilterViewRewrite[] = [];
    const seenRewrites = new Set<string>();
    let requiresSelfRefHelper = false;

    // Map each subquery ScopeSource (alias or table name in a subquery) to its resolved catalog entity if any.
    const aliasToViewEntity = new Map<string, { Entity: RLSFilterEntitySchema; Ref: TableReference }>();

    for (const ref of allTableRefs) {
        const parts = ref.Name.Parts.map(p => p.Value);
        const objectName = parts[parts.length - 1] ?? '';
        const schemaName = ref.Schema ?? (parts.length >= 2 ? parts[parts.length - 2] : null);
        const hasDatabasePart = parts.length >= 3;
        const effectiveSchema = schemaName ?? defaultSchema;

        if (ref.Kind === 'CTE') {
            recordUniqueObject(referencedObjects, seenObjectKeys, {
                Schema: null,
                Name: objectName,
                Kind: 'CTE',
                IsSelfReference: false,
            });
            continue;
        }

        if (ref.Kind === 'Function') {
            recordUniqueObject(referencedObjects, seenObjectKeys, {
                Schema: schemaName,
                Name: objectName,
                Kind: 'Function',
                IsSelfReference: false,
            });
            if (!SAFE_BUILTIN_TVFS[platform].has(objectName.toLowerCase())) {
                elevate(
                    'View',
                    `Table-valued function '${formatObjName(schemaName, objectName)}' cannot be verified as schema-bindable for native ${platform} RLS.`
                );
            }
            continue;
        }

        if (hasDatabasePart) {
            recordUniqueObject(referencedObjects, seenObjectKeys, {
                Schema: schemaName,
                Name: objectName,
                Kind: 'Table',
                IsSelfReference: false,
            });
            elevate(
                profile.CrossDatabaseLayer,
                `Cross-database object reference '${parts.join('.')}' is not permitted in native ${platform} RLS.`
            );
            continue;
        }

        const isSelfRef = entity !== null && isReferenceToEntity(effectiveSchema, objectName, entity);
        const viewEntity = lookupEntityByView(catalogIndex, effectiveSchema, objectName);
        const tableEntity = lookupEntityByTable(catalogIndex, effectiveSchema, objectName);
        const looksLikeView = viewEntity !== null || /^vw[A-Z_]/i.test(objectName);

        if (isSelfRef && entity) {
            if (profile.SupportsSelfReferenceHelper) {
                requiresSelfRefHelper = true;
                reasons.push(profile.SelfReferenceReason(effectiveSchema, objectName));
            } else {
                elevate('View', profile.SelfReferenceReason(entity.SchemaName, entity.BaseTable));
            }
        }

        if (looksLikeView) {
            if (viewEntity) {
                const sourceAlias = ref.Source.Kind === 'Table' && ref.Source.Alias
                    ? ref.Source.Alias.Value
                    : objectName;
                aliasToViewEntity.set(sourceAlias.toLowerCase(), { Entity: viewEntity, Ref: ref });
                aliasToViewEntity.set(objectName.toLowerCase(), { Entity: viewEntity, Ref: ref });

                // Verify every column read from this view exists on its BaseTable (not ViewOnlyColumns).
                const viewOnlyColsRead = findViewOnlyColumnsForSource(allColumnRefs, ref, viewEntity);
                if (viewOnlyColsRead.length > 0) {
                    recordUniqueObject(referencedObjects, seenObjectKeys, {
                        Schema: schemaName,
                        Name: objectName,
                        Kind: 'View',
                        IsSelfReference: isSelfRef,
                    });
                    elevate(
                        'View',
                        `Subquery reads view-only column(s) [${viewOnlyColsRead.join(', ')}] from '${formatObjName(schemaName, objectName)}' which do not exist on base table '${viewEntity.SchemaName}.${viewEntity.BaseTable}'.`
                    );
                } else {
                    const rewrittenTarget = `${viewEntity.SchemaName}.${viewEntity.BaseTable}`;
                    recordUniqueObject(referencedObjects, seenObjectKeys, {
                        Schema: schemaName,
                        Name: objectName,
                        Kind: 'View',
                        IsSelfReference: isSelfRef,
                        RewrittenBaseTable: rewrittenTarget,
                    });
                    const rewriteKey = `${(schemaName ?? '').toLowerCase()}.${objectName.toLowerCase()}->${rewrittenTarget.toLowerCase()}`;
                    if (!seenRewrites.has(rewriteKey)) {
                        seenRewrites.add(rewriteKey);
                        rewritableViews.push({
                            FromSchema: schemaName,
                            FromName: objectName,
                            ToSchema: viewEntity.SchemaName,
                            ToTable: viewEntity.BaseTable,
                            EntityName: viewEntity.EntityName,
                        });
                    }
                }
            } else {
                recordUniqueObject(referencedObjects, seenObjectKeys, {
                    Schema: schemaName,
                    Name: objectName,
                    Kind: 'View',
                    IsSelfReference: isSelfRef,
                });
                elevate(
                    'View',
                    `Referenced view '${formatObjName(schemaName, objectName)}' does not map to a known entity base table and cannot be schema-bound for native ${platform} RLS.`
                );
            }
        } else {
            recordUniqueObject(referencedObjects, seenObjectKeys, {
                Schema: schemaName ?? tableEntity?.SchemaName ?? null,
                Name: objectName,
                Kind: 'Table',
                IsSelfReference: isSelfRef,
            });
        }
    }

    // 6. Analyze column references against entity BaseTable / ParentChain / ViewOnlyColumns.
    const referencedColumns: RLSFilterReferencedColumn[] = [];
    const baseTableColsUsedSet = new Set<string>();
    const requiredParentJoinsSet = new Set<string>();
    const indexCandidates = new Map<string, { SchemaName: string; TableName: string; Columns: Set<string>; Reasons: Set<string> }>();

    const baseColMap = new Map<string, string>();
    const viewOnlyColMap = new Map<string, string>();
    const parentColMap = new Map<string, { Parent: RLSFilterParentTableSchema; ColumnName: string }>();

    if (entity) {
        for (const col of entity.BaseTableColumns) {
            baseColMap.set(col.toLowerCase(), col);
        }
        for (const col of entity.ViewOnlyColumns) {
            if (!baseColMap.has(col.toLowerCase())) {
                viewOnlyColMap.set(col.toLowerCase(), col);
            }
        }
        for (const parent of entity.ParentChain ?? []) {
            for (const col of parent.BaseTableColumns) {
                const lower = col.toLowerCase();
                if (!baseColMap.has(lower) && !parentColMap.has(lower)) {
                    parentColMap.set(lower, { Parent: parent, ColumnName: col });
                }
            }
        }
    }

    for (const colRef of allColumnRefs) {
        const colName = colRef.Column.Value;
        const colLower = colName.toLowerCase();
        const qualifierText = colRef.Qualifier.length > 0
            ? colRef.Qualifier.map(q => q.Value).join('.')
            : null;

        const boundToOuterTarget = isColumnBoundToOuterTarget(colRef, entity, catalogIndex, defaultSchema);

        if (boundToOuterTarget) {
            if (!entity) {
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: colName,
                    TargetScope: 'EntityBaseTable',
                });
                baseTableColsUsedSet.add(colName);
                continue;
            }

            const baseCol = baseColMap.get(colLower);
            if (baseCol) {
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: baseCol,
                    TargetScope: 'EntityBaseTable',
                });
                baseTableColsUsedSet.add(baseCol);
                addIndexCandidate(indexCandidates, entity.SchemaName, entity.BaseTable, baseCol, `Filtered by RLS predicate on '${entity.EntityName}'`);
                continue;
            }

            const parentHit = parentColMap.get(colLower);
            if (parentHit) {
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: parentHit.ColumnName,
                    TargetScope: 'EntityParentTable',
                });
                requiredParentJoinsSet.add(`${parentHit.Parent.SchemaName}.${parentHit.Parent.BaseTable}`);
                addIndexCandidate(
                    indexCandidates,
                    parentHit.Parent.SchemaName,
                    parentHit.Parent.BaseTable,
                    parentHit.ColumnName,
                    `IS-A parent column filtered by RLS predicate on '${entity.EntityName}'`
                );
                continue;
            }

            const viewCol = viewOnlyColMap.get(colLower);
            if (viewCol) {
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: viewCol,
                    TargetScope: 'EntityViewOnly',
                });
                elevate(
                    'View',
                    `Column '${viewCol}' is a view-only/virtual field on '${entity.BaseView}' and does not exist on base table '${entity.SchemaName}.${entity.BaseTable}'.`
                );
                continue;
            }

            // Column not bound to a known field on target entity — could be an unqualified column
            // in a multi-table subquery (where Binding is null) vs genuinely missing on entity.
            if (colRef.Binding === null && colRef.Scope !== null && colRef.Scope.Sources.length > 1) {
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: colName,
                    TargetScope: 'SubqueryObject',
                });
                continue;
            }

            referencedColumns.push({
                TableOrAlias: qualifierText,
                Column: colName,
                TargetScope: 'Unknown',
            });
            elevate(
                'Application',
                `Column '${colName}' was not found on entity '${entity.EntityName}' (${entity.BaseTable} / ${entity.BaseView}).`
            );
        } else {
            // Column belongs to a subquery table/view source.
            referencedColumns.push({
                TableOrAlias: qualifierText,
                Column: colName,
                TargetScope: 'SubqueryObject',
            });

            // Collect index candidate on the subquery table when column is used in WHERE / JOIN.
            if (colRef.Clause === 'Where' || colRef.Clause === 'Join') {
                const targetTable = resolveSubqueryTableForColumn(colRef, catalogIndex, defaultSchema);
                if (targetTable) {
                    addIndexCandidate(
                        indexCandidates,
                        targetTable.SchemaName,
                        targetTable.TableName,
                        colName,
                        `Subquery filter/join column in RLS predicate`
                    );
                }
            }
        }
    }

    // 7. Build deterministic RequiredIndexes list (exclude trivial standalone PK 'ID' columns).
    const requiredIndexes: RLSFilterRequiredIndex[] = [];
    for (const entry of indexCandidates.values()) {
        const nonPkCols = [...entry.Columns].filter(c => c.toLowerCase() !== 'id').sort((a, b) => a.localeCompare(b));
        if (nonPkCols.length > 0) {
            requiredIndexes.push({
                SchemaName: entry.SchemaName,
                TableName: entry.TableName,
                Columns: nonPkCols,
                Reason: [...entry.Reasons][0] ?? 'RLS predicate filter/join column',
            });
        }
    }
    requiredIndexes.sort((a, b) =>
        `${a.SchemaName}.${a.TableName}`.localeCompare(`${b.SchemaName}.${b.TableName}`)
    );

    if (entity === null && layer === 'Native') {
        reasons.push('Classified without target entity bindings; base-table column resolution is deferred until bound to an entity.');
    }

    return {
        Platform: platform,
        Layer: layer,
        Reasons: reasons,
        ReferencedObjects: referencedObjects,
        ReferencedColumns: referencedColumns,
        Tokens: tokens,
        BaseTableColumnsUsed: [...baseTableColsUsedSet].sort((a, b) => a.localeCompare(b)),
        RequiredParentJoins: [...requiredParentJoinsSet].sort((a, b) => a.localeCompare(b)),
        RewritableViews: rewritableViews,
        RequiredIndexes: requiredIndexes,
        RequiresSelfReferenceHelper: requiresSelfRefHelper,
    };
}

/**
 * Rewrites an RLS filter's SQL for database-native (or view-wrapper) enforcement on a target
 * platform:
 * 1. Replaces rewritable `vw*` base-view references with their underlying `BaseTable` (via exact
 *    `SqlDocument` spans, skipping comments and string literals).
 * 2. Replaces every stamped `{{Token}}` (including surrounding quotes when written as `'{{Token}}'`)
 *    with the dialect's session-variable expression (`SESSION_CONTEXT` on SQL Server;
 *    `NULLIF(current_setting('mj.*', true), '')` on PostgreSQL).
 */
export function RewriteFilterForNativeEnforcement(
    filterText: string,
    platform: RLSFilterPlatform,
    entity: RLSFilterEntitySchema | null = null,
    catalog: RLSFilterCatalog | null = null,
    options?: {
        /** When true, skips rewriting `vw*` base views (used when compiling `View` wrapper predicates). */
        readonly PreserveViews?: boolean;
        /** Optional map of outer entity base-table column name (lowercased) to replacement SQL expression (e.g. SQL Server TVF parameter `@UserID`). */
        readonly OuterColumnReplacements?: Readonly<Record<string, string>>;
    }
): RLSFilterNativeRewriteResult {
    const trimmed = filterText.trim();
    const dialect = RLS_PLATFORM_PROFILES[platform].Dialect;
    const defaultSchema = entity?.SchemaName ?? catalog?.DefaultSchema ?? '__mj';
    const targetTableName = entity?.BaseTable ?? '__mj_rls_synthetic_entity__';
    const quotedTarget = quoteQualified(defaultSchema, targetTableName, platform);
    const prefix = `SELECT 1 FROM ${quotedTarget} AS ${quoteIdent(SYNTHETIC_TARGET_ALIAS, platform)} WHERE (`;

    // Substitute tokens with same-length placeholders ONLY if we don't map spans back — instead,
    // first rewrite views & outer column references on the original text with span-preserving
    // placeholder substitution, OR replace tokens cleanly after span edits!
    // To keep exact byte offsets identical between `trimmed` and the parsed text, we pad/map
    // token spans carefully via a delta map.
    const { Substituted, TokenSpans } = buildSpanTrackedPlaceholderSQL(trimmed);
    const syntheticSQL = `${prefix}${Substituted})`;
    const filterStartOffset = prefix.length;
    const filterEndOffset = prefix.length + Substituted.length;

    const doc = SqlDocument.Parse(syntheticSQL, dialect);
    const catalogIndex = buildCatalogIndex(catalog, entity);

    interface SpanReplacement {
        readonly Start: number; // offset inside `Substituted`
        readonly End: number;
        readonly Replacement: string;
    }

    const edits: SpanReplacement[] = [];
    const rewrittenViews: RLSFilterViewRewrite[] = [];
    const seenRewrites = new Set<string>();

    if (doc.IsComplete) {
        // 1. Rewrite eligible base-view references in subqueries.
        if (!options?.PreserveViews) {
            const tableRefs = doc.TableReferences().Value.filter(
                ref => ref.Span.Start >= filterStartOffset && ref.Span.End <= filterEndOffset && ref.Kind === 'Table'
            );
            const colRefs = doc.ColumnReferences().Value.filter(
                ref => ref.Span.Start >= filterStartOffset && ref.Span.End <= filterEndOffset
            );
            for (const ref of tableRefs) {
                const parts = ref.Name.Parts.map(p => p.Value);
                if (parts.length >= 3) continue;
                const objectName = parts[parts.length - 1] ?? '';
                const schemaName = ref.Schema ?? (parts.length >= 2 ? parts[parts.length - 2] : null);
                const effectiveSchema = schemaName ?? defaultSchema;
                const viewEntity = lookupEntityByView(catalogIndex, effectiveSchema, objectName);
                if (!viewEntity) continue;
                if (findViewOnlyColumnsForSource(colRefs, ref, viewEntity).length > 0) continue;

                edits.push({
                    Start: ref.Name.Span.Start - filterStartOffset,
                    End: ref.Name.Span.End - filterStartOffset,
                    Replacement: quoteQualified(viewEntity.SchemaName, viewEntity.BaseTable, platform),
                });
                const rewriteKey = `${(schemaName ?? '').toLowerCase()}.${objectName.toLowerCase()}->${viewEntity.SchemaName.toLowerCase()}.${viewEntity.BaseTable.toLowerCase()}`;
                if (!seenRewrites.has(rewriteKey)) {
                    seenRewrites.add(rewriteKey);
                    rewrittenViews.push({
                        FromSchema: schemaName,
                        FromName: objectName,
                        ToSchema: viewEntity.SchemaName,
                        ToTable: viewEntity.BaseTable,
                        EntityName: viewEntity.EntityName,
                    });
                }
            }
        }

        // 2. Rewrite outer target entity columns if requested (e.g. SQL Server inline TVF parameters `@Col`).
        const outerReplacements = options?.OuterColumnReplacements;
        if (outerReplacements && Object.keys(outerReplacements).length > 0) {
            const colRefs = doc.ColumnReferences().Value.filter(
                ref => ref.Span.Start >= filterStartOffset && ref.Span.End <= filterEndOffset
            );
            for (const colRef of colRefs) {
                if (!isColumnBoundToOuterTarget(colRef, entity, catalogIndex, defaultSchema)) continue;
                const replacement = outerReplacements[colRef.Column.Value.toLowerCase()];
                if (!replacement) continue;
                edits.push({
                    Start: colRef.Span.Start - filterStartOffset,
                    End: colRef.Span.End - filterStartOffset,
                    Replacement: replacement,
                });
            }
        }
    }

    // 3. Rewrite all standalone stamped tokens (`'{{Token}}'` or bare `{{Token}}`).
    const replacedTokens: string[] = [];
    const unmappedTokens: string[] = [];
    for (const span of TokenSpans) {
        if (span.EmbeddedInLiteral) {
            if (!unmappedTokens.includes(span.Token)) {
                unmappedTokens.push(span.Token);
            }
            continue;
        }
        const mapping = RLS_STAMPED_TOKEN_MAP[span.Token];
        if (!mapping) {
            if (!unmappedTokens.includes(span.Token)) {
                unmappedTokens.push(span.Token);
            }
            // Restore original token text verbatim
            edits.push({
                Start: span.SubstitutedStart,
                End: span.SubstitutedEnd,
                Replacement: span.OriginalText,
            });
            continue;
        }
        if (!replacedTokens.includes(span.Token)) {
            replacedTokens.push(span.Token);
        }
        edits.push({
            Start: span.SubstitutedStart,
            End: span.SubstitutedEnd,
            Replacement: buildSessionKeyExpression(mapping.SessionKey, mapping.ValueKind, platform),
        });
    }

    // Apply edits from right to left (non-overlapping).
    edits.sort((a, b) => b.Start - a.Start);
    let resultSQL = Substituted;
    let lastStart = Number.POSITIVE_INFINITY;
    for (const edit of edits) {
        if (edit.End > lastStart) {
            continue;
        }
        resultSQL = resultSQL.slice(0, edit.Start) + edit.Replacement + resultSQL.slice(edit.End);
        lastStart = edit.Start;
    }

    return {
        SQL: resultSQL,
        RewrittenViews: rewrittenViews,
        ReplacedTokens: replacedTokens,
        UnmappedTokens: unmappedTokens,
    };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function resolvePlatformText(baseText: string, overrideText: string | null | undefined): string {
    if (typeof overrideText === 'string' && overrideText.trim().length > 0) {
        return overrideText;
    }
    return baseText;
}

function buildSessionKeyExpression(
    sessionKey: string,
    valueKind: 'uuid' | 'text' | 'csv',
    platform: RLSFilterPlatform
): string {
    return RLS_PLATFORM_PROFILES[platform].FormatSessionExpr(sessionKey, valueKind);
}

function quoteIdent(name: string, platform: RLSFilterPlatform): string {
    return RLS_PLATFORM_PROFILES[platform].QuoteIdent(name);
}

function quoteQualified(schema: string, name: string, platform: RLSFilterPlatform): string {
    return `${quoteIdent(schema, platform)}.${quoteIdent(name, platform)}`;
}

function formatObjName(schema: string | null, name: string): string {
    return schema ? `${schema}.${name}` : name;
}

function recordUniqueObject(
    list: RLSFilterReferencedObject[],
    seen: Set<string>,
    obj: RLSFilterReferencedObject
): void {
    const key = `${obj.Kind}:${(obj.Schema ?? '').toLowerCase()}.${obj.Name.toLowerCase()}`;
    if (!seen.has(key)) {
        seen.add(key);
        list.push(obj);
    }
}

interface CatalogIndex {
    readonly ByQualifiedView: Map<string, RLSFilterEntitySchema>;
    readonly ByUnqualifiedView: Map<string, RLSFilterEntitySchema>;
    readonly ByQualifiedTable: Map<string, RLSFilterEntitySchema>;
    readonly ByUnqualifiedTable: Map<string, RLSFilterEntitySchema>;
}

function buildCatalogIndex(
    catalog: RLSFilterCatalog | null,
    targetEntity: RLSFilterEntitySchema | null
): CatalogIndex {
    const byQualifiedView = new Map<string, RLSFilterEntitySchema>();
    const byUnqualifiedView = new Map<string, RLSFilterEntitySchema>();
    const byQualifiedTable = new Map<string, RLSFilterEntitySchema>();
    const byUnqualifiedTable = new Map<string, RLSFilterEntitySchema>();

    const allEntities: RLSFilterEntitySchema[] = [...(catalog?.Entities ?? [])];
    if (targetEntity && !allEntities.some(e => e.EntityName.toLowerCase() === targetEntity.EntityName.toLowerCase())) {
        allEntities.push(targetEntity);
    }

    for (const e of allEntities) {
        const schema = e.SchemaName.toLowerCase();
        if (e.BaseView) {
            const view = e.BaseView.toLowerCase();
            byQualifiedView.set(`${schema}.${view}`, e);
            if (!byUnqualifiedView.has(view)) {
                byUnqualifiedView.set(view, e);
            }
        }
        if (e.BaseTable) {
            const table = e.BaseTable.toLowerCase();
            byQualifiedTable.set(`${schema}.${table}`, e);
            if (!byUnqualifiedTable.has(table)) {
                byUnqualifiedTable.set(table, e);
            }
        }
    }

    return {
        ByQualifiedView: byQualifiedView,
        ByUnqualifiedView: byUnqualifiedView,
        ByQualifiedTable: byQualifiedTable,
        ByUnqualifiedTable: byUnqualifiedTable,
    };
}

function lookupEntityByView(
    index: CatalogIndex,
    schema: string,
    viewName: string
): RLSFilterEntitySchema | null {
    return (
        index.ByQualifiedView.get(`${schema.toLowerCase()}.${viewName.toLowerCase()}`) ??
        index.ByUnqualifiedView.get(viewName.toLowerCase()) ??
        null
    );
}

function lookupEntityByTable(
    index: CatalogIndex,
    schema: string,
    tableName: string
): RLSFilterEntitySchema | null {
    return (
        index.ByQualifiedTable.get(`${schema.toLowerCase()}.${tableName.toLowerCase()}`) ??
        index.ByUnqualifiedTable.get(tableName.toLowerCase()) ??
        null
    );
}

function isReferenceToEntity(schema: string, objectName: string, entity: RLSFilterEntitySchema): boolean {
    if (schema.toLowerCase() !== entity.SchemaName.toLowerCase()) {
        return false;
    }
    const lower = objectName.toLowerCase();
    return lower === entity.BaseTable.toLowerCase() || lower === entity.BaseView.toLowerCase();
}

function isColumnBoundToOuterTarget(
    colRef: ColumnReference,
    entity: RLSFilterEntitySchema | null,
    catalogIndex: CatalogIndex,
    defaultSchema: string
): boolean {
    if (colRef.Binding) {
        if ((colRef.Binding.Source.Name ?? '').toLowerCase() === SYNTHETIC_TARGET_ALIAS.toLowerCase()) {
            return true;
        }
        // Catalog-aware correlated subquery check: SqlDocument binds unqualified columns in a
        // 1-source subquery via 'OnlySource' without knowing the table schema. If that inner table
        // is in our entity catalog and does NOT have this column, while the outer entity DOES,
        // the column is a correlated reference to the outer entity.
        if (
            entity !== null &&
            colRef.Binding.Via === 'OnlySource' &&
            colRef.Qualifier.length === 0 &&
            colRef.Binding.Source.Kind === 'Table' &&
            colRef.Binding.Source.Source.Kind === 'Table'
        ) {
            const parts = colRef.Binding.Source.Source.Name.Parts.map(p => p.Value);
            const innerObj = parts[parts.length - 1];
            const innerSchema = parts.length >= 2 ? parts[parts.length - 2] : defaultSchema;
            const innerEntity =
                lookupEntityByTable(catalogIndex, innerSchema, innerObj) ??
                lookupEntityByView(catalogIndex, innerSchema, innerObj);
            if (innerEntity) {
                const colLower = colRef.Column.Value.toLowerCase();
                const innerHasCol =
                    innerEntity.BaseTableColumns.some(c => c.toLowerCase() === colLower) ||
                    innerEntity.ViewOnlyColumns.some(c => c.toLowerCase() === colLower);
                if (!innerHasCol && entityHasColumn(entity, colLower)) {
                    return true;
                }
            }
        }
        return false;
    }

    if (colRef.Qualifier.length > 0) {
        const lastQual = colRef.Qualifier[colRef.Qualifier.length - 1].Value.toLowerCase();
        if (lastQual === SYNTHETIC_TARGET_ALIAS.toLowerCase()) {
            return true;
        }
        // Resolve explicit BaseTable / BaseView qualifiers (e.g. `[Conversation].[UserID]` or `[vwConversations].[UserID]`)
        // when not shadowed by an inner scope source of the same name.
        if (
            entity !== null &&
            (lastQual === entity.BaseTable.toLowerCase() || lastQual === entity.BaseView.toLowerCase())
        ) {
            const shadowedByInner = Boolean(
                colRef.Scope?.Sources.some(s => (s.Name ?? '').toLowerCase() === lastQual)
            );
            if (!shadowedByInner) {
                return true;
            }
        }
        return false;
    }

    // Unqualified column with a single outer scope -> belongs to the outer target.
    if (colRef.Scope && colRef.Scope.Parent === null) {
        return true;
    }
    return false;
}

function entityHasColumn(entity: RLSFilterEntitySchema, colLower: string): boolean {
    if (entity.BaseTableColumns.some(c => c.toLowerCase() === colLower)) return true;
    if (entity.ViewOnlyColumns.some(c => c.toLowerCase() === colLower)) return true;
    for (const parent of entity.ParentChain ?? []) {
        if (parent.BaseTableColumns.some(c => c.toLowerCase() === colLower)) return true;
    }
    return false;
}

function findViewOnlyColumnsForSource(
    allColumnRefs: readonly ColumnReference[],
    tableRef: TableReference,
    viewEntity: RLSFilterEntitySchema
): string[] {
    const baseCols = new Set(viewEntity.BaseTableColumns.map(c => c.toLowerCase()));
    const viewOnlyCols = new Set(viewEntity.ViewOnlyColumns.map(c => c.toLowerCase()));
    const hit: string[] = [];

    const sourceAlias = tableRef.Source.Kind === 'Table' && tableRef.Source.Alias
        ? tableRef.Source.Alias.Value.toLowerCase()
        : tableRef.Name.Parts[tableRef.Name.Parts.length - 1].Value.toLowerCase();

    for (const colRef of allColumnRefs) {
        const boundSource = colRef.Binding?.Source;
        const matchesThisSource = boundSource !== undefined && boundSource.Source === tableRef.Source;
        const matchesByQualifier =
            !boundSource &&
            colRef.Qualifier.length > 0 &&
            colRef.Qualifier[colRef.Qualifier.length - 1].Value.toLowerCase() === sourceAlias;

        if (!matchesThisSource && !matchesByQualifier) {
            continue;
        }
        const colLower = colRef.Column.Value.toLowerCase();
        if (viewOnlyCols.has(colLower) && !baseCols.has(colLower) && !hit.includes(colRef.Column.Value)) {
            hit.push(colRef.Column.Value);
        }
    }
    return hit;
}

function resolveSubqueryTableForColumn(
    colRef: ColumnReference,
    catalogIndex: CatalogIndex,
    defaultSchema: string
): { SchemaName: string; TableName: string } | null {
    const bound = colRef.Binding?.Source;
    if (!bound || bound.Kind !== 'Table' || bound.Source.Kind !== 'Table') {
        return null;
    }
    const parts = bound.Source.Name.Parts.map(p => p.Value);
    if (parts.length >= 3) {
        return null;
    }
    const objName = parts[parts.length - 1];
    const schema = parts.length >= 2 ? parts[parts.length - 2] : defaultSchema;
    const viewEntity = lookupEntityByView(catalogIndex, schema, objName);
    if (viewEntity) {
        return { SchemaName: viewEntity.SchemaName, TableName: viewEntity.BaseTable };
    }
    const tableEntity = lookupEntityByTable(catalogIndex, schema, objName);
    if (tableEntity) {
        return { SchemaName: tableEntity.SchemaName, TableName: tableEntity.BaseTable };
    }
    return { SchemaName: schema, TableName: objName };
}

function addIndexCandidate(
    map: Map<string, { SchemaName: string; TableName: string; Columns: Set<string>; Reasons: Set<string> }>,
    schemaName: string,
    tableName: string,
    columnName: string,
    reason: string
): void {
    const key = `${schemaName.toLowerCase()}.${tableName.toLowerCase()}`;
    let entry = map.get(key);
    if (!entry) {
        entry = { SchemaName: schemaName, TableName: tableName, Columns: new Set<string>(), Reasons: new Set<string>() };
        map.set(key, entry);
    }
    entry.Columns.add(columnName);
    entry.Reasons.add(reason);
}

interface TrackedTokenSpan {
    readonly Token: string;
    readonly OriginalText: string;
    readonly SubstitutedStart: number;
    readonly SubstitutedEnd: number;
    /** True when the `{{Token}}` appeared embedded inside a larger string literal (e.g. `'%{{UserEmail}}%'`). */
    readonly EmbeddedInLiteral: boolean;
}

/**
 * Scans `sql` skipping `--` line comments, `/* ... *\/` block comments, and `[...]` / `"..."`
 * identifiers, replacing either `'{{Token}}'` (including optional `N` prefix) or bare `{{Token}}`
 * with a valid SQL placeholder literal (`'00000000-0000-0000-0000-000000000000'`) while recording
 * exact spans in the substituted output so downstream rewrites can restore or replace them.
 * Also detects any `{{Token}}` embedded inside a larger string literal (e.g. `'%{{UserEmail}}%'`).
 */
function buildSpanTrackedPlaceholderSQL(sql: string): {
    Substituted: string;
    TokenSpans: readonly TrackedTokenSpan[];
} {
    let out = '';
    const spans: TrackedTokenSpan[] = [];
    let i = 0;

    while (i < sql.length) {
        const ch = sql[i];
        // Line comment
        if (ch === '-' && sql[i + 1] === '-') {
            const eol = sql.indexOf('\n', i);
            const end = eol < 0 ? sql.length : eol;
            out += sql.slice(i, end);
            i = end;
            continue;
        }
        // Block comment
        if (ch === '/' && sql[i + 1] === '*') {
            const close = sql.indexOf('*/', i + 2);
            const end = close < 0 ? sql.length : close + 2;
            out += sql.slice(i, end);
            i = end;
            continue;
        }
        // Bracketed or double-quoted identifier
        if (ch === '[' || ch === '"') {
            const closeChar = ch === '[' ? ']' : '"';
            let close = sql.indexOf(closeChar, i + 1);
            while (close >= 0 && sql[close + 1] === closeChar) {
                close = sql.indexOf(closeChar, close + 2);
            }
            const end = close < 0 ? sql.length : close + 1;
            out += sql.slice(i, end);
            i = end;
            continue;
        }
        // Optional N'{{Token}}' or '{{Token}}'
        if (
            (ch === 'N' || ch === 'n') &&
            sql[i + 1] === "'" &&
            (i === 0 || !/[A-Za-z0-9_@#$]/.test(sql[i - 1]))
        ) {
            const quotedMatch = /^[Nn]'\{\{([A-Za-z0-9_]+)\}\}'/.exec(sql.slice(i));
            if (quotedMatch) {
                const start = out.length;
                const replacement = `'${PLACEHOLDER_UUID}'`;
                out += replacement;
                spans.push({
                    Token: quotedMatch[1],
                    OriginalText: quotedMatch[0],
                    SubstitutedStart: start,
                    SubstitutedEnd: out.length,
                    EmbeddedInLiteral: false,
                });
                i += quotedMatch[0].length;
                continue;
            }
        }
        if (ch === "'") {
            const quotedMatch = /^'\{\{([A-Za-z0-9_]+)\}\}'/.exec(sql.slice(i));
            if (quotedMatch) {
                const start = out.length;
                const replacement = `'${PLACEHOLDER_UUID}'`;
                out += replacement;
                spans.push({
                    Token: quotedMatch[1],
                    OriginalText: quotedMatch[0],
                    SubstitutedStart: start,
                    SubstitutedEnd: out.length,
                    EmbeddedInLiteral: false,
                });
                i += quotedMatch[0].length;
                continue;
            }
            // Regular string literal — walk until closing quote and flag any embedded {{Token}}
            let end = i + 1;
            while (end < sql.length) {
                if (sql[end] === "'" && sql[end + 1] === "'") {
                    end += 2;
                } else if (sql[end] === "'") {
                    end++;
                    break;
                } else {
                    end++;
                }
            }
            const literalStart = out.length;
            const literalText = sql.slice(i, end);
            const embeddedRegex = /\{\{([A-Za-z0-9_]+)\}\}/g;
            let m: RegExpExecArray | null;
            while ((m = embeddedRegex.exec(literalText)) !== null) {
                spans.push({
                    Token: m[1],
                    OriginalText: m[0],
                    SubstitutedStart: literalStart + m.index,
                    SubstitutedEnd: literalStart + m.index + m[0].length,
                    EmbeddedInLiteral: true,
                });
            }
            out += literalText;
            i = end;
            continue;
        }
        // Bare {{Token}}
        if (ch === '{' && sql[i + 1] === '{') {
            const bareMatch = /^\{\{([A-Za-z0-9_]+)\}\}/.exec(sql.slice(i));
            if (bareMatch) {
                const start = out.length;
                const replacement = `'${PLACEHOLDER_UUID}'`;
                out += replacement;
                spans.push({
                    Token: bareMatch[1],
                    OriginalText: bareMatch[0],
                    SubstitutedStart: start,
                    SubstitutedEnd: out.length,
                    EmbeddedInLiteral: false,
                });
                i += bareMatch[0].length;
                continue;
            }
        }

        out += ch;
        i++;
    }

    return { Substituted: out, TokenSpans: spans };
}
