import { UUIDsEqual } from '@memberjunction/global';
import { GetDialect, type DatabasePlatform, type SQLDialect } from '@memberjunction/sql-dialect';
import { GetDeniedServerOnlyFields } from '../dataHooks';
import { EntityFieldInfo, EntityInfo, FieldSecurityError } from '../entityInfo';
import { DEFAULT_DATABASE_PLATFORM } from '../platformSQL';
import { UserInfo } from '../securityInfo';
import type { RunViewParameters, RunViewParameterScalar, RunViewParameterValue } from '../../views/runView';
import { CompositeFilter } from './compositeFilter';
import {
    IsCompositeFilter,
    IsListFilter,
    IsRelatedFilter,
    IsRelativeDateValue,
    IsSimpleFilter,
    ListFilterError,
    ParseFilterField,
    ResolveRelativeDateValue,
    type CompositeFilterDescriptor,
    type FilterDescriptor,
    type FilterLogic,
    type FilterNode,
    type FilterOperator,
    type ListFilterDescriptor,
    type RelatedFilterDescriptor,
} from './filter.types';

/**
 * Security hook result returned by {@link CompositeFilterSQLCompileOptions.resolveEntityHopSecurity}
 * for each related entity (or list metadata entity) traversed during SQL compilation.
 */
export interface EntityHopSecurityResult {
    /**
     * Effective row-level security SQL fragment already rewritten to target `alias`
     * (without leading `WHERE` or `AND`).
     */
    rlsWhereClause?: string;
    /** Bound parameters referenced by `rlsWhereClause` (keyed without leading `@`). */
    parameters?: RunViewParameters;
}

/**
 * Options for compiling a {@link CompositeFilterDescriptor} or {@link CompositeFilter} into SQL.
 */
export interface CompositeFilterSQLCompileOptions {
    /**
     * Target database platform (`'sqlserver'` or `'postgresql'`).
     * Defaults to {@link DEFAULT_DATABASE_PLATFORM} (`'sqlserver'`).
     */
    platform?: DatabasePlatform;
    /**
     * Acting user for field-level security and per-hop read permission enforcement. When supplied
     * and the entity has field-level security enabled, referencing a field the user is denied
     * read access to throws a {@link FieldSecurityError}.
     */
    user?: UserInfo;
    /**
     * Prefix for generated parameter names (without leading `@`).
     * Defaults to `'f'` (producing `@f0`, `@f1`, …).
     */
    parameterPrefix?: string;
    /**
     * Starting index for generated parameter names. Defaults to `0`.
     */
    startingParameterIndex?: number;
    /**
     * Maximum number of items allowed in an `in` or `notin` array filter.
     * Defaults to {@link CompositeFilterSQLCompiler.DefaultMaxInValues} (500).
     */
    maxInValues?: number;
    /**
     * When true, strips any `Source.` prefix from dotted field names (`Organizations.Type` → `Type`)
     * for single-table User Views. When false (default), dotted field names are only permitted if
     * the source matches the target entity's Name, ClassName, or CodeName.
     */
    allowSourcePrefix?: boolean;
    /**
     * When true, `eq` / `neq` with `null` on a boolean field coerces `null` to `false` (`0` / `FALSE`)
     * for legacy Kendo User View `FilterState` compatibility. Defaults to `false` so `eq: null` emits
     * `IS NULL` and `neq: null` emits `IS NOT NULL` in parity with `CompositeFilter.Evaluate()`.
     */
    coerceNullBooleanToFalse?: boolean;
    /**
     * Single reference clock instant for resolving {@link RelativeDateValue} rules across the entire
     * compiled filter tree. Defaults to `new Date()` captured once per `Compile()` call.
     */
    now?: Date;
    /**
     * Optional IANA time zone (e.g. `'America/Chicago'`) used to pick the calendar day for
     * {@link RelativeDateValue} rules, matching `Context.Today` / `RunViewParams.TimeZone`.
     * Defaults to `'UTC'`.
     */
    timeZone?: string;
    /**
     * Full entity metadata list required to resolve {@link RelatedFilterDescriptor} hops and
     * {@link ListFilterDescriptor} metadata entities (`MJ: Lists`, `MJ: List Details`).
     */
    entities?: readonly EntityInfo[];
    /**
     * Effective outer schema and view name (e.g. an Alternate Base View) used to correlate depth-0
     * `EXISTS` / `NOT EXISTS` subqueries without adding an alias to the outer `SELECT`.
     * When `alias` is supplied (e.g. for an aliased nested `{%UserView%}` subquery), depth-0
     * columns and child-hop correlations qualify against that bare alias instead.
     * Defaults to `entityInfo.SchemaName` and `entityInfo.BaseView`.
     */
    outerRelation?: { schemaName: string; viewName: string; alias?: string };
    /**
     * Maximum nesting depth for {@link RelatedFilterDescriptor} chains.
     * Defaults to {@link CompositeFilterSQLCompiler.DefaultMaxRelatedDepth} (4) and cannot exceed
     * {@link CompositeFilterSQLCompiler.HardMaxRelatedDepth} (8).
     */
    maxRelatedDepth?: number;
    /**
     * Server-side callback enforcing per-hop entity read access, protected-entity refusals, and
     * row-level security rewritten to the hop's generated `alias`.
     */
    resolveEntityHopSecurity?: (args: {
        entityInfo: EntityInfo;
        alias: string;
        user?: UserInfo;
    }) => EntityHopSecurityResult;
    /**
     * Server-side fail-closed pre-compile validator invoked for every {@link ListFilterDescriptor}
     * (for both `'any'` and `'none'`). Must verify the list exists, matches `rootEntity.ID`, and is
     * readable by `user`, throwing {@link ListFilterError} on any failure.
     */
    validateListReference?: (args: {
        listId: string;
        rootEntity: EntityInfo;
        user?: UserInfo;
    }) => void;
    /**
     * Validation-only opt-out for metadata/shape checks (e.g., `MJ: User Views` save-time
     * validation) where no SQL is ever executed. When `false` (default), compiling any
     * {@link RelatedFilterDescriptor} without {@link resolveEntityHopSecurity} throws fail-closed
     * so cross-entity SQL can never run without per-hop Read permission, system-entity gates, and
     * row-level security. Output produced with `allowUnsecuredValidationOnly: true` MUST NEVER be
     * executed against a database.
     */
    allowUnsecuredValidationOnly?: boolean;
}

/**
 * Result of compiling a structured filter into parameterized SQL.
 */
export interface CompositeFilterCompiledSQL {
    /**
     * Compiled SQL `WHERE` fragment (without leading `WHERE`), or `''` if the filter has no rules.
     */
    whereClause: string;
    /**
     * Bound parameter dictionary keyed by parameter name (without leading `@`).
     */
    parameters: RunViewParameters;
    /**
     * Next available parameter index after compilation.
     */
    nextParameterIndex: number;
}

const VALID_OPERATORS: ReadonlySet<FilterOperator> = new Set<FilterOperator>([
    'eq',
    'neq',
    'gt',
    'gte',
    'lt',
    'lte',
    'contains',
    'doesnotcontain',
    'startswith',
    'endswith',
    'isnull',
    'isnotnull',
    'isempty',
    'isnotempty',
    'in',
    'notin',
    'between',
]);

/**
 * Compiles portable {@link CompositeFilterDescriptor} / {@link CompositeFilter} trees into
 * dialect-aware SQL fragments.
 *
 * - {@link Compile} emits parameterized SQL (`@f0`, `@f1`, …) + a `RunViewParameters` bag so
 *   caller values are never interpolated into SQL text. Supports {@link RelatedFilterDescriptor},
 *   {@link ListFilterDescriptor}, and {@link RelativeDateValue}.
 * - {@link CompileLiteral} emits literal SQL with dialect-specific quoting, `LIKE` wildcard
 *   escaping, and strict `TSType` validation for single-entity static User View `WhereClause`
 *   generation. Refuses related, list, and relative-date constructs fail-closed.
 */
export class CompositeFilterSQLCompiler {
    /** Default maximum number of values permitted in a single `in` or `notin` operator rule. */
    public static readonly DefaultMaxInValues = 500;
    /** Default nesting cap for correlated `EXISTS` related-entity chains (covers 3-hop joins + headroom). */
    public static readonly DefaultMaxRelatedDepth = 4;
    /** Hard upper ceiling for caller-configured `maxRelatedDepth` to bound recursive SQL plan depth. */
    public static readonly HardMaxRelatedDepth = 8;

    /**
     * Compiles `filter` into a parameterized SQL `WHERE` clause and parameter bag.
     */
    public static Compile(
        filter: FilterNode | CompositeFilter | null | undefined,
        entityInfo: EntityInfo,
        options?: CompositeFilterSQLCompileOptions,
    ): CompositeFilterCompiledSQL {
        const platform = options?.platform ?? DEFAULT_DATABASE_PLATFORM;
        const dialect = GetDialect(platform);
        const requestedDepth = options?.maxRelatedDepth ?? CompositeFilterSQLCompiler.DefaultMaxRelatedDepth;
        if (!Number.isInteger(requestedDepth) || requestedDepth < 1 || requestedDepth > CompositeFilterSQLCompiler.HardMaxRelatedDepth) {
            throw new Error(
                `Invalid maxRelatedDepth (${String(requestedDepth)}): expected an integer between 1 and ${CompositeFilterSQLCompiler.HardMaxRelatedDepth}.`,
            );
        }
        const now = options?.now ?? new Date();
        if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
            throw new Error('Invalid reference clock Date supplied to CompositeFilterSQLCompiler.Compile.');
        }

        const outerSchema = options?.outerRelation?.schemaName ?? entityInfo.SchemaName;
        const outerView = options?.outerRelation?.viewName ?? entityInfo.BaseView;
        const outerAlias = options?.outerRelation?.alias?.trim();
        const state: CompileState = {
            platform,
            dialect,
            user: options?.user,
            parameterPrefix: options?.parameterPrefix ?? 'f',
            nextIndex: options?.startingParameterIndex ?? 0,
            maxInValues: options?.maxInValues ?? CompositeFilterSQLCompiler.DefaultMaxInValues,
            allowSourcePrefix: options?.allowSourcePrefix ?? false,
            coerceNullBooleanToFalse: options?.coerceNullBooleanToFalse ?? false,
            parameters: {},
            literalMode: false,
            now,
            timeZone: options?.timeZone,
            entities: options?.entities ?? [],
            maxRelatedDepth: requestedDepth,
            nextRelatedAliasIndex: 0,
            nextListAliasIndex: 0,
            resolveEntityHopSecurity: options?.resolveEntityHopSecurity,
            validateListReference: options?.validateListReference,
            allowUnsecuredValidationOnly: options?.allowUnsecuredValidationOnly ?? false,
        };

        const descriptor = CompositeFilterSQLCompiler.unwrapDescriptor(filter);
        if (!descriptor) {
            return { whereClause: '', parameters: {}, nextParameterIndex: state.nextIndex };
        }

        const scope: ScopeContext = {
            entityInfo,
            deniedFields: CompositeFilterSQLCompiler.resolveDeniedFields(entityInfo, options?.user),
            qualifier: outerAlias
                ? dialect.QuoteIdentifier(outerAlias)
                : (outerSchema && outerView
                    ? CompositeFilterSQLCompiler.quoteSchemaAndView(dialect, outerSchema, outerView)
                    : ''),
            qualifyColumns: Boolean(outerAlias),
            depth: 0,
        };

        const whereClause = CompositeFilterSQLCompiler.compileNode(descriptor, scope, state);
        return {
            whereClause,
            parameters: state.parameters,
            nextParameterIndex: state.nextIndex,
        };
    }

    /**
     * Compiles `filter` into a literal SQL `WHERE` clause with strict type validation,
     * quote doubling, and `LIKE` wildcard escaping. Used by static single-entity User Views.
     * Refuses related hops, list membership nodes, and relative dates fail-closed.
     */
    public static CompileLiteral(
        filter: FilterNode | CompositeFilter | null | undefined,
        entityInfo: EntityInfo,
        options?: Omit<CompositeFilterSQLCompileOptions, 'parameterPrefix' | 'startingParameterIndex'>,
    ): string {
        const platform = options?.platform ?? DEFAULT_DATABASE_PLATFORM;
        const dialect = GetDialect(platform);
        const state: CompileState = {
            platform,
            dialect,
            user: options?.user,
            parameterPrefix: 'f',
            nextIndex: 0,
            maxInValues: options?.maxInValues ?? CompositeFilterSQLCompiler.DefaultMaxInValues,
            allowSourcePrefix: options?.allowSourcePrefix ?? true,
            coerceNullBooleanToFalse: options?.coerceNullBooleanToFalse ?? false,
            parameters: {},
            literalMode: true,
            now: options?.now ?? new Date(),
            entities: options?.entities ?? [],
            maxRelatedDepth: CompositeFilterSQLCompiler.DefaultMaxRelatedDepth,
            nextRelatedAliasIndex: 0,
            nextListAliasIndex: 0,
        };

        const descriptor = CompositeFilterSQLCompiler.unwrapDescriptor(filter);
        if (!descriptor) {
            return '';
        }

        const scope: ScopeContext = {
            entityInfo,
            deniedFields: CompositeFilterSQLCompiler.resolveDeniedFields(entityInfo, options?.user),
            qualifier: entityInfo.SchemaName && entityInfo.BaseView
                ? CompositeFilterSQLCompiler.quoteSchemaAndView(dialect, entityInfo.SchemaName, entityInfo.BaseView)
                : '',
            qualifyColumns: false,
            depth: 0,
        };

        return CompositeFilterSQLCompiler.compileNode(descriptor, scope, state);
    }

    /**
     * Validates that every field referenced in `filter` exists on `entityInfo` (and traversed
     * related entities when `entities` is supplied) and is readable by `user` under field-level
     * security. Throws {@link FieldSecurityError} on a denied field.
     */
    public static AssertFieldsAllowed(
        filter: FilterNode | CompositeFilter | null | undefined,
        entityInfo: EntityInfo,
        user?: UserInfo,
        allowSourcePrefix = false,
        entities?: readonly EntityInfo[],
    ): void {
        const descriptor = CompositeFilterSQLCompiler.unwrapDescriptor(filter);
        if (!descriptor) return;
        const deniedFields = CompositeFilterSQLCompiler.resolveDeniedFields(entityInfo, user);
        CompositeFilterSQLCompiler.validateNodeFields(
            descriptor,
            entityInfo,
            deniedFields,
            allowSourcePrefix,
            user,
            entities ?? [],
            0,
        );
    }

    private static resolveDeniedFields(entityInfo: EntityInfo, user?: UserInfo): ReadonlySet<string> {
        const serverOnly = entityInfo ? GetDeniedServerOnlyFields(entityInfo.Name) : new Set<string>();
        const denied =
            user && entityInfo?.EffectiveReadFieldSecurityApplies && typeof entityInfo.GetEffectiveDeniedReadFields === 'function'
                ? entityInfo.GetEffectiveDeniedReadFields(user)
                : null;
        if (serverOnly.size === 0) {
            return denied ?? new Set<string>();
        }
        const merged = new Set<string>(denied ?? []);
        for (const f of serverOnly) {
            merged.add(f);
        }
        return merged;
    }

    private static unwrapDescriptor(
        filter: FilterNode | CompositeFilter | null | undefined,
    ): CompositeFilterDescriptor | null {
        if (filter == null) return null;
        if (filter instanceof CompositeFilter) {
            return filter.ToDescriptor();
        }
        if (IsCompositeFilter(filter)) {
            return filter;
        }
        if (IsSimpleFilter(filter) || IsRelatedFilter(filter) || IsListFilter(filter)) {
            return { logic: 'and', filters: [filter] };
        }
        throw new Error('Invalid filter descriptor: expected a CompositeFilterDescriptor or FilterDescriptor.');
    }

    private static validateNodeFields(
        node: FilterNode,
        entityInfo: EntityInfo,
        deniedFields: ReadonlySet<string>,
        allowSourcePrefix: boolean,
        user: UserInfo | undefined,
        entities: readonly EntityInfo[],
        depth: number,
    ): void {
        if (IsCompositeFilter(node)) {
            for (const child of node.filters ?? []) {
                if (child != null) {
                    CompositeFilterSQLCompiler.validateNodeFields(
                        child,
                        entityInfo,
                        deniedFields,
                        allowSourcePrefix,
                        user,
                        entities,
                        depth,
                    );
                }
            }
            return;
        }
        if (IsSimpleFilter(node)) {
            CompositeFilterSQLCompiler.resolveField(node.field, entityInfo, deniedFields, allowSourcePrefix);
            return;
        }
        if (IsRelatedFilter(node)) {
            if (depth >= CompositeFilterSQLCompiler.HardMaxRelatedDepth) {
                throw new Error(`Related filter nesting depth exceeded maximum (${CompositeFilterSQLCompiler.HardMaxRelatedDepth}).`);
            }
            const resolved = CompositeFilterSQLCompiler.resolveRelatedHopMetadata(
                node,
                entityInfo,
                deniedFields,
                entities,
                user,
            );
            CompositeFilterSQLCompiler.validateNodeFields(
                node.where,
                resolved.targetEntity,
                resolved.targetDeniedFields,
                false,
                user,
                entities,
                depth + 1,
            );
            return;
        }
        if (IsListFilter(node)) {
            return;
        }
        throw new Error('Invalid filter entry inside group: unrecognized node shape.');
    }

    private static compileNode(node: FilterNode, scope: ScopeContext, state: CompileState): string {
        if (IsCompositeFilter(node)) {
            return CompositeFilterSQLCompiler.compileGroup(node, scope, state);
        }
        if (IsSimpleFilter(node)) {
            return `(${CompositeFilterSQLCompiler.compileRule(node, scope, state)})`;
        }
        if (IsRelatedFilter(node)) {
            return CompositeFilterSQLCompiler.compileRelatedNode(node, scope, state);
        }
        if (IsListFilter(node)) {
            return CompositeFilterSQLCompiler.compileListNode(node, scope, state);
        }
        throw new Error('Invalid filter entry: expected a FilterDescriptor, CompositeFilterDescriptor, RelatedFilterDescriptor, or ListFilterDescriptor.');
    }

    private static compileGroup(
        group: CompositeFilterDescriptor,
        scope: ScopeContext,
        state: CompileState,
    ): string {
        const rawLogic = typeof group.logic === 'string' ? group.logic.trim().toLowerCase() : 'and';
        if (rawLogic !== 'and' && rawLogic !== 'or') {
            throw new Error(`Invalid filter logic '${String(group.logic)}': expected 'and' or 'or'.`);
        }
        const sqlLogic = rawLogic === 'or' ? 'OR' : 'AND';
        const parts: string[] = [];

        for (const item of group.filters ?? []) {
            if (item == null) continue;
            if (IsCompositeFilter(item)) {
                const inner = CompositeFilterSQLCompiler.compileGroup(item, scope, state);
                if (inner.length > 0) {
                    parts.push(`(${inner})`);
                }
            } else if (IsSimpleFilter(item)) {
                const ruleSQL = CompositeFilterSQLCompiler.compileRule(item, scope, state);
                if (ruleSQL.length > 0) {
                    parts.push(`(${ruleSQL})`);
                }
            } else if (IsRelatedFilter(item)) {
                parts.push(CompositeFilterSQLCompiler.compileRelatedNode(item, scope, state));
            } else if (IsListFilter(item)) {
                parts.push(CompositeFilterSQLCompiler.compileListNode(item, scope, state));
            } else {
                throw new Error('Invalid filter entry inside group: expected a FilterDescriptor or CompositeFilterDescriptor.');
            }
        }

        return parts.join(` ${sqlLogic} `);
    }

    private static compileRelatedNode(
        node: RelatedFilterDescriptor,
        parentScope: ScopeContext,
        state: CompileState,
    ): string {
        if (state.literalMode) {
            throw new Error(
                'RelatedFilterDescriptor cannot be compiled to static literal SQL; compile at runtime via CompositeFilterSQLCompiler.Compile().',
            );
        }
        if (node.quantifier !== 'any' && node.quantifier !== 'none') {
            throw new Error(`Unsupported quantifier '${String(node.quantifier)}' on RelatedFilterDescriptor: expected 'any' or 'none'.`);
        }
        if (parentScope.depth >= state.maxRelatedDepth) {
            throw new Error(
                `Related filter nesting depth exceeded maximum of ${state.maxRelatedDepth}.`,
            );
        }
        if (!IsCompositeFilter(node.where)) {
            throw new Error('RelatedFilterDescriptor.where must be a valid CompositeFilterDescriptor.');
        }

        const hop = CompositeFilterSQLCompiler.resolveRelatedHopMetadata(
            node,
            parentScope.entityInfo,
            parentScope.deniedFields,
            state.entities,
            state.user,
        );

        const rawAlias = `_mj_r${state.nextRelatedAliasIndex++}`;
        const quotedAlias = state.dialect.QuoteIdentifier(rawAlias);
        const hopSecurity = CompositeFilterSQLCompiler.applyHopSecurity(hop.targetEntity, rawAlias, state);

        const targetViewRef = CompositeFilterSQLCompiler.quoteSchemaAndView(
            state.dialect,
            hop.targetEntity.SchemaName,
            hop.targetEntity.BaseView,
        );

        const predicates: string[] = [];
        if (hop.kind === 'polymorphic') {
            const entityIdParam = CompositeFilterSQLCompiler.allocateParameter(parentScope.entityInfo.ID, state);
            const quotedEntityIdCol = `${quotedAlias}.${state.dialect.QuoteIdentifier(hop.polymorphicEntityIdField!)}`;
            const quotedRecordIdCol = `${quotedAlias}.${state.dialect.QuoteIdentifier(hop.targetJoinField.Name)}`;
            const parentPkExpr = `${parentScope.qualifier}.${state.dialect.QuoteIdentifier(hop.parentKeyField.Name)}`;
            predicates.push(`${quotedEntityIdCol} = ${entityIdParam}`);
            predicates.push(
                CompositeFilterSQLCompiler.buildDualEncodingRecordIdMatch(
                    quotedRecordIdCol,
                    parentPkExpr,
                    hop.parentKeyField.Name,
                    state,
                ),
            );
        } else {
            const left = `${quotedAlias}.${state.dialect.QuoteIdentifier(hop.targetJoinField.Name)}`;
            const right = `${parentScope.qualifier}.${state.dialect.QuoteIdentifier(hop.parentKeyField.Name)}`;
            predicates.push(`${left} = ${right}`);
        }

        if (hopSecurity.rlsWhereClause) {
            predicates.push(`(${hopSecurity.rlsWhereClause})`);
        }

        const childScope: ScopeContext = {
            entityInfo: hop.targetEntity,
            deniedFields: hop.targetDeniedFields,
            qualifier: quotedAlias,
            qualifyColumns: true,
            depth: parentScope.depth + 1,
        };
        const innerWhere = CompositeFilterSQLCompiler.compileGroup(node.where, childScope, state);
        if (innerWhere.length > 0) {
            predicates.push(`(${innerWhere})`);
        }

        const existsKeyword = node.quantifier === 'none' ? 'NOT EXISTS' : 'EXISTS';
        return `${existsKeyword} (SELECT 1 FROM ${targetViewRef} AS ${quotedAlias} WHERE ${predicates.join(' AND ')})`;
    }

    private static compileListNode(
        node: ListFilterDescriptor,
        scope: ScopeContext,
        state: CompileState,
    ): string {
        if (state.literalMode) {
            throw new Error(
                'ListFilterDescriptor cannot be compiled to static literal SQL; compile at runtime via CompositeFilterSQLCompiler.Compile().',
            );
        }
        if (node.quantifier !== 'any' && node.quantifier !== 'none') {
            throw new Error(`Unsupported quantifier '${String(node.quantifier)}' on ListFilterDescriptor: expected 'any' or 'none'.`);
        }
        const listId = typeof node.list?.listId === 'string' ? node.list.listId.trim() : '';
        if (!listId) {
            throw new ListFilterError('LIST_NOT_FOUND', '', 'ListFilterDescriptor requires a non-empty list.listId.');
        }
        if (!state.validateListReference) {
            throw new ListFilterError(
                'LIST_VALIDATOR_REQUIRED',
                listId,
                `ListFilterDescriptor '${listId}' requires a server-side validateListReference callback to enforce fail-closed list validation.`,
            );
        }

        // Enforce single-column primary key (matches RenderViewWhereClause; composite PKs deferred).
        if (!scope.entityInfo.PrimaryKeys || scope.entityInfo.PrimaryKeys.length !== 1) {
            throw new ListFilterError(
                'LIST_COMPOSITE_PK_UNSUPPORTED',
                listId,
                `ListFilterDescriptor is only supported on entities with a single-column primary key; '${scope.entityInfo.Name}' has ${scope.entityInfo.PrimaryKeys?.length ?? 0}.`,
            );
        }
        const rootPkField = scope.entityInfo.FirstPrimaryKey; // first-pk-ok: single-column primary key enforced immediately above
        if (scope.deniedFields.has(rootPkField.Name.trim().toLowerCase())) {
            throw new FieldSecurityError(rootPkField.Name, scope.entityInfo.Name);
        }

        // Mandatory pre-compile validation for BOTH 'any' and 'none' (prevents deleted/wrong-entity
        // exclusion lists from failing open under NOT EXISTS).
        state.validateListReference({ listId, rootEntity: scope.entityInfo, user: state.user });

        const listDetailsEntity = CompositeFilterSQLCompiler.findEntityByName(state.entities, 'MJ: List Details');
        const listsEntity = CompositeFilterSQLCompiler.findEntityByName(state.entities, 'MJ: Lists');
        if (!listDetailsEntity || !listsEntity) {
            throw new ListFilterError(
                'LIST_NOT_FOUND',
                listId,
                "Metadata for 'MJ: Lists' and 'MJ: List Details' is required to compile ListFilterDescriptor.",
            );
        }

        const detailDenied = CompositeFilterSQLCompiler.resolveDeniedFields(listDetailsEntity, state.user);
        const listDenied = CompositeFilterSQLCompiler.resolveDeniedFields(listsEntity, state.user);
        const listIdField = CompositeFilterSQLCompiler.resolveField('ListID', listDetailsEntity, detailDenied, false);
        const recordIdField = CompositeFilterSQLCompiler.resolveField('RecordID', listDetailsEntity, detailDenied, false);
        const listHeaderPk = listsEntity.FirstPrimaryKey; // first-pk-ok: MJ: Lists is a core MJ entity with single-column PK
        if (listDenied.has(listHeaderPk.Name.trim().toLowerCase())) {
            throw new FieldSecurityError(listHeaderPk.Name, listsEntity.Name);
        }
        const listEntityIdField = CompositeFilterSQLCompiler.resolveField('EntityID', listsEntity, listDenied, false);

        const idx = state.nextListAliasIndex++;
        const rawDetailAlias = `_mj_l${idx}`;
        const rawHeaderAlias = `_mj_lh${idx}`;
        const detailAlias = state.dialect.QuoteIdentifier(rawDetailAlias);
        const headerAlias = state.dialect.QuoteIdentifier(rawHeaderAlias);

        const detailSecurity = CompositeFilterSQLCompiler.applyHopSecurity(listDetailsEntity, rawDetailAlias, state);
        const headerSecurity = CompositeFilterSQLCompiler.applyHopSecurity(listsEntity, rawHeaderAlias, state);

        const detailViewRef = CompositeFilterSQLCompiler.quoteSchemaAndView(
            state.dialect,
            listDetailsEntity.SchemaName,
            listDetailsEntity.BaseView,
        );
        const headerViewRef = CompositeFilterSQLCompiler.quoteSchemaAndView(
            state.dialect,
            listsEntity.SchemaName,
            listsEntity.BaseView,
        );

        const listIdParam = CompositeFilterSQLCompiler.allocateParameter(listId, state);
        const entityIdParam = CompositeFilterSQLCompiler.allocateParameter(scope.entityInfo.ID, state);

        const detailListIdCol = `${detailAlias}.${state.dialect.QuoteIdentifier(listIdField.Name)}`;
        const detailRecordIdCol = `${detailAlias}.${state.dialect.QuoteIdentifier(recordIdField.Name)}`;
        const headerPkCol = `${headerAlias}.${state.dialect.QuoteIdentifier(listHeaderPk.Name)}`;
        const headerEntityIdCol = `${headerAlias}.${state.dialect.QuoteIdentifier(listEntityIdField.Name)}`;
        const parentPkExpr = `${scope.qualifier}.${state.dialect.QuoteIdentifier(rootPkField.Name)}`;

        const predicates: string[] = [
            `${detailListIdCol} = ${listIdParam}`,
            `${headerEntityIdCol} = ${entityIdParam}`,
            CompositeFilterSQLCompiler.buildDualEncodingRecordIdMatch(
                detailRecordIdCol,
                parentPkExpr,
                rootPkField.Name,
                state,
            ),
        ];
        if (detailSecurity.rlsWhereClause) {
            predicates.push(`(${detailSecurity.rlsWhereClause})`);
        }
        if (headerSecurity.rlsWhereClause) {
            predicates.push(`(${headerSecurity.rlsWhereClause})`);
        }

        const existsKeyword = node.quantifier === 'none' ? 'NOT EXISTS' : 'EXISTS';
        return `${existsKeyword} (SELECT 1 FROM ${detailViewRef} AS ${detailAlias} INNER JOIN ${headerViewRef} AS ${headerAlias} ON ${headerPkCol} = ${detailListIdCol} WHERE ${predicates.join(' AND ')})`;
    }

    private static buildDualEncodingRecordIdMatch(
        recordIdColExpr: string,
        parentPkExpr: string,
        parentPkName: string,
        state: CompileState,
    ): string {
        const prefixLiteral = state.dialect.QuoteStringLiteral(`${parentPkName}|`);
        if (state.platform === 'postgresql') {
            const castExpr = `CAST(${parentPkExpr} AS TEXT)`;
            return `(LOWER(${recordIdColExpr}) = LOWER(${castExpr}) OR LOWER(${recordIdColExpr}) = LOWER(${prefixLiteral} || ${castExpr}))`;
        }
        const castExpr = `CAST(${parentPkExpr} AS NVARCHAR(750))`;
        return `(${recordIdColExpr} = ${castExpr} OR ${recordIdColExpr} = CONCAT(N${prefixLiteral}, ${castExpr}))`;
    }

    private static resolveRelatedHopMetadata(
        node: RelatedFilterDescriptor,
        currentEntity: EntityInfo,
        currentDeniedFields: ReadonlySet<string>,
        entities: readonly EntityInfo[],
        user: UserInfo | undefined,
    ): ResolvedHopMetadata {
        const ref = node.related;
        if (!ref || typeof ref !== 'object') {
            throw new Error('RelatedFilterDescriptor.related must be a valid relationship reference object.');
        }
        if (entities.length === 0) {
            throw new Error(
                `Entity metadata list (options.entities) is required to compile RelatedFilterDescriptor on '${currentEntity.Name}'.`,
            );
        }

        if (ref.kind === 'reverse') {
            const targetEntity = CompositeFilterSQLCompiler.findEntityByName(entities, ref.relatedEntity);
            if (!targetEntity) {
                throw new Error(`Related entity '${ref.relatedEntity}' not found in metadata.`);
            }
            const targetDeniedFields = CompositeFilterSQLCompiler.resolveDeniedFields(targetEntity, user);
            const targetJoinField = CompositeFilterSQLCompiler.resolveField(
                ref.joinField,
                targetEntity,
                targetDeniedFields,
                false,
            );

            // Verify a declared relationship or FK links targetEntity.<joinField> -> currentEntity
            const joinLower = targetJoinField.Name.trim().toLowerCase();
            const matchingRel = (currentEntity.RelatedEntities ?? []).find(
                (r) =>
                    UUIDsEqual(r.RelatedEntityID, targetEntity.ID) &&
                    (r.RelatedEntityJoinField ?? '').trim().toLowerCase() === joinLower,
            );
            const isDirectFk =
                !!targetJoinField.RelatedEntityID && UUIDsEqual(targetJoinField.RelatedEntityID, currentEntity.ID);
            if (!matchingRel && !isDirectFk) {
                throw new Error(
                    `No declared relationship or foreign key links '${targetEntity.Name}.${targetJoinField.Name}' to '${currentEntity.Name}'.`,
                );
            }

            // S2: constrain optional ref.entityKeyField to declared parent keys only (relationship's
            // EntityKeyField, FK's RelatedEntityFieldName, or the single-column PK when no custom key is declared).
            const allowedParentKeys = new Set<string>();
            if (matchingRel?.EntityKeyField?.trim()) {
                allowedParentKeys.add(matchingRel.EntityKeyField.trim().toLowerCase());
            }
            if (isDirectFk && targetJoinField.RelatedEntityFieldName?.trim()) {
                allowedParentKeys.add(targetJoinField.RelatedEntityFieldName.trim().toLowerCase());
            }
            if (allowedParentKeys.size === 0 && currentEntity.PrimaryKeys?.length === 1) {
                allowedParentKeys.add(currentEntity.FirstPrimaryKey.Name.trim().toLowerCase()); // first-pk-ok: single-column PK verified above
            }

            let parentKeyName = ref.entityKeyField?.trim() || matchingRel?.EntityKeyField?.trim() || (isDirectFk ? targetJoinField.RelatedEntityFieldName?.trim() : '') || '';
            if (ref.entityKeyField?.trim()) {
                const requestedKey = ref.entityKeyField.trim().toLowerCase();
                if (!allowedParentKeys.has(requestedKey)) {
                    throw new Error(
                        `Reverse relationship entityKeyField '${ref.entityKeyField}' does not match the declared parent key for '${currentEntity.Name}' -> '${targetEntity.Name}.${targetJoinField.Name}'.`,
                    );
                }
            }
            if (!parentKeyName) {
                if (!currentEntity.PrimaryKeys || currentEntity.PrimaryKeys.length !== 1) {
                    throw new Error(
                        `Reverse relationship from '${currentEntity.Name}' to '${targetEntity.Name}' requires entityKeyField on composite-key entities.`,
                    );
                }
                parentKeyName = currentEntity.FirstPrimaryKey.Name; // first-pk-ok: single-column PK verified above
            }
            const parentKeyField = CompositeFilterSQLCompiler.resolveField(
                parentKeyName,
                currentEntity,
                currentDeniedFields,
                false,
            );

            return {
                kind: 'reverse',
                targetEntity,
                targetDeniedFields,
                targetJoinField,
                parentKeyField,
            };
        }

        if (ref.kind === 'forward') {
            const parentKeyField = CompositeFilterSQLCompiler.resolveField(
                ref.field,
                currentEntity,
                currentDeniedFields,
                false,
            );
            if (!parentKeyField.RelatedEntityID && !parentKeyField.RelatedEntity) {
                throw new Error(
                    `Field '${currentEntity.Name}.${parentKeyField.Name}' does not declare a related entity (foreign key or soft foreign key).`,
                );
            }
            const targetEntity = parentKeyField.RelatedEntityID
                ? entities.find((e) => UUIDsEqual(e.ID, parentKeyField.RelatedEntityID))
                : CompositeFilterSQLCompiler.findEntityByName(entities, parentKeyField.RelatedEntity ?? '');
            if (!targetEntity) {
                throw new Error(
                    `Target related entity for '${currentEntity.Name}.${parentKeyField.Name}' not found in metadata.`,
                );
            }
            if (ref.relatedEntity && targetEntity.Name.trim().toLowerCase() !== ref.relatedEntity.trim().toLowerCase()) {
                throw new Error(
                    `Forward field '${currentEntity.Name}.${parentKeyField.Name}' references '${targetEntity.Name}', not '${ref.relatedEntity}'.`,
                );
            }

            const targetDeniedFields = CompositeFilterSQLCompiler.resolveDeniedFields(targetEntity, user);
            let targetKeyName = parentKeyField.RelatedEntityFieldName?.trim() || '';
            if (!targetKeyName) {
                if (!targetEntity.PrimaryKeys || targetEntity.PrimaryKeys.length !== 1) {
                    throw new Error(
                        `Forward field '${currentEntity.Name}.${parentKeyField.Name}' targets composite-key entity '${targetEntity.Name}' without RelatedEntityFieldName.`,
                    );
                }
                targetKeyName = targetEntity.FirstPrimaryKey.Name; // first-pk-ok: single-column PK verified above
            }
            const targetJoinField = CompositeFilterSQLCompiler.resolveField(
                targetKeyName,
                targetEntity,
                targetDeniedFields,
                false,
            );

            return {
                kind: 'forward',
                targetEntity,
                targetDeniedFields,
                targetJoinField,
                parentKeyField,
            };
        }

        if (ref.kind === 'polymorphic') {
            const targetEntity = CompositeFilterSQLCompiler.findEntityByName(entities, ref.relatedEntity);
            if (!targetEntity) {
                throw new Error(`Polymorphic target entity '${ref.relatedEntity}' not found in metadata.`);
            }
            const targetDeniedFields = CompositeFilterSQLCompiler.resolveDeniedFields(targetEntity, user);
            const targetJoinField = CompositeFilterSQLCompiler.resolveField(
                ref.recordIdField,
                targetEntity,
                targetDeniedFields,
                false,
            );
            const entityIdFieldName = targetJoinField.EntityIDFieldName?.trim();
            if (!entityIdFieldName) {
                throw new Error(
                    `Field '${targetEntity.Name}.${targetJoinField.Name}' does not declare EntityIDFieldName and cannot be traversed as a polymorphic link.`,
                );
            }
            // Enforce FLS on the sibling EntityID discriminator column as well.
            const entityIdField = CompositeFilterSQLCompiler.resolveField(
                entityIdFieldName,
                targetEntity,
                targetDeniedFields,
                false,
            );
            if (!currentEntity.PrimaryKeys || currentEntity.PrimaryKeys.length !== 1) {
                throw new Error(
                    `Polymorphic relationship from '${currentEntity.Name}' to '${targetEntity.Name}' requires a single-column primary key.`,
                );
            }
            const parentKeyField = CompositeFilterSQLCompiler.resolveField(
                currentEntity.FirstPrimaryKey.Name, // first-pk-ok: single-column PK verified above
                currentEntity,
                currentDeniedFields,
                false,
            );

            return {
                kind: 'polymorphic',
                targetEntity,
                targetDeniedFields,
                targetJoinField,
                parentKeyField,
                polymorphicEntityIdField: entityIdField.Name,
            };
        }

        throw new Error(`Unsupported RelatedFilterReference kind '${String((ref as { kind?: unknown }).kind)}'.`);
    }

    private static applyHopSecurity(
        targetEntity: EntityInfo,
        rawAlias: string,
        state: CompileState,
    ): { rlsWhereClause: string } {
        if (state.user && typeof targetEntity.GetUserPermisions === 'function') {
            const perms = targetEntity.GetUserPermisions(state.user);
            if (!perms?.CanRead) {
                throw new Error(
                    `User '${state.user.Email ?? state.user.Name ?? state.user.ID}' does not have Read permission on related entity '${targetEntity.Name}'.`,
                );
            }
        }
        if (!state.resolveEntityHopSecurity) {
            if (!state.allowUnsecuredValidationOnly) {
                throw new Error(
                    `Related filter on '${targetEntity.Name}' requires a server-side resolveEntityHopSecurity callback to enforce per-hop Read permission, protected-entity gates, and row-level security.`,
                );
            }
            return { rlsWhereClause: '' };
        }
        const sec = state.resolveEntityHopSecurity({
            entityInfo: targetEntity,
            alias: rawAlias,
            user: state.user,
        });
        let clause = sec?.rlsWhereClause?.trim() ?? '';
        if (clause && sec?.parameters) {
            // Rebind any hook-produced parameter names into state.parameters with collision-free indices.
            for (const [key, value] of Object.entries(sec.parameters)) {
                const allocated = CompositeFilterSQLCompiler.allocateParameter(value, state);
                const tokenRegex = new RegExp(`@${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
                clause = clause.replace(tokenRegex, () => allocated);
            }
        }
        return { rlsWhereClause: clause };
    }

    private static findEntityByName(entities: readonly EntityInfo[], name: string): EntityInfo | undefined {
        const target = (name ?? '').trim().toLowerCase();
        if (!target) return undefined;
        return entities.find((e) => (e.Name ?? '').trim().toLowerCase() === target);
    }

    private static quoteSchemaAndView(dialect: SQLDialect, schemaName: string, viewName: string): string {
        return `${dialect.QuoteIdentifier(schemaName)}.${dialect.QuoteIdentifier(viewName)}`;
    }

    private static compileRule(
        rule: FilterDescriptor,
        scope: ScopeContext,
        state: CompileState,
    ): string {
        const fieldInfo = CompositeFilterSQLCompiler.resolveField(
            rule.field,
            scope.entityInfo,
            scope.deniedFields,
            scope.depth === 0 ? state.allowSourcePrefix : false,
        );
        const rawOperator = typeof rule.operator === 'string' ? (rule.operator.trim().toLowerCase() as FilterOperator) : ('' as FilterOperator);
        if (!VALID_OPERATORS.has(rawOperator)) {
            throw new Error(`Unsupported filter operator '${String(rule.operator)}' on field '${fieldInfo.Name}'.`);
        }

        const quotedCol = state.dialect.QuoteIdentifier(fieldInfo.Name);
        const col = scope.qualifyColumns ? `${scope.qualifier}.${quotedCol}` : quotedCol;
        const tsTypeLower = CompositeFilterSQLCompiler.normalizedTSType(fieldInfo);
        const isStringField = tsTypeLower === 'string';
        const isBooleanField = tsTypeLower === 'boolean';

        switch (rawOperator) {
            case 'isnull':
                return `${col} IS NULL`;
            case 'isnotnull':
                return `${col} IS NOT NULL`;
            case 'isempty':
                return isStringField
                    ? `${col} IS NULL OR ${col} = ${state.dialect.QuoteStringLiteral('')}`
                    : `${col} IS NULL`;
            case 'isnotempty':
                return isStringField
                    ? `${col} IS NOT NULL AND ${col} <> ${state.dialect.QuoteStringLiteral('')}`
                    : `${col} IS NOT NULL`;
            case 'eq': {
                if (rule.value == null && !(isBooleanField && state.coerceNullBooleanToFalse)) {
                    return `${col} IS NULL`;
                }
                const operand = CompositeFilterSQLCompiler.renderScalarOperand(rule.value, fieldInfo, state);
                return `${col} = ${operand}`;
            }
            case 'neq': {
                if (rule.value == null && !(isBooleanField && state.coerceNullBooleanToFalse)) {
                    return `${col} IS NOT NULL`;
                }
                const operand = CompositeFilterSQLCompiler.renderScalarOperand(rule.value, fieldInfo, state);
                return `${col} <> ${operand}`;
            }
            case 'gt':
                return `${col} > ${CompositeFilterSQLCompiler.renderScalarOperand(rule.value, fieldInfo, state)}`;
            case 'gte':
                return `${col} >= ${CompositeFilterSQLCompiler.renderScalarOperand(rule.value, fieldInfo, state)}`;
            case 'lt':
                return `${col} < ${CompositeFilterSQLCompiler.renderScalarOperand(rule.value, fieldInfo, state)}`;
            case 'lte':
                return `${col} <= ${CompositeFilterSQLCompiler.renderScalarOperand(rule.value, fieldInfo, state)}`;
            case 'startswith':
                return `${col} LIKE ${CompositeFilterSQLCompiler.renderLikeOperand(rule.value, 'startswith', state)}`;
            case 'endswith':
                return `${col} LIKE ${CompositeFilterSQLCompiler.renderLikeOperand(rule.value, 'endswith', state)}`;
            case 'contains':
                return `${col} LIKE ${CompositeFilterSQLCompiler.renderLikeOperand(rule.value, 'contains', state)}`;
            case 'doesnotcontain':
                return `${col} NOT LIKE ${CompositeFilterSQLCompiler.renderLikeOperand(rule.value, 'contains', state)}`;
            case 'in':
            case 'notin':
                return CompositeFilterSQLCompiler.compileInRule(col, rawOperator, rule.value, fieldInfo, state);
            case 'between':
                return CompositeFilterSQLCompiler.compileBetweenRule(col, rule.value, fieldInfo, state);
            default:
                throw new Error(`Unsupported filter operator '${String(rawOperator)}' on field '${fieldInfo.Name}'.`);
        }
    }

    private static compileInRule(
        col: string,
        operator: 'in' | 'notin',
        rawValue: unknown,
        fieldInfo: EntityFieldInfo,
        state: CompileState,
    ): string {
        if (!Array.isArray(rawValue)) {
            throw new Error(`Filter operator '${operator}' on field '${fieldInfo.Name}' requires an array value.`);
        }
        if (rawValue.length === 0) {
            throw new Error(`Filter operator '${operator}' on field '${fieldInfo.Name}' requires a non-empty array.`);
        }
        if (rawValue.length > state.maxInValues) {
            throw new Error(
                `Filter operator '${operator}' on field '${fieldInfo.Name}' has ${rawValue.length} values, exceeding the maximum of ${state.maxInValues}.`,
            );
        }
        const operands = rawValue.map((item) => {
            if (item == null) {
                throw new Error(`Filter operator '${operator}' on field '${fieldInfo.Name}' cannot contain null or undefined elements.`);
            }
            return CompositeFilterSQLCompiler.renderScalarOperand(item, fieldInfo, state);
        });
        const keyword = operator === 'in' ? 'IN' : 'NOT IN';
        return `${col} ${keyword} (${operands.join(', ')})`;
    }

    private static compileBetweenRule(
        col: string,
        rawValue: unknown,
        fieldInfo: EntityFieldInfo,
        state: CompileState,
    ): string {
        if (!Array.isArray(rawValue) || rawValue.length !== 2) {
            throw new Error(`Filter operator 'between' on field '${fieldInfo.Name}' requires a two-element [low, high] array.`);
        }
        const [lowRaw, highRaw] = rawValue;
        if (lowRaw == null || highRaw == null) {
            throw new Error(`Filter operator 'between' on field '${fieldInfo.Name}' requires non-null low and high bounds.`);
        }
        const lowOperand = CompositeFilterSQLCompiler.renderScalarOperand(lowRaw, fieldInfo, state);
        const highOperand = CompositeFilterSQLCompiler.renderScalarOperand(highRaw, fieldInfo, state);
        return `${col} BETWEEN ${lowOperand} AND ${highOperand}`;
    }

    private static resolveField(
        rawField: string,
        entityInfo: EntityInfo,
        deniedFields: ReadonlySet<string>,
        allowSourcePrefix: boolean,
    ): EntityFieldInfo {
        if (typeof rawField !== 'string' || rawField.trim().length === 0) {
            throw new Error(`Filter field name must be a non-empty string on entity '${entityInfo?.Name ?? 'unknown'}'.`);
        }
        const { Source, Name } = ParseFilterField(rawField);
        if (Source != null && !allowSourcePrefix) {
            const normalizedSource = Source.trim().toLowerCase();
            const matchesEntity =
                normalizedSource === (entityInfo.Name ?? '').trim().toLowerCase() ||
                normalizedSource === (entityInfo.ClassName ?? '').trim().toLowerCase() ||
                normalizedSource === (entityInfo.CodeName ?? '').trim().toLowerCase();
            if (!matchesEntity) {
                throw new Error(
                    `Multi-source filter field '${rawField}' (source '${Source}') cannot be compiled against entity '${entityInfo.Name}'. Related-entity Source.Field filters are only supported for in-memory evaluation.`,
                );
            }
        }

        const lookupName = Name.trim().toLowerCase();
        const fieldInfo = entityInfo?.Fields?.find((f) => f.Name.trim().toLowerCase() === lookupName);
        if (!fieldInfo) {
            if (deniedFields.size > 0) {
                throw new FieldSecurityError(Name.trim(), entityInfo.Name);
            }
            throw new Error(`Unable to find field ${Name.trim()} in entity ${entityInfo?.Name ?? 'unknown'}`);
        }

        if (deniedFields.has(fieldInfo.Name.trim().toLowerCase())) {
            throw new FieldSecurityError(fieldInfo.Name, entityInfo.Name);
        }

        return fieldInfo;
    }

    private static renderScalarOperand(
        rawValue: unknown,
        fieldInfo: EntityFieldInfo,
        state: CompileState,
    ): string {
        const coerced = CompositeFilterSQLCompiler.coerceScalarValue(rawValue, fieldInfo, state);
        if (!state.literalMode) {
            return CompositeFilterSQLCompiler.allocateParameter(coerced, state);
        }
        return CompositeFilterSQLCompiler.formatLiteralScalar(coerced, fieldInfo, state.dialect);
    }

    private static renderLikeOperand(
        rawValue: unknown,
        kind: 'startswith' | 'endswith' | 'contains',
        state: CompileState,
    ): string {
        if (rawValue == null) {
            throw new Error(`Filter operator '${kind}' requires a non-null string value.`);
        }
        if (IsRelativeDateValue(rawValue)) {
            throw new Error(`RelativeDateValue is not supported with '${kind}' operator.`);
        }
        const escaped = state.dialect.EscapeLikePattern(String(rawValue));
        const pattern =
            kind === 'startswith'
                ? `${escaped}%`
                : kind === 'endswith'
                  ? `%${escaped}`
                  : `%${escaped}%`;
        if (!state.literalMode) {
            return CompositeFilterSQLCompiler.allocateParameter(pattern, state);
        }
        const prefix = state.dialect.StringLiteralPrefix(pattern);
        return `${prefix}${state.dialect.QuoteStringLiteral(pattern)}`;
    }

    private static normalizedTSType(fieldInfo: EntityFieldInfo): string {
        return String(fieldInfo?.TSType ?? '').trim().toLowerCase();
    }

    private static coerceScalarValue(
        rawValue: unknown,
        fieldInfo: EntityFieldInfo,
        state: CompileState,
    ): RunViewParameterScalar {
        const tsTypeLower = CompositeFilterSQLCompiler.normalizedTSType(fieldInfo);
        if (IsRelativeDateValue(rawValue)) {
            if (state.literalMode) {
                throw new Error(
                    `RelativeDateValue on field '${fieldInfo.Name}' cannot be compiled to static literal SQL; compile at runtime via CompositeFilterSQLCompiler.Compile().`,
                );
            }
            if (tsTypeLower !== 'date') {
                throw new Error(
                    `RelativeDateValue is only supported on Date fields; field '${fieldInfo.Name}' has TSType '${fieldInfo.TSType}'.`,
                );
            }
            return ResolveRelativeDateValue(rawValue, state.now, state.timeZone);
        }

        switch (tsTypeLower) {
            case 'boolean': {
                if (typeof rawValue === 'boolean') return rawValue;
                if (typeof rawValue === 'string') {
                    const lower = rawValue.trim().toLowerCase();
                    return lower === 'true' || lower === '1';
                }
                if (typeof rawValue === 'number') return rawValue !== 0;
                return Boolean(rawValue);
            }
            case 'number': {
                if (rawValue == null || rawValue === '' || typeof rawValue === 'boolean') {
                    throw new Error(`Invalid numeric filter value for field '${fieldInfo.Name}'.`);
                }
                const n = typeof rawValue === 'number' ? rawValue : Number(String(rawValue).trim());
                if (!Number.isFinite(n)) {
                    throw new Error(`Invalid numeric filter value '${String(rawValue)}' for field '${fieldInfo.Name}'.`);
                }
                return n;
            }
            case 'date': {
                if (rawValue instanceof Date) {
                    if (Number.isNaN(rawValue.getTime())) {
                        throw new Error(`Invalid Date filter value for field '${fieldInfo.Name}'.`);
                    }
                    return state.literalMode ? rawValue.toISOString() : rawValue;
                }
                if (typeof rawValue === 'string') {
                    const trimmed = rawValue.trim();
                    if (trimmed.length === 0 || Number.isNaN(Date.parse(trimmed))) {
                        throw new Error(`Invalid date string filter value '${rawValue}' for field '${fieldInfo.Name}'.`);
                    }
                    return trimmed;
                }
                if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
                    const d = new Date(rawValue);
                    if (Number.isNaN(d.getTime())) {
                        throw new Error(`Invalid date timestamp filter value for field '${fieldInfo.Name}'.`);
                    }
                    return state.literalMode ? d.toISOString() : d;
                }
                throw new Error(`Invalid date filter value for field '${fieldInfo.Name}'.`);
            }
            default: {
                if (rawValue == null) {
                    throw new Error(`Filter value for field '${fieldInfo.Name}' cannot be null or undefined.`);
                }
                if (rawValue instanceof Date) {
                    if (Number.isNaN(rawValue.getTime())) {
                        throw new Error(`Invalid Date filter value for field '${fieldInfo.Name}'.`);
                    }
                    return rawValue.toISOString();
                }
                return String(rawValue);
            }
        }
    }

    private static formatLiteralScalar(
        coerced: RunViewParameterScalar,
        fieldInfo: EntityFieldInfo,
        dialect: SQLDialect,
    ): string {
        if (coerced === null) {
            return dialect.NullLiteral;
        }
        const tsTypeLower = CompositeFilterSQLCompiler.normalizedTSType(fieldInfo);
        if (tsTypeLower === 'boolean' || typeof coerced === 'boolean') {
            return dialect.BooleanLiteral(Boolean(coerced));
        }
        if (tsTypeLower === 'number' || typeof coerced === 'number') {
            const num = typeof coerced === 'number' ? coerced : Number(coerced);
            if (!Number.isFinite(num)) {
                throw new Error(`Invalid numeric filter literal for field '${fieldInfo.Name}'.`);
            }
            return String(num);
        }
        const text = coerced instanceof Date ? coerced.toISOString() : String(coerced);
        if (fieldInfo.NeedsQuotes === false) {
            const num = Number(text);
            if (!Number.isFinite(num)) {
                throw new Error(`Invalid unquoted filter literal for field '${fieldInfo.Name}'.`);
            }
            return String(num);
        }
        const prefix = dialect.StringLiteralPrefix(text);
        return `${prefix}${dialect.QuoteStringLiteral(text)}`;
    }

    private static allocateParameter(value: RunViewParameterValue, state: CompileState): string {
        const paramName = `${state.parameterPrefix}${state.nextIndex++}`;
        state.parameters[paramName] = value;
        return `@${paramName}`;
    }
}

interface ResolvedHopMetadata {
    kind: 'reverse' | 'forward' | 'polymorphic';
    targetEntity: EntityInfo;
    targetDeniedFields: ReadonlySet<string>;
    targetJoinField: EntityFieldInfo;
    parentKeyField: EntityFieldInfo;
    polymorphicEntityIdField?: string;
}

interface ScopeContext {
    entityInfo: EntityInfo;
    deniedFields: ReadonlySet<string>;
    qualifier: string;
    qualifyColumns: boolean;
    depth: number;
}

interface CompileState {
    platform: DatabasePlatform;
    dialect: SQLDialect;
    user?: UserInfo;
    parameterPrefix: string;
    nextIndex: number;
    maxInValues: number;
    allowSourcePrefix: boolean;
    coerceNullBooleanToFalse: boolean;
    parameters: RunViewParameters;
    literalMode: boolean;
    now: Date;
    timeZone?: string;
    entities: readonly EntityInfo[];
    maxRelatedDepth: number;
    nextRelatedAliasIndex: number;
    nextListAliasIndex: number;
    resolveEntityHopSecurity?: CompositeFilterSQLCompileOptions['resolveEntityHopSecurity'];
    validateListReference?: CompositeFilterSQLCompileOptions['validateListReference'];
    allowUnsecuredValidationOnly?: boolean;
}

/**
 * Produces a deterministic canonical JSON string for a structured filter, used by
 * `LocalCacheManager` RunView fingerprints and `ComputeUserViewFingerprintAsync`.
 * Returns `''` when the filter is empty or null.
 */
export function CanonicalCompositeFilterKey(
    filter: FilterNode | CompositeFilter | null | undefined,
): string {
    if (filter == null) return '';
    const descriptor: CompositeFilterDescriptor | null =
        filter instanceof CompositeFilter
            ? filter.ToDescriptor()
            : IsCompositeFilter(filter)
              ? filter
              : IsSimpleFilter(filter) || IsRelatedFilter(filter) || IsListFilter(filter)
                ? { logic: 'and' as FilterLogic, filters: [filter] }
                : null;
    if (!descriptor) return '';
    const normalized = canonicalizeGroup(descriptor);
    if (!normalized) return '';
    return JSON.stringify(normalized);
}

function canonicalizeGroup(group: CompositeFilterDescriptor): CompositeFilterDescriptor | null {
    if (!group || !Array.isArray(group.filters) || group.filters.length === 0) {
        return null;
    }
    const logic: FilterLogic = typeof group.logic === 'string' && group.logic.trim().toLowerCase() === 'or' ? 'or' : 'and';
    const children: FilterNode[] = [];
    for (const item of group.filters) {
        if (item == null) continue;
        if (IsCompositeFilter(item)) {
            const sub = canonicalizeGroup(item);
            if (sub) children.push(sub);
        } else if (IsSimpleFilter(item)) {
            const field = typeof item.field === 'string' ? item.field.trim() : '';
            if (!field) continue;
            const operator = (typeof item.operator === 'string' ? item.operator.trim().toLowerCase() : 'eq') as FilterOperator;
            const isNullOp = operator === 'isnull' || operator === 'isnotnull' || operator === 'isempty' || operator === 'isnotempty';
            children.push({
                field,
                operator,
                value: isNullOp ? null : canonicalizeValue(item.value),
            });
        } else if (IsRelatedFilter(item)) {
            const quantifier = item.quantifier === 'none' ? 'none' : 'any';
            const where = canonicalizeGroup(item.where) ?? { logic: 'and', filters: [] };
            children.push({
                related: canonicalizeValue(item.related) as RelatedFilterDescriptor['related'],
                quantifier,
                where,
            });
        } else if (IsListFilter(item)) {
            const listId = typeof item.list?.listId === 'string' ? item.list.listId.trim().toLowerCase() : '';
            if (!listId) continue;
            const quantifier = item.quantifier === 'none' ? 'none' : 'any';
            children.push({
                list: { listId },
                quantifier,
            });
        }
    }
    if (children.length === 0) return null;
    return { logic, filters: children };
}

function canonicalizeValue(value: unknown): unknown {
    if (value === undefined || value === null) return null;
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    if (Array.isArray(value)) {
        return value.map(canonicalizeValue);
    }
    if (typeof value === 'object') {
        const record = value as Record<string, unknown>;
        const sortedKeys = Object.keys(record).sort();
        const out: Record<string, unknown> = {};
        for (const k of sortedKeys) {
            out[k] = canonicalizeValue(record[k]);
        }
        return out;
    }
    return value;
}
