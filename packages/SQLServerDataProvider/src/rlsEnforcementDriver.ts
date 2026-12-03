import {
    EntityInfo,
    RowLevelSecurityFilterInfo,
    type DatabasePlatform,
    type RLSSessionStamp,
    type RLSStampScope,
    type RLSStampSQLParts,
} from '@memberjunction/core';
import {
    ClassifyRLSFilterForDriver,
    DEFAULT_RLS_BYPASS_ROLE,
    RewriteRLSFilterWithOuterColumnMap,
    type IRowLevelSecurityEnforcementDriver,
    type RLSEnforcementDDLOptions,
    type RLSEnforcementDriverCapabilities,
    type RLSEntityEnforcementRules,
    type RLSOperationEnforcementRule,
    type RLSOperationType,
} from '@memberjunction/generic-database-provider';
import { BuildSQLServerSessionStampPrefix } from './rlsSessionStamping';

type DriverFilterCatalog = Parameters<IRowLevelSecurityEnforcementDriver['Classify']>[2];
type DriverPlatformClassification = ReturnType<IRowLevelSecurityEnforcementDriver['Classify']>;

const SQLSERVER_RLS_CAPABILITIES: RLSEnforcementDriverCapabilities = Object.freeze({
    SupportsNativeBaseTableRLS: true,
    SupportsSelfReferenceInNativePolicy: false,
    SupportsSchemaBoundViews: true,
    SupportsBypassRole: true,
    SupportsSecurityInvokerViews: false,
});

/**
 * SQL Server implementation of {@link IRowLevelSecurityEnforcementDriver}.
 *
 * Emits ONLY SQL Server dialect DDL (`WITH SCHEMABINDING` inline TVFs, `CREATE SECURITY POLICY`
 * with `FILTER` + `BLOCK` predicates using 3-valued-logic-safe `CASE WHEN`, `vwX_Unfiltered` +
 * filtered `vwX` wrappers, and idempotent non-clustered indexes) and SQL Server `sp_set_session_context`
 * stamping parts. All rollout, bootstrap guard, and classification orchestration live in
 * `@memberjunction/generic-database-provider` and `@memberjunction/sql-parser`.
 */
export class SQLServerRLSEnforcementDriver implements IRowLevelSecurityEnforcementDriver {
    public readonly Platform: DatabasePlatform = 'sqlserver';
    public readonly Capabilities: RLSEnforcementDriverCapabilities = SQLSERVER_RLS_CAPABILITIES;

    public Classify(
        filter: RowLevelSecurityFilterInfo,
        entity: EntityInfo | null,
        catalog: DriverFilterCatalog
    ): DriverPlatformClassification {
        return ClassifyRLSFilterForDriver(filter, 'sqlserver', entity, catalog);
    }

    public GenerateNativeEnforcement(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRole = escapeTSQLString(options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE);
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

        const catalog = rules.Catalog;

        const blocks: string[] = [];
        blocks.push(`-- Native SQL Server RLS enforcement for ${rules.EntityName} (${rules.SchemaName}.${rules.BaseTable})`);
        blocks.push(`DROP SECURITY POLICY IF EXISTS ${policyQ};`);

        const ops: ReadonlyArray<{
            Op: RLSOperationType;
            FnSuffix: string;
            Mode: 'FILTER' | 'BLOCK';
            Clauses: ReadonlyArray<string>;
        }> = [
            { Op: 'Read', FnSuffix: 'read', Mode: 'FILTER', Clauses: ['ADD FILTER PREDICATE {fn} ON {tbl}'] },
            { Op: 'Create', FnSuffix: 'create', Mode: 'BLOCK', Clauses: ['ADD BLOCK PREDICATE {fn} ON {tbl} AFTER INSERT'] },
            {
                Op: 'Update',
                FnSuffix: 'update',
                Mode: 'BLOCK',
                Clauses: [
                    'ADD BLOCK PREDICATE {fn} ON {tbl} BEFORE UPDATE',
                    'ADD BLOCK PREDICATE {fn} ON {tbl} AFTER UPDATE',
                ],
            },
            { Op: 'Delete', FnSuffix: 'delete', Mode: 'BLOCK', Clauses: ['ADD BLOCK PREDICATE {fn} ON {tbl} BEFORE DELETE'] },
        ];

        const policyPredicates: string[] = [];

        for (const spec of ops) {
            const opRule = rules.Operations[spec.Op];
            const fnName = `fn_rls_${sanitizeIdent(rules.BaseTable)}_${spec.FnSuffix}`;
            const fnQ = `${schemaQ}.${quoteTSQLIdent(fnName)}`;
            const allowedExpr = buildTSQLAllowedExpression(
                opRule,
                bypassRole,
                rules,
                catalog,
                outerColMap,
                false
            );
            // SQL Server FILTER and BLOCK predicates are BOTH positive-allow predicates:
            // returning a row ALLOWS the read/write; returning 0 rows HIDES (FILTER) or BLOCKS (BLOCK).
            // Wrapping in CASE WHEN (...) THEN 1 ELSE 0 END = 1 guarantees fail-closed 3-valued logic
            // when any row column is NULL (UNKNOWN -> ELSE 0 -> hidden/blocked).
            const fromClause = parentJoinClauses.length > 0
                ? `\n    FROM (SELECT 1 AS [_rls_seed]) AS [_seed]\n    ${parentJoinClauses.join('\n    ')}`
                : '';

            blocks.push(
                [
                    `CREATE OR ALTER FUNCTION ${fnQ}(${paramDecls.join(', ')})`,
                    `RETURNS TABLE`,
                    `WITH SCHEMABINDING`,
                    `AS`,
                    `RETURN (`,
                    `    SELECT 1 AS [fn_rls_result]${fromClause}`,
                    `    WHERE (CASE WHEN (${allowedExpr}) THEN 1 ELSE 0 END) = 1`,
                    `);`,
                ].join('\n')
            );

            const fnCall = `${fnQ}(${paramArgs.join(', ')})`;
            const tblRef = `${schemaQ}.${tableQ}`;
            for (const clauseTemplate of spec.Clauses) {
                policyPredicates.push(
                    `    ${clauseTemplate.replace('{fn}', fnCall).replace('{tbl}', tblRef)}`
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

        return blocks.join('\nGO\n');
    }

    public GenerateViewWrapper(
        _entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRole = escapeTSQLString(options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE);
        const schemaQ = quoteTSQLIdent(rules.SchemaName);
        const policyQ = `${schemaQ}.${quoteTSQLIdent(`sp_rls_${sanitizeIdent(rules.BaseTable)}`)}`;
        const unfilteredViewQ = `${schemaQ}.${quoteTSQLIdent(`${rules.BaseView}_Unfiltered`)}`;
        const publicViewQ = `${schemaQ}.${quoteTSQLIdent(rules.BaseView)}`;
        const innerSelect = options?.BaseViewSelectSQL?.trim()
            ? options.BaseViewSelectSQL.trim()
            : `SELECT * FROM ${schemaQ}.${quoteTSQLIdent(rules.BaseTable)}`;

        const readAllowed = buildTSQLAllowedExpression(
            rules.Operations.Read,
            bypassRole,
            rules,
            rules.Catalog,
            {},
            true
        );

        return [
            `-- Filtered View Wrapper RLS enforcement for ${rules.EntityName} (${rules.SchemaName}.${rules.BaseView})`,
            `DROP SECURITY POLICY IF EXISTS ${policyQ};`,
            `CREATE OR ALTER VIEW ${unfilteredViewQ}\nAS\n${innerSelect};`,
            `CREATE OR ALTER VIEW ${publicViewQ}\nAS\nSELECT *\nFROM ${unfilteredViewQ}\nWHERE (CASE WHEN (${readAllowed}) THEN 1 ELSE 0 END) = 1;`,
        ].join('\nGO\n');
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

    public BuildIdentityStamp(identity: RLSSessionStamp, _scope?: RLSStampScope): RLSStampSQLParts {
        const batch = BuildSQLServerSessionStampPrefix(identity);
        return {
            PrefixSQL: batch.PrefixSQL,
            Parameters: batch.Parameters,
        };
    }
}

// ---------------------------------------------------------------------------
// Internal SQL Server DDL formatting helpers
// ---------------------------------------------------------------------------

function buildTSQLAllowedExpression(
    opRule: RLSOperationEnforcementRule,
    escapedBypassRole: string,
    rules: RLSEntityEnforcementRules,
    catalog: DriverFilterCatalog,
    outerColMap: Readonly<Record<string, string>>,
    preserveViews: boolean
): string {
    const bypassBranch = `IS_MEMBER(N'${escapedBypassRole}') = 1`;
    if (!opRule.HasAnyGrant) {
        return bypassBranch;
    }

    const roleBranches: string[] = [];
    if (opRule.ExemptRoleIDs.length > 0) {
        const roleLiterals = opRule.ExemptRoleIDs.map(id => `N'${escapeTSQLString(id.toLowerCase())}'`).join(', ');
        roleBranches.push(
            `EXISTS (SELECT 1 FROM STRING_SPLIT(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N',') AS [_r] WHERE LOWER(LTRIM(RTRIM([_r].[value]))) IN (${roleLiterals}))`
        );
    }

    for (const clause of opRule.FilteredRoles) {
        const filterSQL = Object.keys(outerColMap).length > 0
            ? RewriteRLSFilterWithOuterColumnMap(
                clause.RawFilterText,
                'sqlserver',
                rules.EntitySchema,
                catalog,
                outerColMap,
                preserveViews
            )
            : (preserveViews ? clause.ViewWrapperFilterSQL : clause.RewrittenFilterSQL);

        const roleLiteral = `N'${escapeTSQLString(clause.RoleID.toLowerCase())}'`;
        roleBranches.push(
            `(EXISTS (SELECT 1 FROM STRING_SPLIT(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N',') AS [_r] WHERE LOWER(LTRIM(RTRIM([_r].[value]))) = ${roleLiteral}) AND (${filterSQL}))`
        );
    }

    if (roleBranches.length === 0) {
        return bypassBranch;
    }

    return `${bypassBranch} OR (NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'') IS NOT NULL AND (${roleBranches.join(' OR ')}))`;
}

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

function buildIndexName(tableName: string, columns: readonly string[]): string {
    const raw = `IDX_RLS_${sanitizeIdent(tableName)}_${columns.map(sanitizeIdent).join('_')}`;
    return raw.length <= 120 ? raw : raw.slice(0, 120); // SQL Server max identifier length is 128 chars
}
