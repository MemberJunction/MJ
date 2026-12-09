import { EntityInfo, type DatabasePlatform } from '@memberjunction/core';
import {
    BuildRLSAllowedExpression,
    BuildRLSViewWrapperOuterColumnMap,
    ComputeRLSEntityRuleHash,
    DEFAULT_RLS_BYPASS_ROLE,
    FormatRLSOperationRoleSummary,
    IndentSQLBlock,
    RewriteRLSFilterWithOuterColumnMap,
    RLS_RULE_HASH_MARKER_PREFIX,
    SanitizeSQLBlockComment,
    SanitizeSQLLineComment,
    type IRowLevelSecurityEnforcementDriver,
    type RLSDialectPrimitives,
    type RLSEnforcementDDLOptions,
    type RLSEnforcementDriverCapabilities,
    type RLSEntityEnforcementRules,
    type RLSOperationEnforcementRule,
    type RLSOperationType,
} from '@memberjunction/generic-database-provider';

/**
 * Character threshold above which a SQL Server native RLS operation's filtered-role SQL is
 * isolated behind a companion `WITH SCHEMABINDING` multi-statement TVF (`fn_rls_<Table>_<op>_eval`).
 *
 * SQL Server requires the top-level security-policy predicate to be an inline TVF, which the query
 * optimizer flattens into every outer query plan. Polymorphic RecordAccess predicates (70–250 KB,
 * 40+ linked tables) otherwise burn 1–15+ s and 120–165 MB of compile memory per query and cause
 * multi-view queries (e.g. `QF8`) to time out. Isolating filtered-role evaluation behind an MSTVF
 * compiles each predicate once while preserving inline short-circuiting for bypass and exempt roles.
 */
export const SQLSERVER_RLS_COMPILE_BARRIER_THRESHOLD_CHARS = 16_000;

const SQLSERVER_RLS_CAPABILITIES: RLSEnforcementDriverCapabilities = Object.freeze({
    SupportsNativeBaseTableRLS: true,
    SupportsSelfReferenceInNativePolicy: false,
    SupportsSchemaBoundViews: true,
    SupportsBypassRole: true,
    SupportsSecurityInvokerViews: false,
});

const SQLSERVER_NORMALIZED_ROLE_IDS_EXPR =
    `N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N','`;

const SQLSERVER_RLS_PRIMITIVES: RLSDialectPrimitives = Object.freeze({
    Platform: 'sqlserver',
    RenderBypassRoleCheck: (bypassRoleName: string): string =>
        `IS_MEMBER(N'${escapeTSQLString(bypassRoleName)}') = 1`,
    RenderUserPresentCheck: (): string =>
        `NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'') IS NOT NULL`,
    RenderAnyRoleMatch: (roleIds: readonly string[]): string => {
        const checks = roleIds.map(
            id => `CHARINDEX(N',${escapeTSQLString(id.toLowerCase())},', ${SQLSERVER_NORMALIZED_ROLE_IDS_EXPR}) > 0`
        );
        return checks.length === 1 ? checks[0] : `(${checks.join(' OR ')})`;
    },
    RenderSingleRoleMatch: (roleId: string): string =>
        `CHARINDEX(N',${escapeTSQLString(roleId.toLowerCase())},', ${SQLSERVER_NORMALIZED_ROLE_IDS_EXPR}) > 0`,
    RenderNullSafeAllow: (expr: string): string =>
        `(\n${IndentSQLBlock(expr, 4)}\n)`,
    QuoteIdent: quoteTSQLIdent,
});

const SQLSERVER_OP_SPECS: ReadonlyArray<{
    readonly Op: RLSOperationType;
    readonly FnSuffix: string;
    readonly Clauses: ReadonlyArray<string>;
}> = Object.freeze([
    { Op: 'Read', FnSuffix: 'read', Clauses: ['ADD FILTER PREDICATE {fn} ON {tbl}'] },
    { Op: 'Create', FnSuffix: 'create', Clauses: ['ADD BLOCK PREDICATE {fn} ON {tbl} AFTER INSERT'] },
    {
        Op: 'Update',
        FnSuffix: 'update',
        Clauses: [
            'ADD BLOCK PREDICATE {fn} ON {tbl} BEFORE UPDATE',
            'ADD BLOCK PREDICATE {fn} ON {tbl} AFTER UPDATE',
        ],
    },
    { Op: 'Delete', FnSuffix: 'delete', Clauses: ['ADD BLOCK PREDICATE {fn} ON {tbl} BEFORE DELETE'] },
]);

/**
 * SQL Server implementation of {@link IRowLevelSecurityEnforcementDriver}.
 *
 * Emits ONLY SQL Server dialect DDL (`WITH SCHEMABINDING` inline TVFs, `CREATE SECURITY POLICY`
 * with `FILTER` + `BLOCK` predicates using 3-valued-logic-safe `CASE WHEN`, `vwX_Unfiltered` +
 * filtered `vwX` wrappers, and idempotent non-clustered indexes). All rollout, classification,
 * permission/deny compilation, and boolean expression building live in
 * `@memberjunction/generic-database-provider` and `@memberjunction/sql-parser`.
 */
export class SQLServerRLSEnforcementDriver implements IRowLevelSecurityEnforcementDriver {
    public readonly Platform: DatabasePlatform = 'sqlserver';
    public readonly Capabilities: RLSEnforcementDriverCapabilities = SQLSERVER_RLS_CAPABILITIES;

    public GenerateNativeEnforcement(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRole = options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE;
        const targetOps = options?.NativeOperations
            ? new Set<RLSOperationType>(options.NativeOperations)
            : new Set<RLSOperationType>(['Read', 'Create', 'Update', 'Delete']);
        const activeSpecs = SQLSERVER_OP_SPECS.filter(s => targetOps.has(s.Op));
        if (activeSpecs.length === 0) {
            return '';
        }

        const schemaQ = quoteTSQLIdent(rules.SchemaName);
        const tableQ = quoteTSQLIdent(rules.BaseTable);
        const policyName = `sp_rls_${sanitizeIdent(rules.BaseTable)}`;
        const policyQ = `${schemaQ}.${quoteTSQLIdent(policyName)}`;

        const paramCols = resolveTVFColumns(entity, rules);
        const paramDecls = paramCols.map(col => `@${sanitizeParam(col)} ${resolveTSQLColumnType(entity, col, options)}`);
        const paramArgs = paramCols.map(col => quoteTSQLIdent(col));
        const outerColMap: Record<string, string> = {};
        for (const col of paramCols) {
            outerColMap[col.toLowerCase()] = `@${sanitizeParam(col)}`;
        }

        // Map any IS-A parent columns to their joined parent table alias `_isa_<idx>.[Col]`.
        const parentJoinClauses: string[] = [];
        const pkCol = entity.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: IS-A parent-child join uses MJ single-column shared primary key
        const pkParam = `@${sanitizeParam(pkCol)}`;
        if (rules.RequiredParentJoins.length > 0 && rules.EntitySchema.ParentChain) {
            rules.EntitySchema.ParentChain.forEach((parent, idx) => {
                const parentKey = `${parent.SchemaName}.${parent.BaseTable}`;
                if (!rules.RequiredParentJoins.includes(parentKey)) {
                    return;
                }
                const alias = `_isa_${idx}`;
                parentJoinClauses.push(
                    `LEFT JOIN ${quoteTSQLIdent(parent.SchemaName)}.${quoteTSQLIdent(parent.BaseTable)} AS [${alias}] ` +
                    `ON [${alias}].${quoteTSQLIdent(parent.JoinColumn)} = ${pkParam}`
                );
                for (const col of parent.BaseTableColumns) {
                    if (!(col.toLowerCase() in outerColMap)) {
                        outerColMap[col.toLowerCase()] = `[${alias}].${quoteTSQLIdent(col)}`;
                    }
                }
            });
        }

        const safeEntityName = SanitizeSQLLineComment(rules.EntityName);
        const safeSchemaTable = SanitizeSQLLineComment(`${rules.SchemaName}.${rules.BaseTable}`);
        const ruleHash = options?.RuleHash ?? ComputeRLSEntityRuleHash(rules, bypassRole);
        const blocks: string[] = [];
        blocks.push(
            `-- Native SQL Server RLS enforcement for ${safeEntityName} (${safeSchemaTable}) [ops: ${activeSpecs.map(s => s.Op).join(', ')}]\n` +
            `-- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`
        );
        blocks.push(`DROP SECURITY POLICY IF EXISTS ${policyQ};`);

        const policyPredicates: string[] = [];
        const evalParamCallArgs = paramCols.map(col => `@${sanitizeParam(col)}`).join(', ');

        // Drop any outer TVFs and `_eval` MSTVFs for operations NOT in `targetOps` (for example,
        // when Read transitions from Native to a View wrapper while Create/Update/Delete remain
        // Native) so stale functions cannot linger or drift `MJ_RLS_IntegrityDigest`.
        for (const spec of SQLSERVER_OP_SPECS) {
            if (!targetOps.has(spec.Op)) {
                const inactiveFnQ = `${schemaQ}.${quoteTSQLIdent(`fn_rls_${sanitizeIdent(rules.BaseTable)}_${spec.FnSuffix}`)}`;
                const inactiveEvalFnQ = `${schemaQ}.${quoteTSQLIdent(`fn_rls_${sanitizeIdent(rules.BaseTable)}_${spec.FnSuffix}_eval`)}`;
                blocks.push(`DROP FUNCTION IF EXISTS ${inactiveFnQ};`);
                blocks.push(`DROP FUNCTION IF EXISTS ${inactiveEvalFnQ};`);
            }
        }

        for (const spec of activeSpecs) {
            const opRule = rules.Operations[spec.Op];
            const fnName = `fn_rls_${sanitizeIdent(rules.BaseTable)}_${spec.FnSuffix}`;
            const fnQ = `${schemaQ}.${quoteTSQLIdent(fnName)}`;
            const evalFnName = `${fnName}_eval`;
            const evalFnQ = `${schemaQ}.${quoteTSQLIdent(evalFnName)}`;
            const rawAllowedExpr = BuildRLSAllowedExpression(SQLSERVER_RLS_PRIMITIVES, {
                Entity: entity,
                Rules: rules,
                OperationRule: opRule,
                BypassRoleName: bypassRole,
                OuterColumnMap: outerColMap,
                PreserveViews: false,
            });
            const allowedExpr = RewriteEffectivePrincipalsViewToMSTVF(rawAllowedExpr, schemaQ);
            const roleSummary = FormatRLSOperationRoleSummary(opRule);

            // SQL Server FILTER and BLOCK predicates are BOTH positive-allow predicates:
            // returning a row ALLOWS the read/write; returning 0 rows HIDES (FILTER) or BLOCKS (BLOCK).
            const fromClause = parentJoinClauses.length > 0
                ? `\n    FROM (SELECT 1 AS [_rls_seed]) AS [_seed]\n    ${parentJoinClauses.join('\n    ')}`
                : '';

            const useCompileBarrier =
                opRule.HasAnyGrant &&
                opRule.FilteredRoles.length > 0 &&
                allowedExpr.length >= SQLSERVER_RLS_COMPILE_BARRIER_THRESHOLD_CHARS;

            if (useCompileBarrier) {
                const evalMstvfDDL = buildSQLServerCompileBarrierMSTVF({
                    evalFnQ,
                    paramDecls,
                    ruleHash,
                    safeEntityName,
                    op: spec.Op,
                    roleSummary,
                    opRule,
                    rules,
                    schemaQ,
                    outerColMap,
                    parentJoinClauses,
                });
                const wrapperAllowedExpr = buildSQLServerCompileBarrierWrapperExpr({
                    bypassRole,
                    opRule,
                    evalFnQ,
                    evalParamCallArgs,
                });
                // Drop existing outer inline TVF before re-creating the schema-bound `_eval` MSTVF
                // so warm `rls reconcile` runs never fail with a SCHEMABINDING dependency error.
                blocks.push(`DROP FUNCTION IF EXISTS ${fnQ};`);
                blocks.push(evalMstvfDDL);
                blocks.push(
                    [
                        `CREATE OR ALTER FUNCTION ${fnQ}(${paramDecls.join(', ')})`,
                        `RETURNS TABLE`,
                        `WITH SCHEMABINDING`,
                        `AS`,
                        `-- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`,
                        `-- Entity: ${safeEntityName} | Operation: ${spec.Op} | ${roleSummary}`,
                        `RETURN (`,
                        `    SELECT 1 AS [fn_rls_result]`,
                        `    WHERE`,
                        IndentSQLBlock(SQLSERVER_RLS_PRIMITIVES.RenderNullSafeAllow(wrapperAllowedExpr), 4),
                        `);`,
                    ].join('\n')
                );
            } else {
                blocks.push(
                    [
                        `CREATE OR ALTER FUNCTION ${fnQ}(${paramDecls.join(', ')})`,
                        `RETURNS TABLE`,
                        `WITH SCHEMABINDING`,
                        `AS`,
                        `-- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`,
                        `-- Entity: ${safeEntityName} | Operation: ${spec.Op} | ${roleSummary}`,
                        `RETURN (`,
                        `    SELECT 1 AS [fn_rls_result]${fromClause}`,
                        `    WHERE`,
                        IndentSQLBlock(SQLSERVER_RLS_PRIMITIVES.RenderNullSafeAllow(allowedExpr), 4),
                        `);`,
                    ].join('\n')
                );
                // Drop any prior compile-barrier `_eval` MSTVF if this operation shrank below threshold
                // so stale `_eval` functions cannot linger or cause integrity-digest drift.
                blocks.push(`DROP FUNCTION IF EXISTS ${evalFnQ};`);
            }

            const fnCall = `${fnQ}(${paramArgs.join(', ')})`;
            const tblRef = `${schemaQ}.${tableQ}`;
            for (const clauseTemplate of spec.Clauses) {
                policyPredicates.push(
                    `    ${clauseTemplate.replace('{fn}', () => fnCall).replace('{tbl}', () => tblRef)}`
                );
            }
        }

        blocks.push(
            [
                `CREATE SECURITY POLICY ${policyQ}`,
                policyPredicates.join(',\n'),
                `WITH (STATE = ON, SCHEMABINDING = ON);`,
            ].join('\n')
        );

        blocks.push(
            buildSQLServerIntegrityDigestBlock(rules.SchemaName, rules.BaseTable, policyName)
        );

        return blocks.join('\nGO\n');
    }

    public GenerateViewWrapper(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRole = options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE;
        const ruleHash = options?.RuleHash ?? ComputeRLSEntityRuleHash(rules, bypassRole);
        const schemaQ = quoteTSQLIdent(rules.SchemaName);
        const policyQ = `${schemaQ}.${quoteTSQLIdent(`sp_rls_${sanitizeIdent(rules.BaseTable)}`)}`;
        const unfilteredViewQ = `${schemaQ}.${quoteTSQLIdent(`${rules.BaseView}_Unfiltered`)}`;
        const publicViewQ = `${schemaQ}.${quoteTSQLIdent(rules.BaseView)}`;
        const innerSelect = options?.BaseViewSelectSQL?.trim()
            ? options.BaseViewSelectSQL.trim()
            : `SELECT * FROM ${schemaQ}.${quoteTSQLIdent(rules.BaseTable)}`;

        const outerAlias = '__mj_rls_outer__';
        const outerColMap = BuildRLSViewWrapperOuterColumnMap(rules.EntitySchema, outerAlias, quoteTSQLIdent);
        const rawReadAllowed = BuildRLSAllowedExpression(SQLSERVER_RLS_PRIMITIVES, {
            Entity: entity,
            Rules: rules,
            OperationRule: rules.Operations.Read,
            BypassRoleName: bypassRole,
            OuterColumnMap: outerColMap,
            PreserveViews: true,
        });
        const readAllowed = RewriteEffectivePrincipalsViewToMSTVF(rawReadAllowed, schemaQ);
        const roleSummary = FormatRLSOperationRoleSummary(rules.Operations.Read);

        const safeEntityName = SanitizeSQLLineComment(rules.EntityName);
        const safeSchemaView = SanitizeSQLLineComment(`${rules.SchemaName}.${rules.BaseView}`);
        const blocks: string[] = [
            `-- Filtered View Wrapper RLS enforcement for ${safeEntityName} (${safeSchemaView})\n` +
            `-- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`,
        ];
        if (!options?.KeepNativeWritePolicies) {
            blocks.push(`DROP SECURITY POLICY IF EXISTS ${policyQ};`);
        }
        blocks.push(
            `CREATE OR ALTER VIEW ${unfilteredViewQ}\nAS\n${innerSelect};`,
            [
                `CREATE OR ALTER VIEW ${publicViewQ}`,
                `AS`,
                `-- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`,
                `-- Entity: ${safeEntityName} | Operation: Read (View Wrapper) | ${roleSummary}`,
                `SELECT *`,
                `FROM ${unfilteredViewQ} AS ${quoteTSQLIdent(outerAlias)}`,
                `WHERE`,
                IndentSQLBlock(SQLSERVER_RLS_PRIMITIVES.RenderNullSafeAllow(readAllowed), 4) + `;`,
            ].join('\n'),
        );
        return blocks.join('\nGO\n');
    }

    public GenerateDropEnforcement(
        entity: EntityInfo,
        rules?: Pick<RLSEntityEnforcementRules, 'SchemaName' | 'BaseTable' | 'BaseView'>,
        options?: Pick<RLSEnforcementDDLOptions, 'BaseViewSelectSQL'>
    ): string {
        const schemaName = rules?.SchemaName ?? entity.SchemaName;
        const baseTable = rules?.BaseTable ?? entity.BaseTable;
        const baseView = rules?.BaseView ?? entity.BaseView;
        const schemaQ = quoteTSQLIdent(schemaName);
        const ident = sanitizeIdent(baseTable);
        const policyQ = `${schemaQ}.${quoteTSQLIdent(`sp_rls_${ident}`)}`;
        const blocks: string[] = [
            `-- Drop SQL Server RLS enforcement for ${SanitizeSQLLineComment(entity.Name)} (${SanitizeSQLLineComment(`${schemaName}.${baseTable}`)})`,
            `DROP SECURITY POLICY IF EXISTS ${policyQ};`,
        ];
        for (const spec of SQLSERVER_OP_SPECS) {
            const fnQ = `${schemaQ}.${quoteTSQLIdent(`fn_rls_${ident}_${spec.FnSuffix}`)}`;
            const evalFnQ = `${schemaQ}.${quoteTSQLIdent(`fn_rls_${ident}_${spec.FnSuffix}_eval`)}`;
            blocks.push(`DROP FUNCTION IF EXISTS ${fnQ};`);
            blocks.push(`DROP FUNCTION IF EXISTS ${evalFnQ};`);
        }
        blocks.push(
            [
                `IF EXISTS (`,
                `    SELECT 1 FROM sys.extended_properties ep`,
                `    INNER JOIN sys.tables t ON t.object_id = ep.major_id`,
                `    INNER JOIN sys.schemas s ON s.schema_id = t.schema_id`,
                `    WHERE ep.class = 1 AND ep.minor_id = 0 AND ep.name = N'MJ_RLS_IntegrityDigest'`,
                `      AND s.name = N'${escapeTSQLString(schemaName)}' AND t.name = N'${escapeTSQLString(baseTable)}'`,
                `)`,
                `    EXEC sys.sp_dropextendedproperty @name = N'MJ_RLS_IntegrityDigest', @level0type = N'SCHEMA', @level0name = N'${escapeTSQLString(schemaName)}', @level1type = N'TABLE', @level1name = N'${escapeTSQLString(baseTable)}';`,
            ].join('\n')
        );
        if (options?.BaseViewSelectSQL?.trim() && baseView) {
            const publicViewQ = `${schemaQ}.${quoteTSQLIdent(baseView)}`;
            const unfilteredViewQ = `${schemaQ}.${quoteTSQLIdent(`${baseView}_Unfiltered`)}`;
            blocks.push(
                `CREATE OR ALTER VIEW ${publicViewQ}\nAS\n${options.BaseViewSelectSQL.trim()};`,
                `DROP VIEW IF EXISTS ${unfilteredViewQ};`
            );
        }
        return blocks.join('\nGO\n');
    }

    public GenerateRequiredIndexes(
        _entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        existingIndexSignatures?: ReadonlySet<string>
    ): string {
        const statements: string[] = [];
        for (const idx of rules.RequiredIndexes) {
            if (idx.Columns.length === 0) {
                continue;
            }
            const sig = `${idx.SchemaName.toLowerCase()}.${idx.TableName.toLowerCase()}:${idx.Columns.map(c => c.toLowerCase()).join(',')}`;
            if (existingIndexSignatures?.has(sig)) {
                continue;
            }
            const idxName = buildIndexName(idx.TableName, idx.Columns);
            const target = `${quoteTSQLIdent(idx.SchemaName)}.${quoteTSQLIdent(idx.TableName)}`;
            const cols = idx.Columns.map(quoteTSQLIdent).join(', ');
            statements.push(
                [
                    `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'${escapeTSQLString(idxName)}' AND object_id = OBJECT_ID(N'${escapeTSQLString(`${idx.SchemaName}.${idx.TableName}`)}'))`,
                    `    CREATE NONCLUSTERED INDEX ${quoteTSQLIdent(idxName)} ON ${target} (${cols});`,
                ].join('\n')
            );
        }
        return statements.join('\nGO\n');
    }
}

// ---------------------------------------------------------------------------
// Internal SQL Server DDL formatting helpers
// ---------------------------------------------------------------------------

function resolveTVFColumns(entity: EntityInfo, rules: RLSEntityEnforcementRules): string[] {
    const cols = new Set<string>(rules.BaseTableColumnsUsed);
    if (cols.size === 0 || rules.RequiredParentJoins.length > 0) {
        cols.add(entity.FirstPrimaryKey?.Name ?? 'ID'); // first-pk-ok: IS-A join or minimum single-column parameter for inline TVF signature
    }
    return [...cols].sort((a, b) => a.localeCompare(b));
}

function resolveTSQLColumnType(
    entity: EntityInfo,
    columnName: string,
    options?: RLSEnforcementDDLOptions
): string {
    const override = options?.ColumnSQLTypes?.[columnName.toLowerCase()];
    if (override) {
        return override;
    }
    const field = (entity.Fields ?? []).find(f => f.Name.toLowerCase() === columnName.toLowerCase());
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
    return 'UNIQUEIDENTIFIER';
}

function quoteTSQLIdent(name: string): string {
    return `[${name.replace(/\]/g, ']]')}]`;
}

function escapeTSQLString(value: string): string {
    return value.replace(/'/g, "''");
}

function sanitizeIdent(name: string): string {
    return name.replace(/[^A-Za-z0-9_]/g, '_');
}

function sanitizeParam(name: string): string {
    return name.replace(/[^A-Za-z0-9_]/g, '_');
}

/** SQL Server compile-barrier effective-principals MSTVF name. */
export const SQLSERVER_MSTVF_NAME = 'fn_mj_rls_user_effective_principals';

/** Canonical T-SQL expression reading the stamped `mj.user_id` session context as `UNIQUEIDENTIFIER`. */
export const SQLSERVER_SESSION_USER_ID_EXPR =
    `TRY_CONVERT(UNIQUEIDENTIFIER, NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N''))`;

/**
 * Rewrites `vwUserEffectivePrincipals` references inside compiled SQL Server RLS expressions to
 * call the compile-barrier MSTVF `[<schema>].[fn_mj_rls_user_effective_principals]` with either
 * `SESSION_CONTEXT('mj.user_id')` (native/session-stamped path) or a caller-provided bound UUID
 * expression (app-layer bypass/owner path). This keeps metadata predicates unchanged while
 * collapsing SQL Server's 8-branch UNION ALL expansion per predicate down to one pre-materialized
 * `@out` table seek.
 */
export function RewriteEffectivePrincipalsViewToMSTVF(
    sqlExpr: string,
    defaultSchemaQ: string,
    userIdExpr: string = SQLSERVER_SESSION_USER_ID_EXPR
): string {
    return sqlExpr.replace(
        /(?:(\[[^\]]+\]\.)?\[vwUserEffectivePrincipals\]|(?<=^|[\s,(])((?:\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)\.)?vwUserEffectivePrincipals\b)(?!\s*\()/gi,
        (_match, bracketedPrefix?: string, barePrefix?: string) =>
            `${bracketedPrefix ?? barePrefix ?? `${defaultSchemaQ}.`}${quoteTSQLIdent(SQLSERVER_MSTVF_NAME)}(${userIdExpr})`
    );
}

function fnv1aHex8(input: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

function buildIndexName(tableName: string, columns: readonly string[]): string {
    const raw = `IDX_RLS_${sanitizeIdent(tableName)}_${columns.map(sanitizeIdent).join('_')}`;
    // SQL Server max identifier length is 128 chars; append a deterministic 8-char hash suffix
    // when truncating to 120 chars so distinct long composite column tuples never collide.
    return raw.length <= 120 ? raw : `${raw.slice(0, 111)}_${fnv1aHex8(raw)}`;
}

function buildSQLServerCompileBarrierWrapperExpr(input: {
    readonly bypassRole: string;
    readonly opRule: RLSOperationEnforcementRule;
    readonly evalFnQ: string;
    readonly evalParamCallArgs: string;
}): string {
    const { bypassRole, opRule, evalFnQ, evalParamCallArgs } = input;
    const bypassBranch = bypassRole
        ? `${SQLSERVER_RLS_PRIMITIVES.RenderBypassRoleCheck(bypassRole)} /* Bypass role: ${SanitizeSQLBlockComment(bypassRole)} */`
        : null;

    const userLines: string[] = [SQLSERVER_RLS_PRIMITIVES.RenderUserPresentCheck()];
    if (opRule.DeniedRoleIDs.length > 0) {
        const deniedNames = (
            opRule.DeniedRoles && opRule.DeniedRoles.length > 0
                ? opRule.DeniedRoles
                : opRule.DeniedRoleIDs.map(id => ({ RoleID: id, RoleName: id }))
        ).map(r => SanitizeSQLBlockComment(r.RoleName));
        userLines.push(
            [
                `AND NOT (`,
                `    /* Denied Role(s): ${deniedNames.join(', ')} */`,
                `    ${SQLSERVER_RLS_PRIMITIVES.RenderAnyRoleMatch(opRule.DeniedRoleIDs)}`,
                `)`,
            ].join('\n')
        );
    }

    const roleBranches: string[] = [];
    if (opRule.ExemptRoleIDs.length > 0) {
        const exemptNames = (
            opRule.ExemptRoles && opRule.ExemptRoles.length > 0
                ? opRule.ExemptRoles
                : opRule.ExemptRoleIDs.map(id => ({ RoleID: id, RoleName: id }))
        ).map(r => SanitizeSQLBlockComment(r.RoleName));
        const exemptComment = exemptNames.length === 1
            ? `/* Role: ${exemptNames[0]} (exempt — no filter) */`
            : `/* Roles: ${exemptNames.join(', ')} (exempt — no filter) */`;
        roleBranches.push(
            `(\n    ${exemptComment}\n    ${SQLSERVER_RLS_PRIMITIVES.RenderAnyRoleMatch(opRule.ExemptRoleIDs)}\n)`
        );
    }
    roleBranches.push(`EXISTS (SELECT 1 FROM ${evalFnQ}(${evalParamCallArgs}))`);

    const joinedRoleBranches = roleBranches
        .map((branch, idx) => (idx === 0 ? IndentSQLBlock(branch, 4) : `    OR ${IndentSQLBlock(branch, 4).trimStart()}`))
        .join('\n');
    userLines.push(`AND (\n${joinedRoleBranches}\n)`);

    const userBranch = userLines.join('\n');
    if (!bypassBranch) {
        return userBranch;
    }
    return `${bypassBranch}\nOR (\n${IndentSQLBlock(userBranch, 4)}\n)`;
}

function buildSQLServerCompileBarrierMSTVF(input: {
    readonly evalFnQ: string;
    readonly paramDecls: readonly string[];
    readonly ruleHash: string;
    readonly safeEntityName: string;
    readonly op: RLSOperationType;
    readonly roleSummary: string;
    readonly opRule: RLSOperationEnforcementRule;
    readonly rules: RLSEntityEnforcementRules;
    readonly schemaQ: string;
    readonly outerColMap: Record<string, string>;
    readonly parentJoinClauses: readonly string[];
}): string {
    const {
        evalFnQ,
        paramDecls,
        ruleHash,
        safeEntityName,
        op,
        roleSummary,
        opRule,
        rules,
        schemaQ,
        outerColMap,
        parentJoinClauses,
    } = input;

    const evalFromLines = parentJoinClauses.length > 0
        ? [
              `            FROM (SELECT 1 AS [_rls_seed]) AS [_seed]`,
              ...parentJoinClauses.map(j => `            ${j}`),
          ]
        : [];

    const groupedClauses = new Map<
        string,
        { FilterName: string; FilterSQL: string; RoleIDs: string[]; RoleLabels: string[] }
    >();
    for (const clause of opRule.FilteredRoles) {
        const rawFilterSQL = Object.keys(outerColMap).length > 0
            ? RewriteRLSFilterWithOuterColumnMap(
                clause.RawFilterText,
                'sqlserver',
                rules.EntitySchema,
                rules.Catalog,
                outerColMap,
                false
            )
            : clause.RewrittenFilterSQL;
        const filterSQL = RewriteEffectivePrincipalsViewToMSTVF(rawFilterSQL, schemaQ);
        const roleIdLower = clause.RoleID.toLowerCase();
        const roleLabel = SanitizeSQLBlockComment(clause.RoleName || clause.RoleID);
        const filterLabel = SanitizeSQLBlockComment(clause.FilterName || clause.FilterID);
        const groupKey = `${clause.FilterID.toLowerCase()}::${filterSQL}`;
        let group = groupedClauses.get(groupKey);
        if (!group) {
            group = { FilterName: filterLabel, FilterSQL: filterSQL, RoleIDs: [], RoleLabels: [] };
            groupedClauses.set(groupKey, group);
        }
        if (!group.RoleIDs.includes(roleIdLower)) {
            group.RoleIDs.push(roleIdLower);
            group.RoleLabels.push(roleLabel);
        }
    }

    const ifBlocks: string[] = [];
    for (const group of groupedClauses.values()) {
        const commentLine = group.RoleLabels.length === 1
            ? `/* Role: ${group.RoleLabels[0]} | Filter: ${group.FilterName} */`
            : `/* Roles: ${group.RoleLabels.join(', ')} | Filter: ${group.FilterName} */`;
        const roleChecks = group.RoleIDs.map(
            id => `CHARINDEX(N',${escapeTSQLString(id)},', @__mj_rls_eval_roles) > 0`
        );
        const roleCondition = roleChecks.length === 1 ? roleChecks[0] : `(${roleChecks.join(' OR ')})`;
        ifBlocks.push(
            [
                `    ${commentLine}`,
                `    IF ${roleCondition}`,
                `    BEGIN`,
                `        IF EXISTS (`,
                `            SELECT 1`,
                ...evalFromLines,
                `            WHERE (${group.FilterSQL})`,
                `        )`,
                `        BEGIN`,
                `            INSERT INTO @out ([fn_rls_result]) VALUES (1);`,
                `            RETURN;`,
                `        END`,
                `    END`,
            ].join('\n')
        );
    }

    return [
        `CREATE OR ALTER FUNCTION ${evalFnQ}(${paramDecls.join(', ')})`,
        `RETURNS @out TABLE ([fn_rls_result] BIT NOT NULL)`,
        `WITH SCHEMABINDING`,
        `AS`,
        `-- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`,
        `-- Entity: ${safeEntityName} | Operation: ${op} (Compile-Barrier Eval) | ${roleSummary}`,
        `BEGIN`,
        `    DECLARE @__mj_rls_eval_roles NVARCHAR(4000) = ${SQLSERVER_NORMALIZED_ROLE_IDS_EXPR};`,
        ...ifBlocks,
        `    RETURN;`,
        `END;`,
    ].join('\n');
}

/**
 * Stamps a live SHA-256 digest (`MJ_RLS_IntegrityDigest`) onto the target table's extended
 * properties covering `sp.is_enabled`, `sp.is_schema_bound`, every predicate bound to
 * `sp_rls_<table>` (`predicate_type_desc`, `operation_desc`, `predicate_definition`), and
 * every `fn_rls_<table>_*` TVF definition in `sys.sql_modules` (including any `_eval`
 * compile-barrier MSTVFs). Live catalog introspection recomputes the exact same digest so
 * altered predicate functions (even with their rule-hash comment preserved) or dropped
 * FILTER/BLOCK predicates are caught immediately.
 */
function buildSQLServerIntegrityDigestBlock(
    schemaName: string,
    tableName: string,
    policyName: string
): string {
    const s = escapeTSQLString(schemaName);
    const t = escapeTSQLString(tableName);
    const p = escapeTSQLString(policyName);
    const fnPrefix = escapeTSQLString(`fn_rls_${sanitizeIdent(tableName)}_`);
    // Always cover the exact same fixed 8-name set (4 outer inline TVFs + 4 `_eval` MSTVFs)
    // as `SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner` so digest stamping
    // and live verification can never diverge across Native <-> View or barrier <-> inline shifts.
    const fnNameList = [
        `N'${fnPrefix}read'`,
        `N'${fnPrefix}create'`,
        `N'${fnPrefix}update'`,
        `N'${fnPrefix}delete'`,
        `N'${fnPrefix}read_eval'`,
        `N'${fnPrefix}create_eval'`,
        `N'${fnPrefix}update_eval'`,
        `N'${fnPrefix}delete_eval'`,
    ].join(', ');
    return [
        `DECLARE @mj_rls_payload NVARCHAR(MAX) = (`,
        `    SELECT`,
        `        CAST(sp.is_enabled AS NVARCHAR(10)) + N'|' + CAST(sp.is_schema_bound AS NVARCHAR(10)) + N'|' +`,
        `        ISNULL((`,
        `            SELECT STRING_AGG(CAST(pred.predicate_type_desc COLLATE DATABASE_DEFAULT + N':' + ISNULL(pred.operation_desc COLLATE DATABASE_DEFAULT, N'') + N':' + pred.predicate_definition COLLATE DATABASE_DEFAULT AS NVARCHAR(MAX)), N'|')`,
        `                   WITHIN GROUP (ORDER BY pred.predicate_type_desc COLLATE DATABASE_DEFAULT, pred.operation_desc COLLATE DATABASE_DEFAULT, pred.predicate_definition COLLATE DATABASE_DEFAULT)`,
        `            FROM sys.security_predicates pred`,
        `            WHERE pred.object_id = sp.object_id`,
        `        ), N'') + N'|' +`,
        `        ISNULL((`,
        `            SELECT STRING_AGG(CAST(o.name COLLATE DATABASE_DEFAULT + N'=' + ISNULL(m.definition COLLATE DATABASE_DEFAULT, N'') AS NVARCHAR(MAX)), N'|')`,
        `                   WITHIN GROUP (ORDER BY o.name COLLATE DATABASE_DEFAULT)`,
        `            FROM sys.objects o`,
        `            INNER JOIN sys.sql_modules m ON m.object_id = o.object_id`,
        `            WHERE o.schema_id = sp.schema_id`,
        `              AND o.name IN (${fnNameList})`,
        `        ), N'')`,
        `    FROM sys.security_policies sp`,
        `    INNER JOIN sys.schemas sch ON sch.schema_id = sp.schema_id`,
        `    WHERE sch.name = N'${s}' AND sp.name = N'${p}'`,
        `);`,
        `DECLARE @mj_rls_digest NVARCHAR(64) = LOWER(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', ISNULL(@mj_rls_payload, N'')), 2));`,
        `IF EXISTS (`,
        `    SELECT 1 FROM sys.extended_properties ep`,
        `    INNER JOIN sys.tables tbl ON tbl.object_id = ep.major_id`,
        `    INNER JOIN sys.schemas sch ON sch.schema_id = tbl.schema_id`,
        `    WHERE ep.class = 1 AND ep.minor_id = 0 AND ep.name = N'MJ_RLS_IntegrityDigest'`,
        `      AND sch.name = N'${s}' AND tbl.name = N'${t}'`,
        `)`,
        `    EXEC sys.sp_updateextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${s}', @level1type = N'TABLE', @level1name = N'${t}';`,
        `ELSE`,
        `    EXEC sys.sp_addextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${s}', @level1type = N'TABLE', @level1name = N'${t}';`,
    ].join('\n');
}
