import { EntityInfo } from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import {
    CountSQLSelectKeywords,
    ExtractFromJoinTableAliases,
    ExtractSQLWrapperExists,
    ExtractTSQLParameterAndAliasRefs,
    SplitTopLevelSQLByKeyword,
    StripOuterSQLParens,
    type RLSEntityEnforcementRules,
    type RLSFilteredRoleBranchTransformInput,
    type RLSOperationType,
} from '@memberjunction/generic-database-provider';

const SQLSERVER_DIALECT = new SQLServerDialect();

/**
 * Branches with fewer than 2 `SELECT` subqueries stay inline unless a single subquery exceeds
 * {@link MAX_INLINE_SINGLE_SUBQUERY_CHARS}, preserving SARGable index seeks and join planning.
 */
const MIN_SELECT_COUNT_FOR_BARRIER = 2;

/**
 * Maximum character length for a single-`SELECT` subquery branch to remain inline without
 * wrapping in a non-inlineable compile barrier UDF.
 */
const MAX_INLINE_SINGLE_SUBQUERY_CHARS = 1200;

/**
 * Any cold disjunct containing at least this many `SELECT` subqueries is offloaded from the
 * parent barrier UDF into its own lazy child UDF (`_l<n>` / `_s<j>`) so SQL Server defers
 * compiling deep `LegacyRowFilter` or multi-hop attachment fan-outs until actually reached.
 */
const HEAVY_DISJUNCT_SELECT_THRESHOLD = 6;

/**
 * Maximum recursive barrier decomposition depth (`_b<idx>` -> `_l<n>` -> `_s<j>`), bounding
 * nesting while splitting large `Entity [te]` target trees into small leaf functions.
 */
const MAX_BARRIER_DEPTH = 3;

/** SQL Server max identifier length cap; leave room for deterministic hash truncation if needed. */
const MAX_TSQL_IDENTIFIER_SAFE_CHARS = 120;

export interface SQLServerCompileBarrierResult {
    /** Rewritten branch expression (`RoleMatchExpr AND (...)`), or `null` when kept inline. */
    readonly BranchExpr: string | null;
    /** Bottom-up (leaf-first) `CREATE OR ALTER FUNCTION ... RETURNS BIT WITH SCHEMABINDING` statements. */
    readonly HelperDefinitions: readonly string[];
    /** Names of all created helper scalar UDFs in bottom-up creation order. */
    readonly HelperNames: readonly string[];
}

interface CompileBarrierContext {
    readonly Entity: EntityInfo;
    readonly Rules: RLSEntityEnforcementRules;
    readonly OpSuffix: string;
    readonly SchemaQ: string;
    readonly TableIdent: string;
    readonly AllEntities: readonly EntityInfo[];
    readonly ColumnSQLTypes?: Readonly<Record<string, string>>;
    readonly RuleHash: string;
    readonly RewriteMSTVF: (sql: string) => string;
    readonly InjectStartupGuard: (sql: string, guardExpr: string) => string;
    readonly HelperDefs: string[];
    readonly HelperNames: string[];
}

function quoteTSQLIdent(name: string): string {
    return `[${name.replace(/\]/g, ']]')}]`;
}

function sanitizeIdent(name: string): string {
    return name.replace(/[^A-Za-z0-9_]/g, '_');
}

function sanitizeParam(name: string): string {
    return name.replace(/[^A-Za-z0-9_]/g, '_');
}

function fnv1aHex8(input: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

/**
 * Formats a deterministic helper function name that ALWAYS preserves the exact
 * `fn_rls_h_<TableIdent>_<opSuffix>_` prefix so catalog introspection and integrity digest
 * queries match helpers without colliding across prefix-sharing tables (e.g. `Artifact` vs
 * `ArtifactVersion`).
 */
export function BuildSQLServerBarrierHelperName(
    tableIdent: string,
    opSuffix: string,
    lineageSuffix: string
): string {
    const raw = `fn_rls_h_${tableIdent}_${opSuffix}_${lineageSuffix}`;
    if (raw.length <= MAX_TSQL_IDENTIFIER_SAFE_CHARS) {
        return raw;
    }
    const prefix = `fn_rls_h_${tableIdent}_${opSuffix}_`;
    const budget = Math.max(8, MAX_TSQL_IDENTIFIER_SAFE_CHARS - prefix.length - 9);
    const tail = lineageSuffix.slice(0, budget);
    return `${prefix}${tail}_${fnv1aHex8(raw)}`;
}

/**
 * Resolves a T-SQL column type from an `EntityInfo` and field name using MJ Field metadata.
 */
export function ResolveTSQLColumnTypeForEntity(
    entity: EntityInfo | undefined,
    columnName: string,
    overrideMap?: Readonly<Record<string, string>>
): string {
    const override = overrideMap?.[columnName.toLowerCase()];
    if (override) {
        return override;
    }
    const field = (entity?.Fields ?? []).find(f => (f.Name ?? '').toLowerCase() === columnName.toLowerCase());
    if (field?.SQLFullType && field.SQLFullType.trim().length > 0) {
        return field.SQLFullType.trim();
    }
    if (field?.Type && field.Type.trim().length > 0) {
        const baseType = field.Type.trim().toLowerCase();
        if (baseType === 'nvarchar' || baseType === 'varchar') {
            const len = field.Length && field.Length > 0 ? String(field.Length) : 'MAX';
            return `${field.Type.trim().toUpperCase()}(${len})`;
        }
        if (baseType === 'nchar' || baseType === 'char') {
            if (field.Length && field.Length > 0) {
                return `${field.Type.trim().toUpperCase()}(${field.Length})`;
            }
            return baseType === 'nchar' ? 'NVARCHAR(MAX)' : 'VARCHAR(MAX)';
        }
        return field.Type.trim().toUpperCase();
    }
    return inferFallbackTSQLTypeFromName(columnName);
}

function inferFallbackTSQLTypeFromName(paramOrColName: string): string {
    const lower = paramOrColName.toLowerCase();
    if (lower === 'id' || lower.endsWith('id') || lower.endsWith('uuid')) {
        return 'UNIQUEIDENTIFIER';
    }
    return 'NVARCHAR(MAX)';
}

function mapColumnValueKindToTSQLType(kind: string | undefined, colName: string): string {
    switch (kind) {
        case 'uuid':
            return 'UNIQUEIDENTIFIER';
        case 'boolean':
            return 'BIT';
        case 'numeric':
            return 'DECIMAL(38, 10)';
        case 'datetime':
            return 'DATETIMEOFFSET';
        case 'text':
            return 'NVARCHAR(MAX)';
        default:
            return inferFallbackTSQLTypeFromName(colName);
    }
}

function buildRelationMap(entities: readonly EntityInfo[]): ReadonlyMap<string, EntityInfo> {
    const map = new Map<string, EntityInfo>();
    for (const e of entities) {
        const s = (e.SchemaName ?? '').trim().toLowerCase();
        const t = (e.BaseTable ?? '').trim().toLowerCase();
        if (!t) {
            continue;
        }
        if (s) {
            map.set(`${s}.${t}`, e);
        }
        if (!map.has(t)) {
            map.set(t, e);
        }
    }
    return map;
}

/**
 * Extracts `[schema].[Table] [alias]` / `[schema].[Table] AS [alias]` bindings from a `FROM`/`JOIN`
 * SQL fragment via `SqlTokens.Lex` so inner disjunct extraction ALWAYS binds `[alias].[Col]` to
 * typed UDF parameters (falling back to name-based SQL typing even if a joined table is absent from
 * `relationMap`).
 */
function parseFromJoinAliasEntities(
    fromJoinSQL: string,
    relationMap: ReadonlyMap<string, EntityInfo>
): Map<string, EntityInfo | null> {
    const aliases = new Map<string, EntityInfo | null>();
    for (const ref of ExtractFromJoinTableAliases(fromJoinSQL, SQLSERVER_DIALECT)) {
        const schema = (ref.Schema ?? '').trim().toLowerCase();
        const table = ref.Table.trim().toLowerCase();
        const alias = ref.Alias.trim().toLowerCase();
        if (!alias) {
            continue;
        }
        const entity = (schema ? relationMap.get(`${schema}.${table}`) : undefined) ?? relationMap.get(table) ?? null;
        aliases.set(alias, entity);
    }
    return aliases;
}

function resolveISAParentColumnType(
    alias: string,
    colName: string,
    rules: RLSEntityEnforcementRules,
    relationMap: ReadonlyMap<string, EntityInfo>
): string {
    const isaMatch = /^_isa_(\d+)$/i.exec(alias);
    if (isaMatch && rules.EntitySchema.ParentChain) {
        const idx = Number(isaMatch[1]);
        const parentSchema = rules.EntitySchema.ParentChain[idx];
        if (parentSchema) {
            const key = `${parentSchema.SchemaName.toLowerCase()}.${parentSchema.BaseTable.toLowerCase()}`;
            const parentEntity = relationMap.get(key) ?? relationMap.get(parentSchema.BaseTable.toLowerCase());
            if (parentEntity) {
                return ResolveTSQLColumnTypeForEntity(parentEntity, colName);
            }
            const colKind = parentSchema.ColumnTypes?.[colName.toLowerCase()];
            return mapColumnValueKindToTSQLType(colKind, colName);
        }
    }
    return inferFallbackTSQLTypeFromName(colName);
}

/**
 * Selects the strongest disjunctive conjunct (most `SELECT`s, `>= 2` OR branches) inside a wrapper
 * `WHERE` clause when all sibling conjuncts are scalar/join guards (`0 SELECT`s), so `EXISTS` can
 * safely distribute over its inner OR branches.
 */
function findDistributableDisjunctiveConjunct(
    conjuncts: readonly string[]
): { readonly TargetIndex: number; readonly Disjuncts: readonly string[]; readonly PrefixConjuncts: readonly string[] } | null {
    let bestIdx = -1;
    let bestDisjuncts: string[] = [];
    let bestSelects = -1;

    for (let i = 0; i < conjuncts.length; i++) {
        const disjuncts = SplitTopLevelSQLByKeyword(conjuncts[i], 'OR', SQLSERVER_DIALECT);
        if (disjuncts.length < 2) {
            continue;
        }
        const selects = CountSQLSelectKeywords(conjuncts[i], SQLSERVER_DIALECT);
        if (selects > bestSelects) {
            bestSelects = selects;
            bestIdx = i;
            bestDisjuncts = disjuncts;
        }
    }

    if (bestIdx === -1) {
        return null;
    }

    const prefixConjuncts = conjuncts.filter((_, idx) => idx !== bestIdx);
    const prefixHasSelect = prefixConjuncts.some(c => CountSQLSelectKeywords(c, SQLSERVER_DIALECT) > 0);
    if (prefixHasSelect) {
        return null;
    }

    return {
        TargetIndex: bestIdx,
        Disjuncts: bestDisjuncts,
        PrefixConjuncts: prefixConjuncts,
    };
}

/**
 * Maximum character length for a hoisted `0-SELECT` scalar guard to be emitted BOTH as a SARGable
 * outer `AND (<guard>)` predicate AND inside `CASE WHEN (<startup> AND (<guard>))` when all
 * sibling subquery conjuncts are barrier-only (avoids duplicating long `NOT IN (...)` lists).
 */
const MAX_DUPLICATED_SCALAR_GUARD_CHARS = 500;

/**
 * Recursively flattens parenthesized top-level `AND` conjunctions (e.g. `((A AND B) AND C)`)
 * into a flat ordered list of conjuncts.
 */
function flattenTopLevelAndConjuncts(expr: string): string[] {
    const parts = SplitTopLevelSQLByKeyword(expr, 'AND', SQLSERVER_DIALECT);
    if (parts.length <= 1) {
        return parts;
    }
    const flat: string[] = [];
    for (const p of parts) {
        const nested = flattenTopLevelAndConjuncts(p);
        if (nested.length > 1) {
            flat.push(...nested);
        } else {
            flat.push(p);
        }
    }
    return flat;
}

/**
 * Splits a single cold disjunct into `(cheapScalarConjuncts, heavyTailExpr)` when its top-level
 * conjunction starts with `0-SELECT` scalar guards (e.g. `AnchorType IS NOT NULL AND LinkedEntityID IS NOT NULL`),
 * allowing parent barriers to short-circuit cleanly inside nested `CASE WHEN` BEFORE calling the child UDF.
 */
function splitConjunctPrecheck(expr: string): { readonly PrecheckExpr: string | null; readonly TailExpr: string } {
    const conjuncts = flattenTopLevelAndConjuncts(expr);
    if (conjuncts.length < 2) {
        return { PrecheckExpr: null, TailExpr: StripOuterSQLParens(expr, SQLSERVER_DIALECT) };
    }
    const cheap: string[] = [];
    const heavy: string[] = [];
    for (const c of conjuncts) {
        if (CountSQLSelectKeywords(c, SQLSERVER_DIALECT) === 0 && heavy.length === 0) {
            cheap.push(c);
        } else {
            heavy.push(c);
        }
    }
    if (cheap.length === 0 || heavy.length === 0) {
        return { PrecheckExpr: null, TailExpr: StripOuterSQLParens(expr, SQLSERVER_DIALECT) };
    }
    return {
        PrecheckExpr: cheap.map(c => `(${c})`).join(' AND '),
        TailExpr: heavy.length === 1 ? StripOuterSQLParens(heavy[0], SQLSERVER_DIALECT) : heavy.map(c => `(${c})`).join(' AND '),
    };
}

function buildTypeResolverForScope(
    ctx: CompileBarrierContext,
    relationMap: ReadonlyMap<string, EntityInfo>,
    outerParamTypes: ReadonlyMap<string, string>,
    aliasEntities: ReadonlyMap<string, EntityInfo | null>
): {
    readonly ParamTypes: Map<string, string>;
    readonly ResolveParamType: (paramName: string) => string;
    readonly ResolveAliasType: (alias: string, colName: string) => string;
} {
    const paramTypes = new Map<string, string>(outerParamTypes);
    for (const f of ctx.Entity.Fields ?? []) {
        const paramKey = sanitizeParam(f.Name).toLowerCase();
        if (!paramTypes.has(paramKey)) {
            paramTypes.set(paramKey, ResolveTSQLColumnTypeForEntity(ctx.Entity, f.Name, ctx.ColumnSQLTypes));
        }
    }

    const resolveParamType = (paramName: string): string => {
        const found = paramTypes.get(paramName.toLowerCase());
        return found ?? inferFallbackTSQLTypeFromName(paramName);
    };

    const resolveAliasType = (alias: string, colName: string): string => {
        const aliasLower = alias.toLowerCase();
        if (aliasLower.startsWith('_isa_')) {
            return resolveISAParentColumnType(alias, colName, ctx.Rules, relationMap);
        }
        if (aliasLower === '__mj_rls_outer__') {
            return ResolveTSQLColumnTypeForEntity(ctx.Entity, colName, ctx.ColumnSQLTypes);
        }
        const matched = aliasEntities.get(aliasLower);
        if (matched) {
            return ResolveTSQLColumnTypeForEntity(matched, colName);
        }
        return inferFallbackTSQLTypeFromName(colName);
    };

    return { ParamTypes: paramTypes, ResolveParamType: resolveParamType, ResolveAliasType: resolveAliasType };
}

/**
 * Emits a `WITH SCHEMABINDING` scalar barrier UDF that guarantees `is_inlineable = 0` via the
 * lightweight `@__mj_nb` WHILE-guard (zero tempdb/memory overhead, zero SQL Server inlining) and
 * returns `CAST(1 AS BIT)` / `CAST(0 AS BIT)`. Children are recursively emitted bottom-up first.
 */
function compileBarrierUDF(
    ctx: CompileBarrierContext,
    relationMap: ReadonlyMap<string, EntityInfo>,
    lineageSuffix: string,
    rawBodyPredExpr: string,
    depth: number,
    outerParamTypes: ReadonlyMap<string, string>,
    enclosingAliasEntities: ReadonlyMap<string, EntityInfo | null>
): {
    readonly FnName: string;
    readonly CallArgs: readonly string[];
    readonly RewrittenAtCaller: string;
} {
    const scopeAliases = new Set<string>(['__mj_rls_outer__', ...enclosingAliasEntities.keys()]);
    const extracted = ExtractTSQLParameterAndAliasRefs(
        rawBodyPredExpr,
        scopeAliases,
        ['_isa_'],
        SQLSERVER_DIALECT
    );
    const scopeResolver = buildTypeResolverForScope(ctx, relationMap, outerParamTypes, enclosingAliasEntities);

    const paramDecls: string[] = [];
    const callArgs: string[] = [];
    const childParamTypes = new Map<string, string>(scopeResolver.ParamTypes);
    const declaredLower = new Set<string>();

    for (const pName of extracted.ParamNames) {
        const lower = pName.toLowerCase();
        if (declaredLower.has(lower)) {
            continue;
        }
        declaredLower.add(lower);
        const sqlType = scopeResolver.ResolveParamType(pName);
        childParamTypes.set(lower, sqlType);
        paramDecls.push(`@${pName} ${sqlType}`);
        callArgs.push(`@${pName}`);
    }
    for (const ref of extracted.AliasColumns) {
        const lower = ref.ArgName.toLowerCase();
        if (declaredLower.has(lower)) {
            continue;
        }
        declaredLower.add(lower);
        const sqlType = scopeResolver.ResolveAliasType(ref.Alias, ref.Column);
        childParamTypes.set(lower, sqlType);
        paramDecls.push(`@${ref.ArgName} ${sqlType}`);
        callArgs.push(ref.CallExpr);
    }

    const fnName = BuildSQLServerBarrierHelperName(ctx.TableIdent, ctx.OpSuffix, lineageSuffix);
    const fnQ = `${ctx.SchemaQ}.${quoteTSQLIdent(fnName)}`;
    const bodyText = extracted.RewrittenSQL;
    const innerStatements = buildUDFReturnStatements(
        ctx,
        relationMap,
        lineageSuffix,
        bodyText,
        depth,
        childParamTypes
    );

    const ddl = [
        `CREATE OR ALTER FUNCTION ${fnQ}(${paramDecls.join(', ')})`,
        `RETURNS BIT`,
        `WITH SCHEMABINDING`,
        `AS`,
        `-- @mj-rls-rule-hash: ${ctx.RuleHash}`,
        `BEGIN`,
        `    DECLARE @__mj_nb TINYINT = 0;`,
        `    WHILE @__mj_nb = 1 SET @__mj_nb = 0;`,
        innerStatements,
        `END;`,
    ].join('\n');

    ctx.HelperNames.push(fnName);
    ctx.HelperDefs.push(ddl);

    return {
        FnName: fnName,
        CallArgs: callArgs,
        RewrittenAtCaller: `${fnQ}(${callArgs.join(', ')})`,
    };
}

function buildUDFReturnStatements(
    ctx: CompileBarrierContext,
    relationMap: ReadonlyMap<string, EntityInfo>,
    lineageSuffix: string,
    bodyExpr: string,
    depth: number,
    paramTypes: ReadonlyMap<string, string>
): string {
    const cleanExpr = StripOuterSQLParens(bodyExpr, SQLSERVER_DIALECT);

    // Try wrapper decomposition (`EXISTS (SELECT 1 FROM <join> WHERE <prefix> AND (<ORs>))`) inside the UDF too
    // so multi-arm EXISTS chains (`File -> FileEntityRecordLink -> Entity [te]`, `ConversationDetail -> Conversation`)
    // evaluate in ONE join seek with lazy `_l`/`_s` sub-barriers for any heavy `>= 6 SELECT` arms.
    const wrapper = ExtractSQLWrapperExists(cleanExpr, SQLSERVER_DIALECT);
    if (wrapper) {
        const split = findDistributableDisjunctiveConjunct(wrapper.Conjuncts);
        if (split) {
            const prefixExpr = split.PrefixConjuncts.map(c => `(${c})`).join(' AND ');
            const wrapperAliases = parseFromJoinAliasEntities(wrapper.FromJoinSQL, relationMap);
            const whenArms: string[] = [];
            let subIdx = 0;

            for (const d of split.Disjuncts) {
                const selects = CountSQLSelectKeywords(d, SQLSERVER_DIALECT);
                if (selects >= HEAVY_DISJUNCT_SELECT_THRESHOLD && depth < MAX_BARRIER_DEPTH) {
                    const { PrecheckExpr, TailExpr } = splitConjunctPrecheck(d);
                    const subSuffix = `${lineageSuffix}_${depth === 1 ? 'l' : 's'}${subIdx++}`;
                    const child = compileBarrierUDF(
                        ctx,
                        relationMap,
                        subSuffix,
                        TailExpr,
                        depth + 1,
                        paramTypes,
                        wrapperAliases
                    );
                    if (PrecheckExpr) {
                        whenArms.push(
                            `WHEN (CASE WHEN (${PrecheckExpr}) THEN ${child.RewrittenAtCaller} ELSE CAST(0 AS BIT) END = 1) THEN CAST(1 AS BIT)`
                        );
                    } else {
                        whenArms.push(`WHEN (${child.RewrittenAtCaller} = 1) THEN CAST(1 AS BIT)`);
                    }
                } else {
                    whenArms.push(`WHEN (${ctx.RewriteMSTVF(d)}) THEN CAST(1 AS BIT)`);
                }
            }

            return [
                `    DECLARE @__mj_hit BIT = CAST(0 AS BIT);`,
                `    SELECT TOP (1) @__mj_hit = CAST(1 AS BIT)`,
                `    FROM ${wrapper.FromJoinSQL}`,
                `    WHERE (${prefixExpr})`,
                `      AND CASE`,
                ...whenArms.map(w => `          ${w}`),
                `          ELSE CAST(0 AS BIT)`,
                `      END = 1;`,
                `    IF @__mj_hit = 1`,
                `        RETURN CAST(1 AS BIT);`,
                `    RETURN CAST(0 AS BIT);`,
            ].join('\n');
        }
    }

    // Split top-level `OR` branches inside the scalar UDF into sequential `IF (...) RETURN 1;` arms.
    const disjuncts = SplitTopLevelSQLByKeyword(cleanExpr, 'OR', SQLSERVER_DIALECT);
    if (disjuncts.length === 1) {
        const andResult = tryBuildUDFAndReturnStatements(
            ctx,
            relationMap,
            lineageSuffix,
            cleanExpr,
            depth,
            paramTypes
        );
        if (andResult) {
            return andResult;
        }
    }

    const statements: string[] = [];
    let subIdx = 0;
    const emptyAliasMap = new Map<string, EntityInfo | null>();

    for (const d of disjuncts) {
        const selects = CountSQLSelectKeywords(d, SQLSERVER_DIALECT);
        if (selects >= HEAVY_DISJUNCT_SELECT_THRESHOLD && depth < MAX_BARRIER_DEPTH && disjuncts.length > 1) {
            const { PrecheckExpr, TailExpr } = splitConjunctPrecheck(d);
            const subSuffix = `${lineageSuffix}_${depth === 1 ? 'l' : 's'}${subIdx++}`;
            const child = compileBarrierUDF(
                ctx,
                relationMap,
                subSuffix,
                TailExpr,
                depth + 1,
                paramTypes,
                emptyAliasMap
            );
            if (PrecheckExpr) {
                statements.push(
                    `    IF (${PrecheckExpr})\n    BEGIN\n        IF (${child.RewrittenAtCaller} = 1)\n            RETURN CAST(1 AS BIT);\n    END`
                );
            } else {
                statements.push(`    IF (${child.RewrittenAtCaller} = 1)\n        RETURN CAST(1 AS BIT);`);
            }
        } else {
            statements.push(`    IF (${ctx.RewriteMSTVF(d)})\n        RETURN CAST(1 AS BIT);`);
        }
    }

    statements.push(`    RETURN CAST(0 AS BIT);`);
    return statements.join('\n');
}

/**
 * Decomposes a top-level `AND` conjunction inside a scalar barrier UDF into fail-fast sequential
 * 3VL-safe checks (`IF (... = 0) RETURN CAST(0 AS BIT);`), offloading heavy conjuncts (`>= 6 SELECT`s)
 * into lazy child `_l`/`_s` UDFs so conjunctions never stay monolithic inside `_b0`.
 */
function tryBuildUDFAndReturnStatements(
    ctx: CompileBarrierContext,
    relationMap: ReadonlyMap<string, EntityInfo>,
    lineageSuffix: string,
    cleanExpr: string,
    depth: number,
    paramTypes: ReadonlyMap<string, string>
): string | null {
    if (depth >= MAX_BARRIER_DEPTH) {
        return null;
    }
    const conjuncts = flattenTopLevelAndConjuncts(cleanExpr);
    if (conjuncts.length < 2) {
        return null;
    }

    const scalarGuards: string[] = [];
    const subqueryConjuncts: string[] = [];
    for (const c of conjuncts) {
        if (CountSQLSelectKeywords(c, SQLSERVER_DIALECT) === 0) {
            scalarGuards.push(c);
        } else {
            subqueryConjuncts.push(c);
        }
    }

    const hasHeavyConjunct = subqueryConjuncts.some(
        c => CountSQLSelectKeywords(c, SQLSERVER_DIALECT) >= HEAVY_DISJUNCT_SELECT_THRESHOLD
    );
    if (!hasHeavyConjunct) {
        return null;
    }

    const statements: string[] = [];
    if (scalarGuards.length > 0) {
        const guardExpr = scalarGuards.map(g => `(${g})`).join(' AND ');
        statements.push(
            `    IF (CASE WHEN (${ctx.RewriteMSTVF(guardExpr)}) THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END = 0)\n        RETURN CAST(0 AS BIT);`
        );
    }

    let subIdx = 0;
    const emptyAliasMap = new Map<string, EntityInfo | null>();
    for (const c of subqueryConjuncts) {
        const selects = CountSQLSelectKeywords(c, SQLSERVER_DIALECT);
        if (selects >= HEAVY_DISJUNCT_SELECT_THRESHOLD && depth < MAX_BARRIER_DEPTH) {
            const subSuffix = `${lineageSuffix}_${depth === 1 ? 'l' : 's'}${subIdx++}`;
            const child = compileBarrierUDF(
                ctx,
                relationMap,
                subSuffix,
                StripOuterSQLParens(c, SQLSERVER_DIALECT),
                depth + 1,
                paramTypes,
                emptyAliasMap
            );
            statements.push(`    IF (ISNULL(${child.RewrittenAtCaller}, CAST(0 AS BIT)) <> 1)\n        RETURN CAST(0 AS BIT);`);
        } else {
            statements.push(
                `    IF (CASE WHEN (${ctx.RewriteMSTVF(c)}) THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END = 0)\n        RETURN CAST(0 AS BIT);`
            );
        }
    }

    statements.push(`    RETURN CAST(1 AS BIT);`);
    return statements.join('\n');
}

function buildFastOrBarrierPredicateExpr(
    guardExpr: string,
    inlineFastExpr: string | null,
    barrierCallExpr: string
): string {
    const coldCaseExpr =
        guardExpr.length > 0
            ? inlineFastExpr
                ? `CASE\n            WHEN (${inlineFastExpr}) THEN CAST(0 AS BIT)\n            WHEN (${guardExpr}) THEN ${barrierCallExpr}\n            ELSE CAST(0 AS BIT)\n        END = 1`
                : `CASE\n            WHEN (${guardExpr}) THEN ${barrierCallExpr}\n            ELSE CAST(0 AS BIT)\n        END = 1`
            : inlineFastExpr
                ? `CASE\n            WHEN (${inlineFastExpr}) THEN CAST(0 AS BIT)\n            ELSE ${barrierCallExpr}\n        END = 1`
                : `${barrierCallExpr} = 1`;

    if (inlineFastExpr) {
        return `(\n    (${inlineFastExpr})\n    OR ${coldCaseExpr}\n)`;
    }
    return `(\n    ${coldCaseExpr}\n)`;
}

function buildOuterFastOrBarrierBranchExpr(
    roleMatchExpr: string,
    startupGuardExpr: string,
    inlineFastExpr: string | null,
    barrierCallExpr: string
): string {
    return `${roleMatchExpr}\nAND ${buildFastOrBarrierPredicateExpr(startupGuardExpr, inlineFastExpr, barrierCallExpr)}`;
}

/**
 * Attempts Strategy 1 wrapper decomposition on a single `EXISTS (SELECT ...)` or `col IN (SELECT ...)`
 * expression, splitting `0-SELECT` inner disjuncts onto an inline 1-hop fast path and compiling
 * remaining cold disjuncts into a barrier UDF tree.
 */
function tryCompileWrapperFastAndBarrier(
    ctx: CompileBarrierContext,
    relationMap: ReadonlyMap<string, EntityInfo>,
    lineagePrefix: string,
    expr: string,
    inlineStartupGuardExpr: string,
    rootParamTypes: ReadonlyMap<string, string>
): { readonly InlineFastExpr: string | null; readonly BarrierCallExpr: string } | null {
    const wrapper = ExtractSQLWrapperExists(expr, SQLSERVER_DIALECT);
    if (!wrapper) {
        return null;
    }
    const split = findDistributableDisjunctiveConjunct(wrapper.Conjuncts);
    if (!split) {
        return null;
    }

    const fastDisjuncts: string[] = [];
    const coldDisjuncts: string[] = [];
    for (const d of split.Disjuncts) {
        if (CountSQLSelectKeywords(d, SQLSERVER_DIALECT) === 0) {
            fastDisjuncts.push(d);
        } else {
            coldDisjuncts.push(d);
        }
    }
    if (coldDisjuncts.length === 0) {
        return null;
    }

    const prefixExpr = split.PrefixConjuncts.map(c => `(${c})`).join(' AND ');
    let inlineFastExpr: string | null = null;
    if (fastDisjuncts.length > 0) {
        const fastOr = fastDisjuncts.length === 1 ? fastDisjuncts[0] : fastDisjuncts.map(d => `(${d})`).join(' OR ');
        const rawFastWrapper = `EXISTS (SELECT 1 FROM ${wrapper.FromJoinSQL} WHERE (${prefixExpr}) AND (${fastOr}))`;
        inlineFastExpr = ctx.InjectStartupGuard(ctx.RewriteMSTVF(rawFastWrapper), inlineStartupGuardExpr);
    }

    const coldInnerOr = coldDisjuncts.length === 1 ? coldDisjuncts[0] : coldDisjuncts.map(d => `(${d})`).join(' OR ');
    const coldWrapperSQL = `EXISTS (SELECT 1 FROM ${wrapper.FromJoinSQL} WHERE (${prefixExpr}) AND (${coldInnerOr}))`;
    const helper = compileBarrierUDF(
        ctx,
        relationMap,
        lineagePrefix,
        coldWrapperSQL,
        1,
        rootParamTypes,
        new Map<string, EntityInfo | null>()
    );
    return { InlineFastExpr: inlineFastExpr, BarrierCallExpr: helper.RewrittenAtCaller };
}

/**
 * Decomposes a top-level `AND` conjunction (e.g. `ConversationDetail` Create/Update/Delete,
 * `FileEntityRecordLink` Read, `RecordArtifact` Read, `CollectionArtifact` Read/Create/Update) by:
 * 1. Hoisting `0-SELECT` scalar guards into caller prechecks (`CASE WHEN (<startup> AND (<guards>))`)
 *    so non-matching rows short-circuit with zero UDF invocation.
 * 2. Decomposing each heavy `EXISTS` / `IN (SELECT ...)` conjunct recursively into fast-path +
 *    `_b`/`_l`/`_s` barrier UDFs while leaving compact single-SELECT conjuncts inline.
 */
function tryCompileTopLevelAndBranch(
    ctx: CompileBarrierContext,
    relationMap: ReadonlyMap<string, EntityInfo>,
    branchPrefix: string,
    input: RLSFilteredRoleBranchTransformInput,
    rawExpr: string,
    rootParamTypes: ReadonlyMap<string, string>
): string | null {
    const andConjuncts = flattenTopLevelAndConjuncts(rawExpr);
    if (andConjuncts.length < 2) {
        return null;
    }

    const scalarGuards: string[] = [];
    const subqueryConjuncts: string[] = [];
    for (const c of andConjuncts) {
        if (CountSQLSelectKeywords(c, SQLSERVER_DIALECT) === 0) {
            scalarGuards.push(c);
        } else {
            subqueryConjuncts.push(c);
        }
    }
    if (subqueryConjuncts.length === 0) {
        return null;
    }

    const scalarGuardExpr =
        scalarGuards.length > 0
            ? ctx.RewriteMSTVF(scalarGuards.length === 1 ? scalarGuards[0] : scalarGuards.map(g => `(${g})`).join(' AND '))
            : null;
    const effectiveCaseGuard =
        input.StartupGuardExpr.length > 0 && scalarGuardExpr
            ? `${input.StartupGuardExpr} AND (${scalarGuardExpr})`
            : scalarGuardExpr
                ? `(${scalarGuardExpr})`
                : input.StartupGuardExpr;

    const compiledTerms: string[] = [];
    let hasInlineSubqueryTerm = false;
    const helpersBefore = ctx.HelperNames.length;

    for (let idx = 0; idx < subqueryConjuncts.length; idx++) {
        const conjunct = StripOuterSQLParens(subqueryConjuncts[idx], SQLSERVER_DIALECT);
        const selects = CountSQLSelectKeywords(conjunct, SQLSERVER_DIALECT);
        if (selects < MIN_SELECT_COUNT_FOR_BARRIER && conjunct.length <= MAX_INLINE_SINGLE_SUBQUERY_CHARS) {
            hasInlineSubqueryTerm = true;
            compiledTerms.push(`(${ctx.InjectStartupGuard(ctx.RewriteMSTVF(conjunct), input.StartupGuardExpr)})`);
            continue;
        }

        const termPrefix = subqueryConjuncts.length === 1 ? branchPrefix : `${branchPrefix}_c${idx}`;
        const wrapperCompiled = tryCompileWrapperFastAndBarrier(
            ctx,
            relationMap,
            termPrefix,
            conjunct,
            input.StartupGuardExpr,
            rootParamTypes
        );
        if (wrapperCompiled) {
            if (wrapperCompiled.InlineFastExpr) {
                hasInlineSubqueryTerm = true;
            }
            compiledTerms.push(
                buildFastOrBarrierPredicateExpr(
                    effectiveCaseGuard,
                    wrapperCompiled.InlineFastExpr,
                    wrapperCompiled.BarrierCallExpr
                )
            );
            continue;
        }

        const helper = compileBarrierUDF(
            ctx,
            relationMap,
            termPrefix,
            conjunct,
            1,
            rootParamTypes,
            new Map<string, EntityInfo | null>()
        );
        compiledTerms.push(buildFastOrBarrierPredicateExpr(effectiveCaseGuard, null, helper.RewrittenAtCaller));
    }

    if (ctx.HelperNames.length === helpersBefore) {
        return null;
    }

    const parts: string[] = [input.RoleMatchExpr];
    const emitOuterScalarGuard =
        scalarGuardExpr !== null &&
        (hasInlineSubqueryTerm || scalarGuardExpr.length <= MAX_DUPLICATED_SCALAR_GUARD_CHARS);
    if (emitOuterScalarGuard && scalarGuardExpr) {
        parts.push(`AND (${scalarGuardExpr})`);
    }
    if (compiledTerms.length === 1) {
        parts.push(`AND ${compiledTerms[0]}`);
    } else {
        parts.push(`AND (\n    ${compiledTerms.join('\n    AND ')}\n)`);
    }
    return parts.join('\n');
}

/**
 * Decomposes a single SQL Server filtered-role branch into inline fast-path predicates (`0 SELECT`
 * scalar checks or single-hop parent owner seeks) plus lazy non-inlineable `WITH SCHEMABINDING`
 * scalar compile-barrier UDFs for cold attachment / hierarchy / `Entity [te]` disjuncts.
 *
 * Returns `BranchExpr = null` when the branch is already compact (`< 2` `SELECT` subqueries and
 * `<= 1200` chars) so simple entities remain completely inline with zero UDF call overhead.
 */
export function BuildSQLServerCompiledBranchWithBarriers(
    input: RLSFilteredRoleBranchTransformInput,
    options: {
        readonly Operation: RLSOperationType;
        readonly OpSuffix: string;
        readonly SchemaName: string;
        readonly TableName: string;
        readonly RuleHash: string;
        readonly AllEntities?: readonly EntityInfo[];
        readonly ColumnSQLTypes?: Readonly<Record<string, string>>;
        readonly RewriteMSTVF: (sql: string) => string;
        readonly InjectStartupGuard: (sql: string, guardExpr: string) => string;
    }
): SQLServerCompileBarrierResult {
    const rawExpr = StripOuterSQLParens(input.FilterSQL, SQLSERVER_DIALECT);
    const totalSelects = CountSQLSelectKeywords(rawExpr, SQLSERVER_DIALECT);

    if (totalSelects < MIN_SELECT_COUNT_FOR_BARRIER) {
        if (totalSelects === 0 || rawExpr.length <= MAX_INLINE_SINGLE_SUBQUERY_CHARS) {
            return { BranchExpr: null, HelperDefinitions: [], HelperNames: [] };
        }
    }

    const schemaQ = quoteTSQLIdent(options.SchemaName);
    const tableIdent = sanitizeIdent(options.TableName);
    const ctx: CompileBarrierContext = {
        Entity: input.Entity,
        Rules: input.Rules,
        OpSuffix: options.OpSuffix,
        SchemaQ: schemaQ,
        TableIdent: tableIdent,
        AllEntities: options.AllEntities ?? [input.Entity],
        ColumnSQLTypes: options.ColumnSQLTypes,
        RuleHash: options.RuleHash,
        RewriteMSTVF: options.RewriteMSTVF,
        InjectStartupGuard: options.InjectStartupGuard,
        HelperDefs: [],
        HelperNames: [],
    };
    const relationMap = buildRelationMap(ctx.AllEntities);
    const rootParamTypes = new Map<string, string>();
    const branchPrefix = `b${input.BranchIndex}`;

    // Strategy 1: Parent-relation EXISTS / `IN (SELECT ...)` wrapper (e.g. ConversationDetail -> Conversation,
    // ArtifactVersion -> Artifact, ConversationDetailArtifact -> ConversationDetail -> Conversation).
    const wrapperCompiled = tryCompileWrapperFastAndBarrier(
        ctx,
        relationMap,
        branchPrefix,
        rawExpr,
        input.StartupGuardExpr,
        rootParamTypes
    );
    if (wrapperCompiled) {
        return {
            BranchExpr: buildOuterFastOrBarrierBranchExpr(
                input.RoleMatchExpr,
                input.StartupGuardExpr,
                wrapperCompiled.InlineFastExpr,
                wrapperCompiled.BarrierCallExpr
            ),
            HelperDefinitions: ctx.HelperDefs,
            HelperNames: ctx.HelperNames,
        };
    }

    // Strategy 2: Top-level OR disjuncts (e.g. Conversation, Artifact, File, Comment, FieldSuggestion).
    // When there is only 1 top-level OR branch, first attempt Strategy 3 (top-level AND conjunction
    // decomposition) so scalar guards hoist cleanly and heavy EXISTS/IN conjuncts decompose recursively.
    const topDisjuncts = SplitTopLevelSQLByKeyword(rawExpr, 'OR', SQLSERVER_DIALECT);
    if (topDisjuncts.length === 1) {
        const andBranchExpr = tryCompileTopLevelAndBranch(
            ctx,
            relationMap,
            branchPrefix,
            input,
            rawExpr,
            rootParamTypes
        );
        if (andBranchExpr) {
            return {
                BranchExpr: andBranchExpr,
                HelperDefinitions: ctx.HelperDefs,
                HelperNames: ctx.HelperNames,
            };
        }
        if (ctx.HelperNames.length === 0) {
            const andParts = flattenTopLevelAndConjuncts(rawExpr);
            const allSubqueriesCompact =
                andParts.length >= 2 &&
                andParts.every(
                    c =>
                        CountSQLSelectKeywords(c, SQLSERVER_DIALECT) < MIN_SELECT_COUNT_FOR_BARRIER &&
                        c.length <= MAX_INLINE_SINGLE_SUBQUERY_CHARS
                );
            if (allSubqueriesCompact) {
                return { BranchExpr: null, HelperDefinitions: [], HelperNames: [] };
            }
        }
    }
    const fastTop: string[] = [];
    const coldTop: string[] = [];
    for (const d of topDisjuncts) {
        if (CountSQLSelectKeywords(d, SQLSERVER_DIALECT) === 0) {
            fastTop.push(d);
        } else {
            coldTop.push(d);
        }
    }

    if (coldTop.length === 0) {
        return { BranchExpr: null, HelperDefinitions: [], HelperNames: [] };
    }

    const inlineFastExpr =
        fastTop.length > 0
            ? options.InjectStartupGuard(
                options.RewriteMSTVF(fastTop.length === 1 ? fastTop[0] : fastTop.map(d => `(${d})`).join(' OR ')),
                input.StartupGuardExpr
            )
            : null;
    const coldCombinedExpr = coldTop.length === 1 ? coldTop[0] : coldTop.map(d => `(${d})`).join(' OR ');
    const helper = compileBarrierUDF(
        ctx,
        relationMap,
        branchPrefix,
        coldCombinedExpr,
        1,
        rootParamTypes,
        new Map<string, EntityInfo | null>()
    );

    return {
        BranchExpr: buildOuterFastOrBarrierBranchExpr(
            input.RoleMatchExpr,
            input.StartupGuardExpr,
            inlineFastExpr,
            helper.RewrittenAtCaller
        ),
        HelperDefinitions: ctx.HelperDefs,
        HelperNames: ctx.HelperNames,
    };
}
