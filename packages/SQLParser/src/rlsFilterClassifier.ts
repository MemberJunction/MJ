import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { FindForbiddenFunctionCalls } from './callerSqlFunctions.js';
import { LexSQL, SignificantTokens } from './sqlLexer.js';
import { SqlDocument } from './sql/sqlDocument.js';
import type { ColumnReference, TableReference } from './sql/analyses/analysisTypes.js';

/**
 * Current deterministic RLS filter classifier version recorded in
 * `MJ: Row Level Security Filters.EnforcementAnalysis`.
 */
export const RLS_FILTER_CLASSIFIER_VERSION = '1.1.0';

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
 * Normalized physical column value kind used to keep token comparisons type-safe across SQL Server
 * and PostgreSQL (for example, comparing a text column like `LinkedEntityRecordID` to `{{UserID}}`
 * as text rather than casting to `uuid`).
 */
export type RLSFilterColumnValueKind = 'uuid' | 'text' | 'numeric' | 'boolean' | 'datetime' | 'other';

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
    SupportScopeUserID: { SessionKey: 'mj.support_scope_user_id', ValueKind: 'uuid' },
    SupportScopeConversationID: { SessionKey: 'mj.support_scope_conversation_id', ValueKind: 'uuid' },
    IsAnonymous: { SessionKey: 'mj.is_anonymous', ValueKind: 'text' },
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
    /** Optional lowercased column-name -> value-kind map for type-safe token comparison. */
    readonly ColumnTypes?: Readonly<Record<string, RLSFilterColumnValueKind>>;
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
    /** Optional lowercased column-name -> value-kind map for type-safe token comparison. */
    readonly ColumnTypes?: Readonly<Record<string, RLSFilterColumnValueKind>>;
    /** Optional IS-A parent chain (nearest parent first). */
    readonly ParentChain?: readonly RLSFilterParentTableSchema[];
    /** True for virtual view-backed entities that have no physical base table. */
    readonly IsVirtualEntity?: boolean;
}

/**
 * A non-entity helper view verified to be safe for native RLS predicates (e.g. a SQL Server
 * `WITH SCHEMABINDING` view such as `__mj.vwUserHeldAuthorizations`, and pure base-table views
 * on PostgreSQL).
 */
export interface RLSFilterKnownView {
    readonly SchemaName: string;
    readonly ViewName: string;
    /** Platforms on which this helper view is verified bindable for native RLS. Defaults to both. */
    readonly Platforms?: readonly RLSFilterPlatform[];
    /** Optional lowercased column-name -> value-kind map. */
    readonly ColumnTypes?: Readonly<Record<string, RLSFilterColumnValueKind>>;
}

/**
 * Catalog of known entities and verified schema-bound helper views used to resolve object
 * references deterministically during RLS filter classification and rewriting.
 */
export interface RLSFilterCatalog {
    readonly DefaultSchema?: string;
    readonly Entities: readonly RLSFilterEntitySchema[];
    /** Verified non-entity schema-bound helper views safe for native RLS predicates. */
    readonly SchemaBoundViews?: readonly RLSFilterKnownView[];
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
    /** True when the filter had no bound target entity so base-table column resolution could not be verified. */
    readonly IsUnverified?: boolean;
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
    /** Catalog of all entities in the workspace/metadata for deterministic object resolution. */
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

/**
 * Options for {@link RewriteOuterQualifiedColumnsForRelation}.
 */
export interface RewriteOuterQualifiedColumnsOptions {
    /**
     * Exact outer FROM relation or derived-table alias in the executing SQL query
     * (e.g., `'vwComments'`, `'vwConversations_Slim'`, `'Conversation'`, `'newrow'`).
     */
    readonly TargetRelationName: string;
    /** Optional schema name for synthetic parsing (defaults to `entity.SchemaName`). */
    readonly TargetSchemaName?: string;
    /** Optional identifier quoting helper matching the executing database provider. */
    readonly QuoteIdent?: (name: string) => string;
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

/** SQL keywords that can precede `(` in valid SQL predicates without being scalar UDF calls. */
const SQL_NON_FUNCTION_KEYWORDS: ReadonlySet<string> = new Set([
    'select', 'in', 'exists', 'not', 'and', 'or', 'where', 'on', 'when', 'then', 'else', 'case',
    'from', 'join', 'values', 'over', 'partition', 'order', 'group', 'having', 'with', 'as',
    'any', 'all', 'some', 'array', 'row', 'using', 'unique', 'check', 'filter', 'within',
    'distinct', 'union', 'except', 'intersect', 'between', 'like', 'ilike', 'similar', 'is',
    'cast', 'try_cast', 'convert', 'try_convert', 'extract', 'position', 'overlay', 'treat',
    'coalesce', 'nullif', 'greatest', 'least', 'trim', 'substring',
    // Common SQL data-type keywords that appear with length/precision arguments inside CAST/CONVERT
    'nvarchar', 'varchar', 'nchar', 'char', 'varbinary', 'binary', 'decimal', 'numeric',
    'datetime2', 'datetimeoffset', 'time', 'float', 'character', 'varying', 'timestamp',
]);

/**
 * All dialect-specific facts consumed by the classifier and rewriter live in one declarative table
 * (no inline platform-string branching in classifier logic).
 */
export interface RLSPlatformProfile {
    readonly Platform: RLSFilterPlatform;
    readonly Dialect: SQLServerDialect | PostgreSQLDialect;
    readonly CrossDatabaseLayer: RLSFilterEnforcementLayer;
    readonly SupportsSelfReferenceHelper: boolean;
    readonly SelfReferenceReason: (schema: string, objectName: string) => string;
    /** Characters that open a quoted identifier in this dialect (`[` is an identifier quote ONLY on SQL Server, NOT PostgreSQL). */
    readonly IdentifierOpenQuotes: readonly ('[' | '"')[];
    /** Built-in table-valued functions safe inside native RLS predicates. */
    readonly SafeBuiltinTVFs: ReadonlySet<string>;
    /** Built-in scalar/aggregate functions safe inside native RLS predicates (unqualified only). */
    readonly SafeBuiltinScalarFunctions: ReadonlySet<string>;
    /** Regex pattern used to guard UUID casts where applicable. */
    readonly UuidRegex: string;
    readonly FormatSessionExpr: (sessionKey: string, valueKind: 'uuid' | 'text' | 'csv') => string;
    readonly QuoteIdent: (name: string) => string;
}

export const RLS_PLATFORM_PROFILES: Readonly<Record<RLSFilterPlatform, RLSPlatformProfile>> = Object.freeze({
    sqlserver: {
        Platform: 'sqlserver',
        Dialect: SQL_SERVER_DIALECT,
        CrossDatabaseLayer: 'View',
        SupportsSelfReferenceHelper: false,
        SelfReferenceReason: (schema, objectName) =>
            `SQL Server security policy predicates cannot self-reference protected table '${schema}.${objectName}' (error 33503); enforced via filtered view wrapper.`,
        IdentifierOpenQuotes: Object.freeze(['[', '"'] as const),
        SafeBuiltinTVFs: new Set(['string_split', 'openjson']),
        SafeBuiltinScalarFunctions: new Set([
            'lower', 'upper', 'ltrim', 'rtrim', 'trim', 'coalesce', 'isnull', 'nullif',
            'cast', 'try_cast', 'convert', 'try_convert', 'len', 'datalength', 'substring',
            'charindex', 'patindex', 'left', 'right', 'replace', 'concat', 'concat_ws',
            'nchar', 'hashbytes',
            'abs', 'round', 'floor', 'ceiling', 'sign', 'datediff', 'dateadd', 'datepart',
            'year', 'month', 'day', 'getdate', 'getutcdate', 'sysutcdatetime',
            'count', 'sum', 'min', 'max', 'avg', 'iif', 'choose', 'json_value', 'json_query', 'isjson',
            'session_context', 'is_member',
        ]),
        UuidRegex: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        FormatSessionExpr: (sessionKey, valueKind) =>
            valueKind === 'uuid'
                ? `TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'${sessionKey}'))`
                : `NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'${sessionKey}')), N'')`,
        QuoteIdent: (name) => `[${name.replace(/\]/g, ']]')}]`,
    },
    postgresql: {
        Platform: 'postgresql',
        Dialect: POSTGRESQL_DIALECT,
        CrossDatabaseLayer: 'Application',
        SupportsSelfReferenceHelper: true,
        SelfReferenceReason: (schema, objectName) =>
            `Self-reference to '${formatObjName(schema, objectName)}' requires a generated SECURITY DEFINER helper function on PostgreSQL.`,
        IdentifierOpenQuotes: Object.freeze(['"'] as const),
        SafeBuiltinTVFs: new Set([
            'unnest', 'jsonb_array_elements', 'jsonb_array_elements_text',
            'json_array_elements', 'json_array_elements_text', 'regexp_split_to_table',
        ]),
        SafeBuiltinScalarFunctions: new Set([
            'lower', 'upper', 'btrim', 'ltrim', 'rtrim', 'trim', 'coalesce', 'nullif', 'cast',
            'length', 'char_length', 'character_length', 'octet_length', 'substring', 'substr',
            'strpos', 'position', 'left', 'right', 'replace', 'concat', 'concat_ws',
            'convert_to', 'encode', 'sha256',
            'split_part', 'string_to_array', 'array_to_string', 'array_length', 'cardinality',
            'abs', 'round', 'floor', 'ceil', 'ceiling', 'sign', 'extract', 'date_part', 'date_trunc',
            'now', 'current_timestamp', 'current_date', 'count', 'sum', 'min', 'max', 'avg',
            'jsonb_extract_path_text', 'json_extract_path_text', 'to_char', 'to_timestamp', 'to_date',
            'regexp_match', 'regexp_replace', 'current_setting', 'pg_has_role', 'unnest',
        ]),
        UuidRegex: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        FormatSessionExpr: (sessionKey, valueKind) => {
            const base = `NULLIF(current_setting('${sessionKey}', true), '')`;
            if (valueKind === 'uuid') {
                const uuidPattern = RLS_PLATFORM_PROFILES.postgresql.UuidRegex;
                return `(CASE WHEN ${base} ~* '${uuidPattern}' THEN (${base})::uuid ELSE NULL END)`;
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
 *
 * Fail-closed rule: anything the classifier cannot deterministically prove safe for base-table
 * execution is NEVER classified as `'Native'`.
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
            ...(entity === null ? { IsUnverified: true } : {}),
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

    // 1. Scan {{Token}} occurrences using dialect-specific identifier quote rules (e.g. `[` is
    //    NOT an identifier quote on PostgreSQL so `ARRAY['{{UserID}}']` is scanned properly).
    const placeholderScan = buildSpanTrackedPlaceholderSQL(trimmed, profile.IdentifierOpenQuotes);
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
        if (span.IsBareToken) {
            elevate(
                'Application',
                `Token '{{${span.Token}}}' is unquoted (bare) and cannot be compiled safely into a typed native RLS expression; quote it as '{{${span.Token}}}'.`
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
            ...(entity === null ? { IsUnverified: true } : {}),
        };
    }

    if (doc.HasStackedStatements().Value) {
        elevate('Application', 'Filter contains stacked SQL statements.');
    }
    const readOnly = doc.IsReadOnly().Value;
    if (!readOnly.IsReadOnly) {
        elevate('Application', `Filter is not read-only: ${readOnly.Reason ?? 'write construct detected'}.`);
    }

    // Build strict catalog lookup maps (honouring explicit schema names and ambiguity sentinels).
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

    const tvfNamesLower = new Set<string>();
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
            tvfNamesLower.add(objectName.toLowerCase());
            recordUniqueObject(referencedObjects, seenObjectKeys, {
                Schema: schemaName,
                Name: objectName,
                Kind: 'Function',
                IsSelfReference: false,
            });
            if (schemaName !== null || !profile.SafeBuiltinTVFs.has(objectName.toLowerCase())) {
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
        const viewEntity = lookupEntityByView(catalogIndex, schemaName, defaultSchema, objectName);
        const schemaBoundView = lookupSchemaBoundView(catalogIndex, schemaName, defaultSchema, objectName, platform);
        const tableEntity = lookupEntityByTable(catalogIndex, schemaName, defaultSchema, objectName);

        if (isSelfRef && entity) {
            if (profile.SupportsSelfReferenceHelper) {
                requiresSelfRefHelper = true;
                reasons.push(profile.SelfReferenceReason(effectiveSchema, objectName));
            } else {
                elevate('View', profile.SelfReferenceReason(entity.SchemaName, entity.BaseTable));
            }
        }

        if (viewEntity) {
            // Verify every column read from this view (including unqualified columns in multi-source
            // subqueries) exists on its BaseTable and is not a ViewOnlyColumn.
            const viewOnlyColsRead = findViewOnlyColumnsForSource(
                allColumnRefs,
                ref,
                viewEntity,
                catalogIndex,
                defaultSchema
            );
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
        } else if (schemaBoundView) {
            // Explicitly verified schema-bound helper view (e.g. __mj.vwUserHeldAuthorizations).
            recordUniqueObject(referencedObjects, seenObjectKeys, {
                Schema: schemaName ?? schemaBoundView.SchemaName,
                Name: objectName,
                Kind: 'View',
                IsSelfReference: false,
            });
        } else if (tableEntity) {
            recordUniqueObject(referencedObjects, seenObjectKeys, {
                Schema: schemaName ?? tableEntity.SchemaName,
                Name: objectName,
                Kind: 'Table',
                IsSelfReference: isSelfRef,
            });
        } else {
            // Unknown object not in the entity or schema-bound-view catalog: fail closed — could be
            // an unverified view (with any naming convention) or external object, so NEVER Native.
            const looksLikeView = /^vw[A-Z_]/i.test(objectName);
            recordUniqueObject(referencedObjects, seenObjectKeys, {
                Schema: schemaName,
                Name: objectName,
                Kind: looksLikeView ? 'View' : 'Table',
                IsSelfReference: isSelfRef,
            });
            elevate(
                'View',
                looksLikeView
                    ? `Referenced view '${formatObjName(schemaName, objectName)}' does not map to a known entity base table or verified schema-bound view and cannot be schema-bound for native ${platform} RLS.`
                    : `Referenced object '${formatObjName(schemaName, objectName)}' is not in the entity catalog (could be an unverified view or external object) and cannot be proven safe for native ${platform} RLS.`
            );
        }
    }

    // 5b. Screen ALL scalar (and schema-qualified) function calls in the filter text!
    //     SqlDocument.TableReferences() only captures FROM-clause TVFs; scalar UDFs like
    //     `dbo.fnCanSee(ID, '{{UserID}}') = 1` are unbindable on SQL Server and can hide
    //     recursion on PostgreSQL, so any non-builtin or schema-qualified function is never Native.
    const nonBuiltinCalls = findNonBuiltinFunctionCalls(substituted, profile, tvfNamesLower);
    for (const fnCall of nonBuiltinCalls) {
        recordUniqueObject(referencedObjects, seenObjectKeys, {
            Schema: fnCall.Schema,
            Name: fnCall.Name,
            Kind: 'Function',
            IsSelfReference: false,
        });
        elevate(
            'View',
            `Function '${formatObjName(fnCall.Schema, fnCall.Name)}' is not a verified built-in function and cannot be proven schema-bindable or recursion-free for native ${platform} RLS.`
        );
    }

    // 6. Analyze column references against entity BaseTable / ParentChain / ViewOnlyColumns.
    const referencedColumns: RLSFilterReferencedColumn[] = [];
    const baseTableColsUsedSet = new Set<string>();
    const requiredParentJoinsSet = new Set<string>();
    const indexCandidates = new Map<
        string,
        {
            SchemaName: string;
            TableName: string;
            Columns: Set<string>;
            HighPriorityColumns: Set<string>;
            Reasons: Set<string>;
        }
    >();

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

        // Multi-source subquery unqualified column resolution (both directions):
        // check inner sources' base/view-only columns AND outer entity columns so an unqualified
        // column in a multi-table subquery can never slip past view-only checks.
        if (
            colRef.Binding === null &&
            colRef.Qualifier.length === 0 &&
            colRef.Scope !== null &&
            colRef.Scope.Parent !== null &&
            colRef.Scope.Sources.length > 1
        ) {
            const multiResolution = resolveUnqualifiedMultiSourceColumn(
                colRef,
                entity,
                catalogIndex,
                defaultSchema,
                profile.Platform
            );
            if (multiResolution.Kind === 'InnerBase') {
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: colName,
                    TargetScope: 'SubqueryObject',
                });
                if (multiResolution.InnerTable && (colRef.Clause === 'Where' || colRef.Clause === 'Join')) {
                    addIndexCandidate(
                        indexCandidates,
                        multiResolution.InnerTable.SchemaName,
                        multiResolution.InnerTable.TableName,
                        colName,
                        'Subquery filter/join column in RLS predicate'
                    );
                }
                continue;
            }
            if (multiResolution.Kind === 'InnerViewOnly') {
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: colName,
                    TargetScope: 'SubqueryObject',
                });
                elevate(
                    'View',
                    `Unqualified column '${colName}' in multi-source subquery references view-only column on '${multiResolution.ViewName ?? 'view'}' and cannot be rewritten to base tables.`
                );
                continue;
            }
            if (multiResolution.Kind === 'OuterViewOnly' && entity) {
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: colName,
                    TargetScope: 'EntityViewOnly',
                });
                elevate(
                    'View',
                    `Unqualified correlated column '${colName}' is a view-only/virtual field on '${entity.BaseView}' and does not exist on base table '${entity.SchemaName}.${entity.BaseTable}'.`
                );
                continue;
            }
            if (multiResolution.Kind === 'OuterBase' && entity) {
                const canonical = baseColMap.get(colLower) ?? colName;
                referencedColumns.push({
                    TableOrAlias: qualifierText,
                    Column: canonical,
                    TargetScope: 'EntityBaseTable',
                });
                baseTableColsUsedSet.add(canonical);
                addIndexCandidate(indexCandidates, entity.SchemaName, entity.BaseTable, canonical, `Filtered by RLS predicate on '${entity.EntityName}'`);
                continue;
            }
            if (multiResolution.Kind === 'OuterParent' && entity) {
                const parentHit = parentColMap.get(colLower);
                if (parentHit) {
                    referencedColumns.push({
                        TableOrAlias: qualifierText,
                        Column: parentHit.ColumnName,
                        TargetScope: 'EntityParentTable',
                    });
                    requiredParentJoinsSet.add(`${parentHit.Parent.SchemaName}.${parentHit.Parent.BaseTable}`);
                    if (!entity.IsVirtualEntity) {
                        addIndexCandidate(
                            indexCandidates,
                            parentHit.Parent.SchemaName,
                            parentHit.Parent.BaseTable,
                            parentHit.ColumnName,
                            `IS-A parent column filtered by RLS predicate on '${entity.EntityName}'`
                        );
                    }
                    continue;
                }
            }
            // Ambiguous or unknown inner source: fail closed (cannot prove safe for Native).
            referencedColumns.push({
                TableOrAlias: qualifierText,
                Column: colName,
                TargetScope: 'Unknown',
            });
            elevate(
                'View',
                `Unqualified column '${colName}' inside a multi-source subquery could not be deterministically resolved to a known base-table column.`
            );
            continue;
        }

        const boundToOuterTarget = isColumnBoundToOuterTarget(colRef, entity, catalogIndex, defaultSchema, profile.Platform);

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
                if (!entity.IsVirtualEntity) {
                    addIndexCandidate(indexCandidates, entity.SchemaName, entity.BaseTable, baseCol, `Filtered by RLS predicate on '${entity.EntityName}'`);
                }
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

            if (colRef.Clause === 'Where' || colRef.Clause === 'Join' || colRef.Clause === 'Select') {
                const targetTable = resolveSubqueryTableForColumn(colRef, catalogIndex, defaultSchema);
                if (targetTable) {
                    addIndexCandidate(
                        indexCandidates,
                        targetTable.SchemaName,
                        targetTable.TableName,
                        colName,
                        colRef.Clause === 'Select'
                            ? 'Subquery semi-join projected key in RLS predicate'
                            : 'Subquery filter/join column in RLS predicate',
                        colRef.Clause === 'Select'
                    );
                }
            }
        }
    }

    // 6b. Token comparison & type compatibility checks (B4.6):
    //     Every stamped token must pair with a column/expression of known, compatible type to
    //     qualify as Native; CSV tokens ({{RoleIDs}}) are only valid inside split TVFs.
    const tokenContexts = analyzeTokenComparisonContexts(
        substituted,
        placeholderScan.TokenSpans,
        allColumnRefs,
        filterStartOffset,
        entity,
        catalogIndex,
        defaultSchema,
        profile
    );
    for (const ctx of tokenContexts) {
        if (ctx.InvalidCsvUsage) {
            elevate(
                'Application',
                `Token '{{${ctx.Span.Token}}}' is a comma-separated list and cannot be used in scalar/IN comparisons; split it with STRING_SPLIT / string_to_array or use role permissions.`
            );
        } else if (ctx.IncompatibleColumnType) {
            elevate(
                'Application',
                `Token '{{${ctx.Span.Token}}}' is compared against column '${ctx.ComparedColumn ?? 'unknown'}' of incompatible type '${ctx.IncompatibleColumnType}'.`
            );
        } else if (ctx.UnverifiedTokenType) {
            elevate(
                'Application',
                `Token '{{${ctx.Span.Token}}}' could not be paired with a column of known compatible type; native enforcement requires a verified typed comparison.`
            );
        }
    }

    // 7. Build deterministic RequiredIndexes list ordered by selectivity/join priority
    //    (semi-join / lookup keys first, equality discriminators next, low-selectivity flags last;
    //    exclude trivial standalone PK 'ID' columns).
    const requiredIndexes: RLSFilterRequiredIndex[] = [];
    for (const entry of indexCandidates.values()) {
        const nonPkCols = OrderRLSIndexColumnsBySelectivity(
            [...entry.Columns].filter(c => c.toLowerCase() !== 'id'),
            entry.HighPriorityColumns
        );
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

    // 8. Virtual-entity & unbound-filter rules:
    //    - Virtual (view-backed) entities have no physical base table and cannot receive native
    //      base-table RLS policies or indexes; enforce via filtered view wrapper ('View').
    //    - Unbound filters cannot be verified against a target entity's base-table schema and
    //      MUST NOT be classified as 'Native'.
    if (entity?.IsVirtualEntity) {
        elevate(
            'View',
            `Entity '${entity.EntityName}' is a virtual view-backed entity without a physical base table; enforced via filtered view wrapper.`
        );
    }
    const isUnverified = entity === null;
    if (isUnverified && layer === 'Native') {
        elevate(
            'Application',
            'Filter is not bound to any entity; base-table column resolution is unverified and cannot be classified as Native.'
        );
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
        ...(isUnverified ? { IsUnverified: true } : {}),
    };
}

/**
 * Rewrites an RLS filter's SQL for database-native (or view-wrapper) enforcement on a target
 * platform:
 * 1. Replaces rewritable `vw*` base-view references with their underlying `BaseTable` (via exact
 *    `SqlDocument` spans, skipping comments and string literals).
 * 2. Replaces every stamped `{{Token}}` (including surrounding quotes when written as `'{{Token}}'`)
 *    with the dialect's type-matched session-variable expression (`SESSION_CONTEXT` on SQL Server;
 *    `NULLIF(current_setting('mj.*', true), '')` on PostgreSQL — emitting text comparison when
 *    comparing a UUID token against a known text column like `LinkedEntityRecordID`).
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
        /** When true, preserves `{{UserID}}` / `{{IsAnonymous}}` / other stamped tokens untouched while still qualifying outer columns and base views. */
        readonly PreserveTokens?: boolean;
    }
): RLSFilterNativeRewriteResult {
    const trimmed = filterText.trim();
    const profile = RLS_PLATFORM_PROFILES[platform];
    const dialect = profile.Dialect;
    const defaultSchema = entity?.SchemaName ?? catalog?.DefaultSchema ?? '__mj';
    const targetTableName = entity?.BaseTable ?? '__mj_rls_synthetic_entity__';
    const quotedTarget = quoteQualified(defaultSchema, targetTableName, platform);
    const prefix = `SELECT 1 FROM ${quotedTarget} AS ${quoteIdent(SYNTHETIC_TARGET_ALIAS, platform)} WHERE (`;

    const { Substituted, TokenSpans } = buildSpanTrackedPlaceholderSQL(trimmed, profile.IdentifierOpenQuotes);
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
    let allColRefs: readonly ColumnReference[] = [];

    if (doc.IsComplete) {
        allColRefs = doc.ColumnReferences().Value.filter(
            ref => ref.Span.Start >= filterStartOffset && ref.Span.End <= filterEndOffset
        );

        // 1. Rewrite eligible base-view references to base tables AND schema-qualify unqualified
        //    tables / schema-bound views (required for SQL Server WITH SCHEMABINDING two-part names).
        if (!options?.PreserveViews) {
            const tableRefs = doc.TableReferences().Value.filter(
                ref => ref.Span.Start >= filterStartOffset && ref.Span.End <= filterEndOffset && ref.Kind === 'Table'
            );
            for (const ref of tableRefs) {
                const parts = ref.Name.Parts.map(p => p.Value);
                if (parts.length >= 3) continue;
                const objectName = parts[parts.length - 1] ?? '';
                const schemaName = ref.Schema ?? (parts.length >= 2 ? parts[parts.length - 2] : null);
                const viewEntity = lookupEntityByView(catalogIndex, schemaName, defaultSchema, objectName);
                if (viewEntity) {
                    if (findViewOnlyColumnsForSource(allColRefs, ref, viewEntity, catalogIndex, defaultSchema).length > 0) continue;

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
                    continue;
                }

                // B4.3: Schema-qualify unqualified physical table or schema-bound helper view
                // references so SQL Server SCHEMABINDING inline TVFs always receive two-part names.
                if (schemaName === null) {
                    const tableEntity = lookupEntityByTable(catalogIndex, null, defaultSchema, objectName);
                    if (tableEntity) {
                        edits.push({
                            Start: ref.Name.Span.Start - filterStartOffset,
                            End: ref.Name.Span.End - filterStartOffset,
                            Replacement: quoteQualified(tableEntity.SchemaName, tableEntity.BaseTable, platform),
                        });
                        continue;
                    }
                    const sbView = lookupSchemaBoundView(catalogIndex, null, defaultSchema, objectName, platform);
                    if (sbView) {
                        edits.push({
                            Start: ref.Name.Span.Start - filterStartOffset,
                            End: ref.Name.Span.End - filterStartOffset,
                            Replacement: quoteQualified(sbView.SchemaName, sbView.ViewName, platform),
                        });
                    }
                }
            }
        }

        // 2. Rewrite outer target entity columns if requested (e.g. SQL Server inline TVF parameters `@Col`).
        const outerReplacements = options?.OuterColumnReplacements;
        const replacedColSpans: Array<{ readonly Start: number; readonly End: number }> = [];
        if (outerReplacements && Object.keys(outerReplacements).length > 0) {
            for (const colRef of allColRefs) {
                if (!isColumnBoundToOuterTarget(colRef, entity, catalogIndex, defaultSchema, platform)) continue;
                const replacement = outerReplacements[colRef.Column.Value.toLowerCase()];
                if (!replacement) continue;
                const start = colRef.Span.Start - filterStartOffset;
                const end = colRef.Span.End - filterStartOffset;
                edits.push({
                    Start: start,
                    End: end,
                    Replacement: replacement,
                });
                replacedColSpans.push({ Start: start, End: end });
            }
        }

        // 2b. On dialects that fold unquoted identifiers to lowercase (e.g., PostgreSQL),
        //     unquoted uppercase or mixed-case column identifiers (such as `ID`, `AgentSessionID`,
        //     `ConversationID`, `UserID`, `ExternalID`, or `s.ID` in filters authored without a
        //     dialect PlatformVariant) fold to lowercase and fail native CREATE POLICY DDL with
        //     `column "id" does not exist`. Quote unquoted mixed-case column references
        //     deterministically using the parsed AST spans and the dialect's lexical rules.
        if (dialect.Lexical.UnquotedIdentifierCase === 'lower') {
            for (const colRef of allColRefs) {
                const colStart = colRef.Column.Span.Start - filterStartOffset;
                const colEnd = colRef.Column.Span.End - filterStartOffset;
                if (colStart < 0 || colEnd > Substituted.length || colEnd <= colStart) continue;
                if (replacedColSpans.some(span => colStart < span.End && colEnd > span.Start)) continue;
                const rawToken = Substituted.slice(colStart, colEnd);
                if (!rawToken.startsWith('"') && /[A-Z]/.test(colRef.Column.Value)) {
                    edits.push({
                        Start: colStart,
                        End: colEnd,
                        Replacement: quoteIdent(colRef.Column.Value, platform),
                    });
                }
            }
        }
    }

    // 3. Rewrite all standalone stamped tokens (`'{{Token}}'` or bare `{{Token}}`), matching the
    //    compared column's physical type when known (e.g. text column = '{{UserID}}' uses text expr).
    const tokenContexts = analyzeTokenComparisonContexts(
        Substituted,
        TokenSpans,
        allColRefs,
        filterStartOffset,
        entity,
        catalogIndex,
        defaultSchema,
        profile
    );
    const contextBySpan = new Map<TrackedTokenSpan, TokenComparisonContext>();
    for (const ctx of tokenContexts) {
        contextBySpan.set(ctx.Span, ctx);
    }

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
        if (!mapping || options?.PreserveTokens) {
            if (!mapping && !unmappedTokens.includes(span.Token)) {
                unmappedTokens.push(span.Token);
            }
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
        const ctx = contextBySpan.get(span);
        const effectiveValueKind: 'uuid' | 'text' | 'csv' =
            mapping.ValueKind === 'uuid' && ctx?.EffectiveValueKind === 'text'
                ? 'text'
                : mapping.ValueKind;
        edits.push({
            Start: span.SubstitutedStart,
            End: span.SubstitutedEnd,
            Replacement: buildSessionKeyExpression(mapping.SessionKey, effectiveValueKind, platform),
        });
    }

    const resultSQL = applySpanEdits(Substituted, edits);

    return {
        SQL: resultSQL,
        RewrittenViews: rewrittenViews,
        ReplacedTokens: replacedTokens,
        UnmappedTokens: unmappedTokens,
    };
}

/**
 * Rewrites ONLY table-qualified outer-entity or IS-A parent column references
 * (e.g., `[Conversation].[LinkedRecordUUID]` -> `[vwComments].[LinkedRecordUUID]` or
 * `[newrow].[LinkedRecordUUID]`) inside an already-marked-up or parameterized RLS predicate
 * so queries selecting from a `BaseView`, `AlternateBaseView`, `Materialized` view, or
 * synthetic `(SELECT ...) AS newrow` bind every outer-qualified column cleanly while keeping
 * outer qualification intact (preserving inner-subquery anti-shadowing) and leaving
 * unqualified columns and inner-table column bindings untouched.
 */
export function RewriteOuterQualifiedColumnsForRelation(
    filterSQL: string,
    platform: RLSFilterPlatform,
    entity: RLSFilterEntitySchema | null,
    options: RewriteOuterQualifiedColumnsOptions
): string {
    const targetName = options.TargetRelationName.trim();
    if (!filterSQL || !entity || targetName.length === 0 || !filterSQL.includes('.')) {
        return filterSQL;
    }
    const candidates = collectOuterQualifierCandidates(entity);
    if (candidates.length === 0) {
        return filterSQL;
    }
    const lowerSQL = filterSQL.toLowerCase();
    if (!candidates.some(candidate => lowerSQL.includes(candidate))) {
        return filterSQL;
    }

    const defaultSchema = entity.SchemaName ?? '__mj';
    const targetSchema = options.TargetSchemaName?.trim() || defaultSchema;
    const profile = RLS_PLATFORM_PROFILES[platform];
    const prefix = `SELECT 1 FROM ${quoteQualified(targetSchema, targetName, platform)} AS ${quoteIdent(SYNTHETIC_TARGET_ALIAS, platform)} WHERE (`;
    const filterStartOffset = prefix.length;
    const filterEndOffset = prefix.length + filterSQL.length;
    const doc = SqlDocument.Parse(`${prefix}${filterSQL})`, profile.Dialect);
    if (!doc.IsComplete) {
        return filterSQL;
    }

    const catalogIndex = buildCatalogIndex(null, entity);
    const quoteFn = options.QuoteIdent ?? ((name: string) => quoteIdent(name, platform));
    const targetLower = targetName.toLowerCase();
    const edits: Array<{ Start: number; End: number; Replacement: string }> = [];

    for (const colRef of doc.ColumnReferences().Value) {
        if (colRef.Span.Start < filterStartOffset || colRef.Span.End > filterEndOffset) continue;
        if (colRef.Qualifier.length === 0) continue;
        if (!isColumnBoundToOuterTarget(colRef, entity, catalogIndex, defaultSchema, platform)) continue;
        const lastQual = colRef.Qualifier[colRef.Qualifier.length - 1].Value.toLowerCase();
        if (colRef.Qualifier.length === 1 && lastQual === targetLower) continue;
        edits.push({
            Start: colRef.Span.Start - filterStartOffset,
            End: colRef.Span.End - filterStartOffset,
            Replacement: `${quoteFn(targetName)}.${quoteFn(colRef.Column.Value)}`,
        });
    }

    return edits.length > 0 ? applySpanEdits(filterSQL, edits) : filterSQL;
}

function collectOuterQualifierCandidates(entity: RLSFilterEntitySchema): string[] {
    const set = new Set<string>();
    const add = (name: string | undefined): void => {
        const trimmed = (name ?? '').trim().toLowerCase();
        if (trimmed.length > 0) set.add(trimmed);
    };
    add(entity.BaseTable);
    add(entity.BaseView);
    for (const parent of entity.ParentChain ?? []) {
        add(parent.BaseTable);
    }
    return [...set];
}

function applySpanEdits(
    sourceSQL: string,
    edits: ReadonlyArray<{ readonly Start: number; readonly End: number; readonly Replacement: string }>
): string {
    const sorted = [...edits].sort((a, b) => b.Start - a.Start);
    let resultSQL = sourceSQL;
    let lastStart = Number.POSITIVE_INFINITY;
    for (const edit of sorted) {
        if (edit.End > lastStart) {
            continue;
        }
        resultSQL = resultSQL.slice(0, edit.Start) + edit.Replacement + resultSQL.slice(edit.End);
        lastStart = edit.Start;
    }
    return resultSQL;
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
    /** Maps bare lowercased view name -> unique entity, or `null` when ambiguous across schemas. */
    readonly ByUnqualifiedView: Map<string, RLSFilterEntitySchema | null>;
    readonly ByQualifiedTable: Map<string, RLSFilterEntitySchema>;
    /** Maps bare lowercased table name -> unique entity, or `null` when ambiguous across schemas. */
    readonly ByUnqualifiedTable: Map<string, RLSFilterEntitySchema | null>;
    readonly ByQualifiedSchemaBoundView: Map<string, RLSFilterKnownView>;
    readonly ByUnqualifiedSchemaBoundView: Map<string, RLSFilterKnownView | null>;
}

function buildCatalogIndex(
    catalog: RLSFilterCatalog | null,
    targetEntity: RLSFilterEntitySchema | null
): CatalogIndex {
    const byQualifiedView = new Map<string, RLSFilterEntitySchema>();
    const byUnqualifiedView = new Map<string, RLSFilterEntitySchema | null>();
    const byQualifiedTable = new Map<string, RLSFilterEntitySchema>();
    const byUnqualifiedTable = new Map<string, RLSFilterEntitySchema | null>();
    const byQualifiedSchemaBoundView = new Map<string, RLSFilterKnownView>();
    const byUnqualifiedSchemaBoundView = new Map<string, RLSFilterKnownView | null>();

    const allEntities: RLSFilterEntitySchema[] = [...(catalog?.Entities ?? [])];
    if (targetEntity && !allEntities.some(e => e.EntityName.toLowerCase() === targetEntity.EntityName.toLowerCase())) {
        allEntities.push(targetEntity);
    }

    for (const e of allEntities) {
        // Virtual entities have no physical base table — never register them as physical tables or
        // view->base-table rewrite targets in the catalog index.
        if (e.IsVirtualEntity) {
            continue;
        }
        const schema = e.SchemaName.toLowerCase();
        if (e.BaseView) {
            const view = e.BaseView.toLowerCase();
            byQualifiedView.set(`${schema}.${view}`, e);
            const existing = byUnqualifiedView.get(view);
            if (existing === undefined) {
                byUnqualifiedView.set(view, e);
            } else if (existing !== e && existing?.EntityName.toLowerCase() !== e.EntityName.toLowerCase()) {
                byUnqualifiedView.set(view, null); // ambiguous across schemas
            }
        }
        if (e.BaseTable) {
            const table = e.BaseTable.toLowerCase();
            byQualifiedTable.set(`${schema}.${table}`, e);
            const existing = byUnqualifiedTable.get(table);
            if (existing === undefined) {
                byUnqualifiedTable.set(table, e);
            } else if (existing !== e && existing?.EntityName.toLowerCase() !== e.EntityName.toLowerCase()) {
                byUnqualifiedTable.set(table, null); // ambiguous across schemas
            }
        }
    }

    for (const v of catalog?.SchemaBoundViews ?? []) {
        const schema = v.SchemaName.toLowerCase();
        const view = v.ViewName.toLowerCase();
        byQualifiedSchemaBoundView.set(`${schema}.${view}`, v);
        const existing = byUnqualifiedSchemaBoundView.get(view);
        if (existing === undefined) {
            byUnqualifiedSchemaBoundView.set(view, v);
        } else if (existing !== v) {
            byUnqualifiedSchemaBoundView.set(view, null);
        }
    }

    return {
        ByQualifiedView: byQualifiedView,
        ByUnqualifiedView: byUnqualifiedView,
        ByQualifiedTable: byQualifiedTable,
        ByUnqualifiedTable: byUnqualifiedTable,
        ByQualifiedSchemaBoundView: byQualifiedSchemaBoundView,
        ByUnqualifiedSchemaBoundView: byUnqualifiedSchemaBoundView,
    };
}

/**
 * Strict catalog lookup for views (B4.3 / B4.4):
 * - Explicit schema (`crm.vwUsers`) matches ONLY that exact schema.
 * - Unqualified name (`vwUsers`) matches ONLY the target entity's own schema (`defaultSchema`)
 *   so an unqualified name never silently resolves across schemas.
 */
function lookupEntityByView(
    index: CatalogIndex,
    explicitSchema: string | null,
    defaultSchema: string,
    viewName: string
): RLSFilterEntitySchema | null {
    const lowerName = viewName.toLowerCase();
    const targetSchema = (explicitSchema ?? defaultSchema).toLowerCase();
    return index.ByQualifiedView.get(`${targetSchema}.${lowerName}`) ?? null;
}

/**
 * Strict catalog lookup for base tables (B4.3 / B4.4):
 * - Explicit schema matches ONLY that exact schema.
 * - Unqualified name matches ONLY the target entity's own schema (`defaultSchema`) — never
 *   another schema in the catalog (e.g. unqualified `Person` from `__mj` never resolves to
 *   `__mj_BizAppsCommon.Person`).
 */
function lookupEntityByTable(
    index: CatalogIndex,
    explicitSchema: string | null,
    defaultSchema: string,
    tableName: string
): RLSFilterEntitySchema | null {
    const lowerName = tableName.toLowerCase();
    const targetSchema = (explicitSchema ?? defaultSchema).toLowerCase();
    return index.ByQualifiedTable.get(`${targetSchema}.${lowerName}`) ?? null;
}

function lookupSchemaBoundView(
    index: CatalogIndex,
    explicitSchema: string | null,
    defaultSchema: string,
    viewName: string,
    platform: RLSFilterPlatform
): RLSFilterKnownView | null {
    const lowerName = viewName.toLowerCase();
    const targetSchema = (explicitSchema ?? defaultSchema).toLowerCase();
    const hit = index.ByQualifiedSchemaBoundView.get(`${targetSchema}.${lowerName}`) ?? null;
    if (!hit) {
        return null;
    }
    if (hit.Platforms && !hit.Platforms.includes(platform)) {
        return null;
    }
    return hit;
}

function isReferenceToEntity(schema: string, objectName: string, entity: RLSFilterEntitySchema): boolean {
    if (schema.toLowerCase() !== entity.SchemaName.toLowerCase()) {
        return false;
    }
    const lower = objectName.toLowerCase();
    return lower === entity.BaseTable.toLowerCase() || lower === entity.BaseView.toLowerCase();
}

function findNonBuiltinFunctionCalls(
    sql: string,
    profile: RLSPlatformProfile,
    alreadyCheckedTVFs: ReadonlySet<string>
): Array<{ Schema: string | null; Name: string }> {
    const tokens = SignificantTokens(LexSQL(sql, profile.Dialect));
    const found: Array<{ Schema: string | null; Name: string }> = [];
    const seen = new Set<string>();

    const unquoteToken = (text: string): string => {
        if (text.length >= 2) {
            if (text.startsWith('[') && text.endsWith(']')) {
                return text.slice(1, -1).replace(/\]\]/g, ']');
            }
            if (text.startsWith('"') && text.endsWith('"')) {
                return text.slice(1, -1).replace(/""/g, '"');
            }
        }
        return text;
    };

    for (let i = 0; i < tokens.length - 1; i++) {
        const tok = tokens[i];
        const next = tokens[i + 1];
        if (next.Kind !== 'open') {
            continue;
        }
        if (tok.Kind !== 'word' && tok.Kind !== 'identifier') {
            continue;
        }
        const rawName = tok.Kind === 'identifier' ? unquoteToken(tok.Text) : tok.Text;
        const lowerName = rawName.toLowerCase();
        const prevIsDot = i >= 2 && tokens[i - 1].Kind === 'dot';
        const schemaTok = prevIsDot ? tokens[i - 2] : null;
        const schema = schemaTok && (schemaTok.Kind === 'word' || schemaTok.Kind === 'identifier')
            ? (schemaTok.Kind === 'identifier' ? unquoteToken(schemaTok.Text) : schemaTok.Text)
            : null;

        if (!schema && SQL_NON_FUNCTION_KEYWORDS.has(lowerName)) {
            continue;
        }
        if (!schema && (profile.SafeBuiltinScalarFunctions.has(lowerName) || profile.SafeBuiltinTVFs.has(lowerName))) {
            continue;
        }
        if (!schema && alreadyCheckedTVFs.has(lowerName)) {
            continue;
        }
        const key = `${(schema ?? '').toLowerCase()}.${lowerName}`;
        if (!seen.has(key)) {
            seen.add(key);
            found.push({ Schema: schema, Name: rawName });
        }
    }
    return found;
}

interface MultiSourceColumnResolution {
    readonly Kind: 'InnerBase' | 'InnerViewOnly' | 'OuterBase' | 'OuterParent' | 'OuterViewOnly' | 'Ambiguous';
    readonly InnerTable?: { SchemaName: string; TableName: string };
    readonly ViewName?: string;
}

function resolveUnqualifiedMultiSourceColumn(
    colRef: ColumnReference,
    entity: RLSFilterEntitySchema | null,
    catalogIndex: CatalogIndex,
    defaultSchema: string,
    platform: RLSFilterPlatform
): MultiSourceColumnResolution {
    const colLower = colRef.Column.Value.toLowerCase();
    const sources = colRef.Scope?.Sources ?? [];
    let innerBaseTable: { SchemaName: string; TableName: string } | undefined;
    let innerBaseMatchCount = 0;
    let innerViewOnlySource: string | undefined;
    let hasUnknownSource = false;

    for (const src of sources) {
        if (src.Kind !== 'Table' || src.Source.Kind !== 'Table') {
            hasUnknownSource = true;
            continue;
        }
        const parts = src.Source.Name.Parts.map(p => p.Value);
        const objName = parts[parts.length - 1] ?? '';
        const explicitSchema = parts.length >= 2 ? parts[parts.length - 2] : null;
        const viewEnt = lookupEntityByView(catalogIndex, explicitSchema, defaultSchema, objName);
        const tableEnt = viewEnt ? null : lookupEntityByTable(catalogIndex, explicitSchema, defaultSchema, objName);
        const resolved = viewEnt ?? tableEnt;
        if (resolved) {
            const inBase = resolved.BaseTableColumns.some(c => c.toLowerCase() === colLower);
            const inViewOnly = viewEnt !== null && resolved.ViewOnlyColumns.some(c => c.toLowerCase() === colLower) && !inBase;
            if (inBase) {
                innerBaseMatchCount++;
                innerBaseTable = { SchemaName: resolved.SchemaName, TableName: resolved.BaseTable };
            } else if (inViewOnly) {
                innerViewOnlySource = formatObjName(explicitSchema, objName);
            }
            continue;
        }
        // Verified schema-bound helper views (e.g. vwUserEffectivePrincipals) are registered with explicit
        // ColumnTypes in SchemaBoundViews — check them so correlated outer columns don't trip hasUnknownSource.
        const sbv = lookupSchemaBoundView(catalogIndex, explicitSchema, defaultSchema, objName, platform);
        if (sbv && sbv.ColumnTypes) {
            if (Object.prototype.hasOwnProperty.call(sbv.ColumnTypes, colLower)) {
                innerBaseMatchCount++;
            }
            continue;
        }
        hasUnknownSource = true;
    }

    if (innerViewOnlySource && innerBaseMatchCount === 0) {
        return { Kind: 'InnerViewOnly', ViewName: innerViewOnlySource };
    }
    if (innerBaseMatchCount > 0 && !innerViewOnlySource) {
        return { Kind: 'InnerBase', InnerTable: innerBaseTable };
    }

    // No inner source owns this column -> check if it is a correlated reference to the outer entity.
    if (entity && !hasUnknownSource) {
        if (entity.BaseTableColumns.some(c => c.toLowerCase() === colLower)) {
            return { Kind: 'OuterBase' };
        }
        for (const parent of entity.ParentChain ?? []) {
            if (parent.BaseTableColumns.some(c => c.toLowerCase() === colLower)) {
                return { Kind: 'OuterParent' };
            }
        }
        if (entity.ViewOnlyColumns.some(c => c.toLowerCase() === colLower)) {
            return { Kind: 'OuterViewOnly' };
        }
    } else if (entity && entity.ViewOnlyColumns.some(c => c.toLowerCase() === colLower)) {
        // Conservative fail-closed: could be reading outer entity's view-only column.
        return { Kind: 'OuterViewOnly' };
    }

    return { Kind: 'Ambiguous' };
}

function isColumnBoundToOuterTarget(
    colRef: ColumnReference,
    entity: RLSFilterEntitySchema | null,
    catalogIndex: CatalogIndex,
    defaultSchema: string,
    platform: RLSFilterPlatform
): boolean {
    if (colRef.Binding) {
        if ((colRef.Binding.Source.Name ?? '').toLowerCase() === SYNTHETIC_TARGET_ALIAS.toLowerCase()) {
            return true;
        }
        // Catalog-aware correlated subquery check for single-source subqueries.
        if (
            entity !== null &&
            colRef.Binding.Via === 'OnlySource' &&
            colRef.Qualifier.length === 0 &&
            colRef.Binding.Source.Kind === 'Table' &&
            colRef.Binding.Source.Source.Kind === 'Table'
        ) {
            const parts = colRef.Binding.Source.Source.Name.Parts.map(p => p.Value);
            const innerObj = parts[parts.length - 1];
            const explicitSchema = parts.length >= 2 ? parts[parts.length - 2] : null;
            const innerEntity =
                lookupEntityByTable(catalogIndex, explicitSchema, defaultSchema, innerObj) ??
                lookupEntityByView(catalogIndex, explicitSchema, defaultSchema, innerObj);
            if (innerEntity) {
                const colLower = colRef.Column.Value.toLowerCase();
                const innerHasCol =
                    innerEntity.BaseTableColumns.some(c => c.toLowerCase() === colLower) ||
                    innerEntity.ViewOnlyColumns.some(c => c.toLowerCase() === colLower);
                if (!innerHasCol && entityHasColumn(entity, colLower)) {
                    return true;
                }
            } else {
                const sbv = lookupSchemaBoundView(catalogIndex, explicitSchema, defaultSchema, innerObj, platform);
                if (sbv && sbv.ColumnTypes) {
                    const colLower = colRef.Column.Value.toLowerCase();
                    if (!Object.prototype.hasOwnProperty.call(sbv.ColumnTypes, colLower) && entityHasColumn(entity, colLower)) {
                        return true;
                    }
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
        if (entity !== null) {
            const colLower = colRef.Column.Value.toLowerCase();
            const qualSchemaLower =
                colRef.Qualifier.length >= 2
                    ? colRef.Qualifier[colRef.Qualifier.length - 2].Value.toLowerCase()
                    : null;
            const baseTableLower = (entity.BaseTable ?? '').trim().toLowerCase();
            const baseViewLower = (entity.BaseView ?? '').trim().toLowerCase();
            const entitySchemaLower = (entity.SchemaName ?? '').trim().toLowerCase();
            const matchesSelf =
                ((baseTableLower.length > 0 && lastQual === baseTableLower) ||
                    (baseViewLower.length > 0 && lastQual === baseViewLower)) &&
                (qualSchemaLower === null || qualSchemaLower === entitySchemaLower);
            const matchesParent =
                !matchesSelf &&
                (entity.ParentChain ?? []).some(parent => {
                    const parentTableLower = (parent.BaseTable ?? '').trim().toLowerCase();
                    const parentSchemaLower = (parent.SchemaName ?? '').trim().toLowerCase();
                    return (
                        parentTableLower.length > 0 &&
                        lastQual === parentTableLower &&
                        (qualSchemaLower === null || qualSchemaLower === parentSchemaLower) &&
                        parent.BaseTableColumns.some(c => c.toLowerCase() === colLower)
                    );
                });
            if (matchesSelf || matchesParent) {
                const shadowedByInner = Boolean(
                    colRef.Scope?.Sources.some(s => (s.Name ?? '').toLowerCase() === lastQual)
                );
                if (!shadowedByInner) {
                    return true;
                }
            }
        }
        return false;
    }

    // Unqualified column in multi-source subquery correlated to outer entity (for rewriter).
    if (colRef.Scope && colRef.Scope.Parent !== null && colRef.Scope.Sources.length > 1) {
        const res = resolveUnqualifiedMultiSourceColumn(colRef, entity, catalogIndex, defaultSchema, platform);
        return res.Kind === 'OuterBase' || res.Kind === 'OuterParent' || res.Kind === 'OuterViewOnly';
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
    viewEntity: RLSFilterEntitySchema,
    catalogIndex: CatalogIndex,
    defaultSchema: string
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

        // Also check unqualified columns in the SAME multi-source scope as `tableRef`!
        const matchesUnqualifiedInMultiSourceScope =
            !boundSource &&
            colRef.Qualifier.length === 0 &&
            colRef.Scope !== null &&
            colRef.Scope.Sources.some(s => s.Source === tableRef.Source);

        if (!matchesThisSource && !matchesByQualifier && !matchesUnqualifiedInMultiSourceScope) {
            continue;
        }
        const colLower = colRef.Column.Value.toLowerCase();
        if (!viewOnlyCols.has(colLower) || baseCols.has(colLower)) {
            continue;
        }
        if (matchesUnqualifiedInMultiSourceScope && colRef.Scope) {
            // Only skip if a sibling source in the same scope provably owns this column on its base table.
            const ownedBySiblingBase = colRef.Scope.Sources.some(s => {
                if (s.Source === tableRef.Source || s.Kind !== 'Table' || s.Source.Kind !== 'Table') {
                    return false;
                }
                const parts = s.Source.Name.Parts.map(p => p.Value);
                const obj = parts[parts.length - 1] ?? '';
                const expSchema = parts.length >= 2 ? parts[parts.length - 2] : null;
                const ent =
                    lookupEntityByView(catalogIndex, expSchema, defaultSchema, obj) ??
                    lookupEntityByTable(catalogIndex, expSchema, defaultSchema, obj);
                return ent ? ent.BaseTableColumns.some(c => c.toLowerCase() === colLower) : false;
            });
            if (ownedBySiblingBase) {
                continue;
            }
        }
        if (!hit.includes(colRef.Column.Value)) {
            hit.push(colRef.Column.Value);
        }
    }
    return hit;
}

interface TokenComparisonContext {
    readonly Span: TrackedTokenSpan;
    readonly EffectiveValueKind: 'uuid' | 'text' | 'csv';
    readonly InvalidCsvUsage: boolean;
    readonly ComparedColumn?: string;
    readonly IncompatibleColumnType?: RLSFilterColumnValueKind;
    readonly UnverifiedTokenType?: boolean;
}

const TEXT_RETURNING_SCALAR_FUNCTIONS = new Set([
    'lower', 'upper', 'trim', 'ltrim', 'rtrim', 'left', 'right', 'substring', 'substr', 'concat', 'replace',
]);
const CSV_SPLIT_FUNCTIONS = new Set([
    'string_split', 'string_to_array', 'regexp_split_to_table', 'string_to_table',
]);
const IS_ANONYMOUS_LITERAL_PATTERN = /^(?:[Nn])?'(?:0|1)'$/;
const IS_ANONYMOUS_LHS_PREV_KEYWORDS = new Set([
    'AND', 'OR', 'NOT', 'WHERE', 'ON', 'HAVING', 'WHEN', 'THEN', 'ELSE', 'CASE',
]);
const IS_ANONYMOUS_RHS_NEXT_KEYWORDS = new Set([
    'AND', 'OR', 'THEN', 'ELSE', 'END', 'WHEN',
]);

function isValidIsAnonymousLiteralBoundary(
    adjacent: { Kind: string; Text: string } | undefined,
    side: 'lhs' | 'rhs'
): boolean {
    if (!adjacent || adjacent.Kind === 'comma' || adjacent.Kind === 'semicolon') {
        return true;
    }
    if (side === 'lhs') {
        if (adjacent.Kind === 'open') {
            return true;
        }
        return adjacent.Kind === 'word' && IS_ANONYMOUS_LHS_PREV_KEYWORDS.has(adjacent.Text.toUpperCase());
    }
    if (adjacent.Kind === 'close') {
        return true;
    }
    return adjacent.Kind === 'word' && IS_ANONYMOUS_RHS_NEXT_KEYWORDS.has(adjacent.Text.toUpperCase());
}

function resolveIsAnonymousLiteralType(
    tokens: ReadonlyArray<{ Kind: string; Text: string }>,
    literalIdx: number,
    side: 'lhs' | 'rhs'
): { Kind: RLSFilterColumnValueKind | null; Label?: string } {
    const token = tokens[literalIdx];
    if (token?.Kind !== 'string' || !IS_ANONYMOUS_LITERAL_PATTERN.test(token.Text)) {
        return { Kind: null };
    }
    const adjacent = side === 'lhs' ? tokens[literalIdx - 1] : tokens[literalIdx + 1];
    if (!isValidIsAnonymousLiteralBoundary(adjacent, side)) {
        return { Kind: null };
    }
    return { Kind: 'text', Label: token.Text };
}

function mapSqlTypeNameToValueKind(typeName: string): RLSFilterColumnValueKind | null {
    const t = typeName.toLowerCase();
    if (t === 'uniqueidentifier' || t === 'uuid') return 'uuid';
    if (t === 'nvarchar' || t === 'varchar' || t === 'nchar' || t === 'char' || t === 'text' || t === 'character') return 'text';
    if (t === 'int' || t === 'bigint' || t === 'smallint' || t === 'tinyint' || t === 'numeric' || t === 'decimal' || t === 'float' || t === 'real' || t === 'money' || t === 'integer') return 'numeric';
    if (t === 'bit' || t === 'boolean' || t === 'bool') return 'boolean';
    if (t.includes('date') || t.includes('time')) return 'datetime';
    return null;
}

/**
 * Inspects each stamped token's surrounding comparison context in `substitutedSQL` to enforce
 * B4.6 strictly:
 * 1. CSV tokens (`{{RoleIDs}}`) are valid ONLY inside safe split TVFs (`STRING_SPLIT` / `string_to_array`).
 * 2. Every scalar token MUST pair with a column or typed expression of known, compatible type
 *    (handling `=`, `<>`, `!=`, multi-element `IN (...)`, `'{{Token}}' IN (SELECT col ...)`,
 *    `LOWER(col) = '{{Token}}'`, `TRY_CAST('{{Token}}' AS ...)`, and PG `= ANY(ARRAY[...])`).
 *    Any unpaired token, unknown column type, or incompatible type (including text token vs uuid
 *    column such as `ResourceID = '{{ScopeResourceID}}'`) elevates to `'Application'`.
 */
function analyzeTokenComparisonContexts(
    substitutedSQL: string,
    tokenSpans: readonly TrackedTokenSpan[],
    allColRefs: readonly ColumnReference[],
    filterStartOffset: number,
    entity: RLSFilterEntitySchema | null,
    catalogIndex: CatalogIndex,
    defaultSchema: string,
    profile: RLSPlatformProfile
): TokenComparisonContext[] {
    if (tokenSpans.length === 0) {
        return [];
    }
    const tokens = SignificantTokens(LexSQL(substitutedSQL, profile.Dialect));
    const results: TokenComparisonContext[] = [];

    const findMatchingOpenParen = (closeIdx: number): number => {
        let depth = 0;
        for (let k = closeIdx; k >= 0; k--) {
            if (tokens[k].Kind === 'close') depth++;
            else if (tokens[k].Kind === 'open') {
                depth--;
                if (depth === 0) return k;
            }
        }
        return -1;
    };

    const findMatchingCloseParen = (openIdx: number): number => {
        let depth = 0;
        for (let k = openIdx; k < tokens.length; k++) {
            if (tokens[k].Kind === 'open') depth++;
            else if (tokens[k].Kind === 'close') {
                depth--;
                if (depth === 0) return k;
            }
        }
        return -1;
    };

    const findEnclosingOpenParen = (idx: number): number => {
        let depth = 0;
        for (let k = idx - 1; k >= 0; k--) {
            if (tokens[k].Kind === 'close') depth++;
            else if (tokens[k].Kind === 'open') {
                if (depth === 0) return k;
                depth--;
            }
        }
        return -1;
    };

    const resolveCastTargetType = (openIdx: number, closeIdx: number): RLSFilterColumnValueKind | null => {
        // CAST(expr AS TypeName[(...)]) / TRY_CAST(expr AS TypeName[(...)])
        let depth = 0;
        for (let k = openIdx + 1; k < closeIdx; k++) {
            if (tokens[k].Kind === 'open') depth++;
            else if (tokens[k].Kind === 'close') depth--;
            else if (depth === 0 && tokens[k].Kind === 'word' && tokens[k].Text.toUpperCase() === 'AS') {
                const typeTok = tokens[k + 1];
                if (typeTok && typeTok.Kind === 'word') {
                    return mapSqlTypeNameToValueKind(typeTok.Text);
                }
            }
        }
        return null;
    };

    const resolveLhsExpressionType = (endIdx: number): { Kind: RLSFilterColumnValueKind | null; Label?: string } => {
        if (endIdx < 0) return { Kind: null };
        const endTok = tokens[endIdx];
        // Handle PostgreSQL cast suffix `expr::type`
        if (endTok.Kind === 'word' && endIdx >= 2 && tokens[endIdx - 1]?.Text === '::') {
            return { Kind: mapSqlTypeNameToValueKind(endTok.Text), Label: `::${endTok.Text}` };
        }
        // Handle function-wrapped expression ending with `)`: e.g. `LOWER(col)`, `LTRIM(RTRIM(col))`, `CAST(col AS NVARCHAR)`
        if (endTok.Kind === 'close') {
            const openIdx = findMatchingOpenParen(endIdx);
            if (openIdx >= 1 && tokens[openIdx - 1]?.Kind === 'word') {
                const fnLower = tokens[openIdx - 1].Text.toLowerCase();
                if (TEXT_RETURNING_SCALAR_FUNCTIONS.has(fnLower)) {
                    return { Kind: 'text', Label: `${tokens[openIdx - 1].Text}(...)` };
                }
                if (fnLower === 'cast' || fnLower === 'try_cast') {
                    return { Kind: resolveCastTargetType(openIdx, endIdx), Label: `${tokens[openIdx - 1].Text}(...)` };
                }
                if (fnLower === 'convert' || fnLower === 'try_convert') {
                    const firstArg = tokens[openIdx + 1];
                    if (firstArg?.Kind === 'word') {
                        return { Kind: mapSqlTypeNameToValueKind(firstArg.Text), Label: `${tokens[openIdx - 1].Text}(...)` };
                    }
                }
            }
            // Parenthesized expression `(col)` -> unwrap
            if (openIdx >= 0 && openIdx < endIdx - 1) {
                return resolveLhsExpressionType(endIdx - 1);
            }
            return { Kind: null };
        }
        const colRef = findColumnRefEndingAt(allColRefs, filterStartOffset + endTok.End);
        if (colRef) {
            return {
                Kind: resolveColumnValueKind(colRef, entity, catalogIndex, defaultSchema, profile.Platform),
                Label: colRef.Column.Value,
            };
        }
        return { Kind: null };
    };

    const resolveRhsExpressionType = (startIdx: number): { Kind: RLSFilterColumnValueKind | null; Label?: string } => {
        if (startIdx >= tokens.length) return { Kind: null };
        const startTok = tokens[startIdx];
        if (startTok.Kind === 'open') {
            return resolveRhsExpressionType(startIdx + 1);
        }
        if (startTok.Kind === 'word' && tokens[startIdx + 1]?.Kind === 'open') {
            const fnLower = startTok.Text.toLowerCase();
            const closeIdx = findMatchingCloseParen(startIdx + 1);
            if (TEXT_RETURNING_SCALAR_FUNCTIONS.has(fnLower)) {
                return { Kind: 'text', Label: `${startTok.Text}(...)` };
            }
            if ((fnLower === 'cast' || fnLower === 'try_cast') && closeIdx > startIdx) {
                return { Kind: resolveCastTargetType(startIdx + 1, closeIdx), Label: `${startTok.Text}(...)` };
            }
            if ((fnLower === 'convert' || fnLower === 'try_convert') && tokens[startIdx + 2]?.Kind === 'word') {
                return { Kind: mapSqlTypeNameToValueKind(tokens[startIdx + 2].Text), Label: `${startTok.Text}(...)` };
            }
            return { Kind: null };
        }
        const colRef = findColumnRefStartingAt(allColRefs, filterStartOffset + startTok.Start);
        if (colRef) {
            return {
                Kind: resolveColumnValueKind(colRef, entity, catalogIndex, defaultSchema, profile.Platform),
                Label: colRef.Column.Value,
            };
        }
        return { Kind: null };
    };

    const equalityOpLhsEndBefore = (opEndIdx: number): number | null => {
        if (opEndIdx < 0) return null;
        const tEnd = tokens[opEndIdx];
        if (!tEnd) return null;
        if (tEnd.Text === '=') {
            const tPrev = tokens[opEndIdx - 1];
            if (tPrev?.Text === '!' && tPrev.End === tEnd.Start) {
                return opEndIdx - 2;
            }
            return opEndIdx - 1;
        }
        if (tEnd.Text === '>' && tokens[opEndIdx - 1]?.Text === '<' && tokens[opEndIdx - 1].End === tEnd.Start) {
            return opEndIdx - 2;
        }
        if (tEnd.Text === '<>' || tEnd.Text === '!=') {
            return opEndIdx - 1;
        }
        return null;
    };

    const equalityOpRhsStartAfter = (opStartIdx: number): number | null => {
        if (opStartIdx >= tokens.length) return null;
        const tStart = tokens[opStartIdx];
        if (!tStart) return null;
        if (tStart.Text === '=' || tStart.Text === '<>' || tStart.Text === '!=') {
            return opStartIdx + 1;
        }
        const tNext = tokens[opStartIdx + 1];
        if (
            tNext &&
            tStart.End === tNext.Start &&
            ((tStart.Text === '<' && tNext.Text === '>') || (tStart.Text === '!' && tNext.Text === '='))
        ) {
            return opStartIdx + 2;
        }
        return null;
    };

    for (const span of tokenSpans) {
        if (span.EmbeddedInLiteral || span.IsBareToken) {
            continue;
        }
        const mapping = RLS_STAMPED_TOKEN_MAP[span.Token];
        if (!mapping) {
            continue;
        }
        const tokIdx = tokens.findIndex(t => t.Start === span.SubstitutedStart);
        if (tokIdx < 0) {
            results.push({
                Span: span,
                EffectiveValueKind: mapping.ValueKind,
                InvalidCsvUsage: mapping.ValueKind === 'csv',
                UnverifiedTokenType: mapping.ValueKind !== 'csv',
            });
            continue;
        }

        // 1. CSV token ({{RoleIDs}}): valid ONLY as an argument to a safe split TVF.
        if (mapping.ValueKind === 'csv') {
            const encOpen = findEnclosingOpenParen(tokIdx);
            const fnTok = encOpen >= 1 ? tokens[encOpen - 1] : undefined;
            const isInsideSplitFn = Boolean(
                fnTok && fnTok.Kind === 'word' && CSV_SPLIT_FUNCTIONS.has(fnTok.Text.toLowerCase())
            );
            results.push({
                Span: span,
                EffectiveValueKind: 'csv',
                InvalidCsvUsage: !isInsideSplitFn,
            });
            continue;
        }

        // 2. Unwrap any scalar wrappers directly enclosing the token itself:
        //    e.g. `LOWER(LTRIM(RTRIM('{{UserEmail}}')))`, `TRY_CAST('{{UserID}}' AS UNIQUEIDENTIFIER)`,
        //    `NULLIF('{{UserID}}', '')::uuid`, or PostgreSQL `'{{UserID}}'::uuid`.
        let exprStart = tokIdx;
        let exprEnd = tokIdx;
        let wrappedInTextArgFn = false;
        const consumeTrailingPgCast = (): void => {
            while (tokens[exprEnd + 1]?.Text === '::' && tokens[exprEnd + 2]?.Kind === 'word') {
                exprEnd += 2;
            }
        };
        consumeTrailingPgCast();
        while (exprStart >= 2 && tokens[exprStart - 1]?.Kind === 'open') {
            const openIdx = exprStart - 1;
            const closeIdx = findMatchingCloseParen(openIdx);
            if (closeIdx < exprEnd) break;
            const fnTok = tokens[openIdx - 1];
            if (fnTok?.Kind === 'word') {
                const fnLower = fnTok.Text.toLowerCase();
                if (
                    TEXT_RETURNING_SCALAR_FUNCTIONS.has(fnLower) ||
                    fnLower === 'btrim' ||
                    fnLower === 'nullif' ||
                    fnLower === 'coalesce' ||
                    fnLower === 'cast' ||
                    fnLower === 'try_cast' ||
                    fnLower === 'convert' ||
                    fnLower === 'try_convert'
                ) {
                    if (fnLower === 'nullif' || TEXT_RETURNING_SCALAR_FUNCTIONS.has(fnLower) || fnLower === 'btrim') {
                        wrappedInTextArgFn = true;
                    }
                    exprStart = openIdx - 1;
                    exprEnd = closeIdx;
                    consumeTrailingPgCast();
                    continue;
                }
            }
            break;
        }

        // 3. Pair the token expression with its compared column / expression.
        let paired: { Kind: RLSFilterColumnValueKind | null; Label?: string } = { Kind: null };

        const next = tokens[exprEnd + 1];
        const lhsEndIdx = equalityOpLhsEndBefore(exprStart - 1);
        const rhsStartIdx = equalityOpRhsStartAfter(exprEnd + 1);

        if (lhsEndIdx !== null) {
            // `<lhsExpr> =|<>|!= <tokenExpr>`
            paired = resolveLhsExpressionType(lhsEndIdx);
            if (paired.Kind === null && span.Token === 'IsAnonymous') {
                paired = resolveIsAnonymousLiteralType(tokens, lhsEndIdx, 'lhs');
            }
        } else if (rhsStartIdx !== null) {
            // `<tokenExpr> =|<>|!= <rhsExpr>`
            paired = resolveRhsExpressionType(rhsStartIdx);
            if (paired.Kind === null && span.Token === 'IsAnonymous') {
                paired = resolveIsAnonymousLiteralType(tokens, rhsStartIdx, 'rhs');
            }
        } else if (
            next?.Kind === 'word' &&
            (next.Text.toUpperCase() === 'IN' ||
                (next.Text.toUpperCase() === 'NOT' && tokens[exprEnd + 2]?.Kind === 'word' && tokens[exprEnd + 2].Text.toUpperCase() === 'IN'))
        ) {
            // `<tokenExpr> [NOT] IN (SELECT <selectCol> FROM ...)`
            const inIdx = next.Text.toUpperCase() === 'NOT' ? exprEnd + 2 : exprEnd + 1;
            const openIdx = inIdx + 1;
            if (tokens[openIdx]?.Kind === 'open' && tokens[openIdx + 1]?.Kind === 'word' && tokens[openIdx + 1].Text.toUpperCase() === 'SELECT') {
                const selectStart = tokens[openIdx + 1].End;
                let fromStart = substitutedSQL.length;
                for (let k = openIdx + 2; k < tokens.length; k++) {
                    if (tokens[k].Kind === 'word' && tokens[k].Text.toUpperCase() === 'FROM') {
                        fromStart = tokens[k].Start;
                        break;
                    }
                }
                const selectCol = allColRefs.find(
                    c => c.Span.Start >= filterStartOffset + selectStart && c.Span.End <= filterStartOffset + fromStart
                );
                if (selectCol) {
                    paired = {
                        Kind: resolveColumnValueKind(selectCol, entity, catalogIndex, defaultSchema, profile.Platform),
                        Label: selectCol.Column.Value,
                    };
                }
            }
        } else {
            // Check multi-element `<lhsExpr> [NOT] IN (..., <tokenExpr>, ...)`
            const encOpen = findEnclosingOpenParen(exprStart);
            if (encOpen >= 1 && tokens[encOpen - 1]?.Kind === 'word' && tokens[encOpen - 1].Text.toUpperCase() === 'IN') {
                const lhsEnd =
                    encOpen >= 2 && tokens[encOpen - 2]?.Kind === 'word' && tokens[encOpen - 2].Text.toUpperCase() === 'NOT'
                        ? encOpen - 3
                        : encOpen - 2;
                paired = resolveLhsExpressionType(lhsEnd);
            } else if (
                encOpen >= 2 &&
                tokens[encOpen - 1]?.Kind === 'word' &&
                tokens[encOpen - 1].Text.toUpperCase() === 'ANY' &&
                tokens[encOpen - 2]?.Text === '='
            ) {
                // PostgreSQL `<lhsExpr> = ANY(ARRAY[..., <tokenExpr>, ...]::uuid[])`
                paired = resolveLhsExpressionType(encOpen - 3);
            }
        }

        // 4. Strict compatibility rule (B4.6):
        //    A token is Native ONLY when paired with a column/expression of known, compatible type.
        if (paired.Kind === null) {
            results.push({
                Span: span,
                EffectiveValueKind: mapping.ValueKind,
                InvalidCsvUsage: false,
                ComparedColumn: paired.Label,
                UnverifiedTokenType: true,
            });
            continue;
        }

        if (mapping.ValueKind === 'uuid') {
            if (paired.Kind === 'uuid') {
                results.push({
                    Span: span,
                    // If the token sits inside `NULLIF('{{UserID}}', '')::uuid` or `LOWER('{{UserID}}')`,
                    // keep its substituted expression as text so `NULLIF(text, '')` does not clash with `uuid`.
                    EffectiveValueKind: wrappedInTextArgFn ? 'text' : 'uuid',
                    InvalidCsvUsage: false,
                    ComparedColumn: paired.Label,
                });
                continue;
            }
            if (paired.Kind === 'text') {
                results.push({
                    Span: span,
                    EffectiveValueKind: 'text',
                    InvalidCsvUsage: false,
                    ComparedColumn: paired.Label,
                });
                continue;
            }
            results.push({
                Span: span,
                EffectiveValueKind: 'uuid',
                InvalidCsvUsage: false,
                ComparedColumn: paired.Label,
                IncompatibleColumnType: paired.Kind,
            });
            continue;
        }

        // mapping.ValueKind === 'text' (e.g. UserEmail, ScopeResourceID, ScopeResourceType)
        if (paired.Kind === 'text') {
            results.push({
                Span: span,
                EffectiveValueKind: 'text',
                InvalidCsvUsage: false,
                ComparedColumn: paired.Label,
            });
            continue;
        }
        // Comparing a text token to a uuid/numeric/boolean/datetime column (e.g. PG `uuid = text`) is incompatible.
        results.push({
            Span: span,
            EffectiveValueKind: 'text',
            InvalidCsvUsage: false,
            ComparedColumn: paired.Label,
            IncompatibleColumnType: paired.Kind,
        });
    }

    return results;
}

function findColumnRefEndingAt(allColRefs: readonly ColumnReference[], absEnd: number): ColumnReference | null {
    return allColRefs.find(c => c.Span.End === absEnd) ?? null;
}

function findColumnRefStartingAt(allColRefs: readonly ColumnReference[], absStart: number): ColumnReference | null {
    return allColRefs.find(c => c.Span.Start === absStart) ?? null;
}

function resolveColumnValueKind(
    colRef: ColumnReference,
    entity: RLSFilterEntitySchema | null,
    catalogIndex: CatalogIndex,
    defaultSchema: string,
    platform: RLSFilterPlatform
): RLSFilterColumnValueKind | null {
    const colLower = colRef.Column.Value.toLowerCase();
    if (isColumnBoundToOuterTarget(colRef, entity, catalogIndex, defaultSchema, platform) && entity) {
        const direct = entity.ColumnTypes?.[colLower];
        if (direct) return direct;
        for (const parent of entity.ParentChain ?? []) {
            const pType = parent.ColumnTypes?.[colLower];
            if (pType) return pType;
        }
        return null;
    }

    const bound = colRef.Binding?.Source;
    if (bound && bound.Kind === 'Table' && bound.Source.Kind === 'Table') {
        const parts = bound.Source.Name.Parts.map(p => p.Value);
        const obj = parts[parts.length - 1] ?? '';
        const expSchema = parts.length >= 2 ? parts[parts.length - 2] : null;
        const ent =
            lookupEntityByView(catalogIndex, expSchema, defaultSchema, obj) ??
            lookupEntityByTable(catalogIndex, expSchema, defaultSchema, obj);
        if (ent?.ColumnTypes?.[colLower]) {
            return ent.ColumnTypes[colLower];
        }
        const sbv = lookupSchemaBoundView(catalogIndex, expSchema, defaultSchema, obj, platform);
        if (sbv?.ColumnTypes?.[colLower]) {
            return sbv.ColumnTypes[colLower];
        }
    }
    return null;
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
    const explicitSchema = parts.length >= 2 ? parts[parts.length - 2] : null;
    const viewEntity = lookupEntityByView(catalogIndex, explicitSchema, defaultSchema, objName);
    if (viewEntity && !viewEntity.IsVirtualEntity) {
        return { SchemaName: viewEntity.SchemaName, TableName: viewEntity.BaseTable };
    }
    const tableEntity = lookupEntityByTable(catalogIndex, explicitSchema, defaultSchema, objName);
    if (tableEntity && !tableEntity.IsVirtualEntity) {
        return { SchemaName: tableEntity.SchemaName, TableName: tableEntity.BaseTable };
    }
    // Never recommend physical table indexes on helper views (e.g. vwUserHeldAuthorizations)
    // or unknown / virtual views.
    return null;
}

const LOW_SELECTIVITY_INDEX_COLUMNS = new Set<string>([
    'canread',
    'canupdate',
    'candelete',
    'canshare',
    'canview',
    'canrun',
    'canedit',
    'caninstantiate',
    'isactive',
    'isarchived',
    'ispinned',
    'isresolved',
    'inherituphierarchy',
    'propagatestolinked',
    'viahierarchy',
    'maxvisibilitytier',
    '__mj_deletedat',
    'expiresat',
    'startsharingat',
    'endsharingat',
    'depth',
]);

const CORRELATED_LOOKUP_PRIORITY_COLUMNS = new Set<string>([
    'targetlogid',
    'fileid',
    'recorduuid',
    'recordkey',
    'externalid',
    'conversationid',
    'conversationdetailid',
    'artifactid',
    'artifactversionid',
    'userid',
    'owneruserid',
    'entityid',
    'linkedentityid',
    'linkedrecorduuid',
    'delegateentityid',
    'delegaterecorduuid',
    'agentrunid',
    'agentsessionid',
    'agentchannelid',
    'notetakersessionid',
    'transcriptid',
    'collectionid',
    'projectid',
    'graphid',
    'evaluationid',
]);

const EQUALITY_DISCRIMINATOR_COLUMNS = new Set<string>([
    'steptype',
    'principaltype',
    'principalid',
    'status',
    'scope',
    'type',
    'anchortype',
    'inheritancescope',
    'permissionlevel',
    'source',
    'sourcekind',
    'visibilityscope',
]);

function classifyRLSIndexColumnPriority(
    columnName: string,
    highPriorityCols?: ReadonlySet<string>
): number {
    const lower = columnName.toLowerCase();
    if (highPriorityCols?.has(lower)) {
        return 0;
    }
    if (LOW_SELECTIVITY_INDEX_COLUMNS.has(lower) || lower.startsWith('can') || lower.startsWith('is')) {
        return 4;
    }
    if (CORRELATED_LOOKUP_PRIORITY_COLUMNS.has(lower)) {
        return 1;
    }
    if (lower.endsWith('uuid') || lower.endsWith('id') || lower.endsWith('key')) {
        return 2;
    }
    if (EQUALITY_DISCRIMINATOR_COLUMNS.has(lower)) {
        return 3;
    }
    return 3;
}

/**
 * Orders candidate RLS index columns by selectivity and join-lookup priority rather than
 * alphabetically: correlated/projected semi-join keys first, high-selectivity FK/UUID keys next,
 * equality discriminators after, and low-selectivity boolean/flag/soft-delete columns last.
 */
export function OrderRLSIndexColumnsBySelectivity(
    columns: readonly string[],
    highPriorityCols?: ReadonlySet<string>
): string[] {
    return [...columns].sort((a, b) => {
        const pa = classifyRLSIndexColumnPriority(a, highPriorityCols);
        const pb = classifyRLSIndexColumnPriority(b, highPriorityCols);
        if (pa !== pb) {
            return pa - pb;
        }
        return a.localeCompare(b);
    });
}

function addIndexCandidate(
    map: Map<
        string,
        {
            SchemaName: string;
            TableName: string;
            Columns: Set<string>;
            HighPriorityColumns: Set<string>;
            Reasons: Set<string>;
        }
    >,
    schemaName: string,
    tableName: string,
    columnName: string,
    reason: string,
    isHighPriority = false
): void {
    const key = `${schemaName.toLowerCase()}.${tableName.toLowerCase()}`;
    let entry = map.get(key);
    if (!entry) {
        entry = {
            SchemaName: schemaName,
            TableName: tableName,
            Columns: new Set<string>(),
            HighPriorityColumns: new Set<string>(),
            Reasons: new Set<string>(),
        };
        map.set(key, entry);
    }
    entry.Columns.add(columnName);
    if (isHighPriority) {
        entry.HighPriorityColumns.add(columnName.toLowerCase());
    }
    entry.Reasons.add(reason);
}

interface TrackedTokenSpan {
    readonly Token: string;
    readonly OriginalText: string;
    readonly SubstitutedStart: number;
    readonly SubstitutedEnd: number;
    /** True when the `{{Token}}` appeared embedded inside a larger string literal (e.g. `'%{{UserEmail}}%'` or `'{{UserEmail}}''s'`). */
    readonly EmbeddedInLiteral: boolean;
    /** True when the `{{Token}}` appeared unquoted/bare (e.g. `UserID = {{UserID}}`). */
    readonly IsBareToken?: boolean;
}

/**
 * Scans `sql` skipping `--` line comments, `/* ... *\/` block comments, and dialect-configured
 * identifier quotes (`[...]` / `"..."` on SQL Server; ONLY `"..."` on PostgreSQL so `ARRAY['{{UserID}}']`
 * is scanned inside the array brackets!). Replaces `'{{Token}}'` (including optional `N` prefix) or
 * bare `{{Token}}` with a valid SQL placeholder literal while recording exact spans.
 */
function buildSpanTrackedPlaceholderSQL(
    sql: string,
    identifierOpenQuotes: readonly ('[' | '"')[]
): {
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
        // Dialect-specific quoted identifier (never treat `[` as identifier quote on PostgreSQL)
        if ((ch === '[' || ch === '"') && identifierOpenQuotes.includes(ch)) {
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
        // Optional N'{{Token}}' or '{{Token}}' — MUST NOT be followed immediately by another `'`
        // (escaped quote inside a larger literal like `'{{UserEmail}}''s'`).
        if (
            (ch === 'N' || ch === 'n') &&
            sql[i + 1] === "'" &&
            (i === 0 || !/[A-Za-z0-9_@#$]/.test(sql[i - 1]))
        ) {
            const quotedMatch = /^[Nn]'\{\{([A-Za-z0-9_]+)\}\}'/.exec(sql.slice(i));
            if (quotedMatch && sql[i + quotedMatch[0].length] !== "'") {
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
            if (quotedMatch && sql[i + quotedMatch[0].length] !== "'") {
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
                    IsBareToken: true,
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
