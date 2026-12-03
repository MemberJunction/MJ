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
import {
    BuildFoldedPostgreSQLBeginAndStampSQL,
    BuildPostgreSQLSessionStampQuery,
} from './rlsSessionStamping.js';

type DriverFilterCatalog = Parameters<IRowLevelSecurityEnforcementDriver['Classify']>[2];
type DriverPlatformClassification = ReturnType<IRowLevelSecurityEnforcementDriver['Classify']>;

const POSTGRESQL_RLS_CAPABILITIES: RLSEnforcementDriverCapabilities = Object.freeze({
    SupportsNativeBaseTableRLS: true,
    SupportsSelfReferenceInNativePolicy: true,
    SupportsSchemaBoundViews: false,
    SupportsBypassRole: true,
    SupportsSecurityInvokerViews: true,
});

/**
 * PostgreSQL implementation of {@link IRowLevelSecurityEnforcementDriver}.
 *
 * Emits ONLY PostgreSQL dialect DDL (`ENABLE` + `FORCE ROW LEVEL SECURITY`, `CREATE POLICY` per
 * command, optional `SECURITY DEFINER` helper functions for self-referencing subqueries,
 * `security_invoker = true, security_barrier = true` view hardening, `vwX_Unfiltered` + filtered
 * `vwX` wrappers, and idempotent `CREATE INDEX IF NOT EXISTS`) and `set_config` stamping parts.
 */
export class PostgreSQLRLSEnforcementDriver implements IRowLevelSecurityEnforcementDriver {
    public readonly Platform: DatabasePlatform = 'postgresql';
    public readonly Capabilities: RLSEnforcementDriverCapabilities = POSTGRESQL_RLS_CAPABILITIES;

    public Classify(
        filter: RowLevelSecurityFilterInfo,
        entity: EntityInfo | null,
        catalog: DriverFilterCatalog
    ): DriverPlatformClassification {
        return ClassifyRLSFilterForDriver(filter, 'postgresql', entity, catalog);
    }

    public GenerateNativeEnforcement(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRole = escapePGString(options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE);
        const schemaQ = quotePGIdent(rules.SchemaName);
        const tableQ = quotePGIdent(rules.BaseTable);
        const viewQ = quotePGIdent(rules.BaseView);
        const qualifiedTable = `${schemaQ}.${tableQ}`;
        const qualifiedView = `${schemaQ}.${viewQ}`;

        const catalog = rules.Catalog;

        const statements: string[] = [];
        statements.push(`-- Native PostgreSQL RLS enforcement for ${rules.EntityName} (${rules.SchemaName}.${rules.BaseTable})`);
        statements.push(`ALTER TABLE ${qualifiedTable} ENABLE ROW LEVEL SECURITY;`);
        statements.push(`ALTER TABLE ${qualifiedTable} FORCE ROW LEVEL SECURITY;`);

        const ops: ReadonlyArray<{
            Op: RLSOperationType;
            Command: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
            PolicySuffix: string;
        }> = [
            { Op: 'Read', Command: 'SELECT', PolicySuffix: 'select' },
            { Op: 'Create', Command: 'INSERT', PolicySuffix: 'insert' },
            { Op: 'Update', Command: 'UPDATE', PolicySuffix: 'update' },
            { Op: 'Delete', Command: 'DELETE', PolicySuffix: 'delete' },
        ];

        for (const spec of ops) {
            const opRule = rules.Operations[spec.Op];
            const policyName = `pol_rls_${sanitizePGIdent(rules.BaseTable)}_${spec.PolicySuffix}`;
            let policyExpr: string;

            if (opRule.RequiresSelfReferenceHelper) {
                const helperCols = resolveHelperColumns(entity, rules);
                const fnName = `fn_rls_${sanitizePGIdent(rules.BaseTable)}_${spec.PolicySuffix}_check`;
                const fnQ = `${schemaQ}.${quotePGIdent(fnName)}`;
                const paramDecls = helperCols.map(
                    col => `p_${sanitizePGIdent(col)} ${resolvePGColumnType(entity, col, options)}`
                );
                const outerColMap: Record<string, string> = {};
                for (const col of helperCols) {
                    outerColMap[col.toLowerCase()] = `p_${sanitizePGIdent(col)}`;
                }
                // Keep includeBypass = false inside the SECURITY DEFINER helper body so the
                // caller's policy expression checks bypass once while inner self-queries executed
                // as the definer short-circuit without infinite recursion even on managed PG
                // without BYPASSRLS.
                const helperAllowed = buildPGAllowedExpression(
                    opRule,
                    rules,
                    catalog,
                    outerColMap,
                    false,
                    entity,
                    null
                );
                statements.push(
                    [
                        `CREATE OR REPLACE FUNCTION ${fnQ}(${paramDecls.join(', ')})`,
                        `RETURNS boolean`,
                        `LANGUAGE sql`,
                        `STABLE`,
                        `SECURITY DEFINER`,
                        `SET search_path = ${schemaQ}, pg_temp`,
                        `AS $$`,
                        `    SELECT COALESCE((${helperAllowed}), FALSE);`,
                        `$$;`,
                    ].join('\n')
                );
                const argList = helperCols.map(col => `${tableQ}.${quotePGIdent(col)}`).join(', ');
                policyExpr = `(${buildPGBypassBranch(bypassRole)} OR ${fnQ}(${argList}))`;
            } else {
                const allowed = buildPGAllowedExpression(opRule, rules, catalog, {}, false, entity, bypassRole);
                policyExpr = `COALESCE((${allowed}), FALSE)`;
            }

            statements.push(`DROP POLICY IF EXISTS ${quotePGIdent(policyName)} ON ${qualifiedTable};`);
            if (spec.Command === 'SELECT' || spec.Command === 'DELETE') {
                statements.push(
                    `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable} FOR ${spec.Command} USING (${policyExpr});`
                );
            } else if (spec.Command === 'INSERT') {
                statements.push(
                    `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable} FOR INSERT WITH CHECK (${policyExpr});`
                );
            } else {
                statements.push(
                    `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable} FOR UPDATE USING (${policyExpr}) WITH CHECK (${policyExpr});`
                );
            }
        }

        statements.push(
            `ALTER VIEW ${qualifiedView} SET (security_invoker = true, security_barrier = true);`
        );

        return statements.join('\n\n');
    }

    public GenerateViewWrapper(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRole = escapePGString(options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE);
        const schemaQ = quotePGIdent(rules.SchemaName);
        const qualifiedTable = `${schemaQ}.${quotePGIdent(rules.BaseTable)}`;
        const unfilteredViewQ = `${schemaQ}.${quotePGIdent(`${rules.BaseView}_Unfiltered`)}`;
        const publicViewQ = `${schemaQ}.${quotePGIdent(rules.BaseView)}`;
        const innerSelect = options?.BaseViewSelectSQL?.trim()
            ? options.BaseViewSelectSQL.trim()
            : `SELECT * FROM ${qualifiedTable}`;

        const readAllowed = buildPGAllowedExpression(
            rules.Operations.Read,
            rules,
            rules.Catalog,
            {},
            true,
            entity,
            bypassRole
        );

        return [
            `-- Filtered View Wrapper RLS enforcement for ${rules.EntityName} (${rules.SchemaName}.${rules.BaseView})`,
            `ALTER TABLE ${qualifiedTable} NO FORCE ROW LEVEL SECURITY;`,
            `ALTER TABLE ${qualifiedTable} DISABLE ROW LEVEL SECURITY;`,
            `CREATE OR REPLACE VIEW ${unfilteredViewQ} AS\n${innerSelect};`,
            `CREATE OR REPLACE VIEW ${publicViewQ} WITH (security_barrier = true) AS\nSELECT *\nFROM ${unfilteredViewQ}\nWHERE COALESCE((${readAllowed}), FALSE);`,
        ].join('\n\n');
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
            const idxName = buildPGIndexName(idx.TableName, idx.Columns);
            const target = `${quotePGIdent(idx.SchemaName)}.${quotePGIdent(idx.TableName)}`;
            const cols = idx.Columns.map(quotePGIdent).join(', ');
            statements.push(`CREATE INDEX IF NOT EXISTS ${quotePGIdent(idxName)} ON ${target} (${cols});`);
        }
        return statements.join('\n');
    }

    public BuildIdentityStamp(identity: RLSSessionStamp, _scope?: RLSStampScope): RLSStampSQLParts {
        const q = BuildPostgreSQLSessionStampQuery(identity);
        return {
            StandaloneSQL: q.SQL,
            StandaloneParams: q.Params,
            FoldedBeginAndStampSQL: (escapeLiteral, opts) =>
                BuildFoldedPostgreSQLBeginAndStampSQL(identity, escapeLiteral, opts),
        };
    }
}

// ---------------------------------------------------------------------------
// Internal PostgreSQL DDL formatting helpers
// ---------------------------------------------------------------------------

function buildPGBypassBranch(escapedBypassRole: string): string {
    return `(EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${escapedBypassRole}') AND pg_has_role(current_user, '${escapedBypassRole}', 'MEMBER'))`;
}

function buildPGAllowedExpression(
    opRule: RLSOperationEnforcementRule,
    rules: RLSEntityEnforcementRules,
    catalog: DriverFilterCatalog,
    outerColMap: Readonly<Record<string, string>>,
    preserveViews: boolean,
    entity: EntityInfo,
    escapedBypassRole: string | null
): string {
    const bypassBranch = escapedBypassRole ? buildPGBypassBranch(escapedBypassRole) : null;
    if (!opRule.HasAnyGrant) {
        return bypassBranch ?? 'FALSE';
    }

    const roleBranches: string[] = [];
    if (opRule.ExemptRoleIDs.length > 0) {
        const arr = opRule.ExemptRoleIDs.map(id => `'${escapePGString(id.toLowerCase())}'`).join(', ');
        roleBranches.push(
            `string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY[${arr}]::text[]`
        );
    }

    const pkCol = entity.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: IS-A parent-child join uses MJ single-column shared primary key
    const pkExpr = outerColMap[pkCol.toLowerCase()] ?? `${quotePGIdent(rules.BaseTable)}.${quotePGIdent(pkCol)}`;

    for (const clause of opRule.FilteredRoles) {
        let filterSQL: string;
        if (rules.RequiredParentJoins.length > 0 && rules.EntitySchema.ParentChain && !preserveViews) {
            const joinColMap: Record<string, string> = { ...outerColMap };
            const joinTables: string[] = [];
            const joinPredicates: string[] = [];
            rules.EntitySchema.ParentChain.forEach((parent, idx) => {
                const parentKey = `${parent.SchemaName}.${parent.BaseTable}`;
                if (!rules.RequiredParentJoins.includes(parentKey)) {
                    return;
                }
                const alias = `_isa_${idx}`;
                joinTables.push(`${quotePGIdent(parent.SchemaName)}.${quotePGIdent(parent.BaseTable)} AS ${alias}`);
                joinPredicates.push(`${alias}.${quotePGIdent(parent.JoinColumn)} = ${pkExpr}`);
                for (const col of parent.BaseTableColumns) {
                    if (!(col.toLowerCase() in joinColMap)) {
                        joinColMap[col.toLowerCase()] = `${alias}.${quotePGIdent(col)}`;
                    }
                }
            });
            const rewrittenInner = RewriteRLSFilterWithOuterColumnMap(
                clause.RawFilterText,
                'postgresql',
                rules.EntitySchema,
                catalog,
                joinColMap,
                false
            );
            filterSQL = `EXISTS (SELECT 1 FROM ${joinTables.join(', ')} WHERE ${joinPredicates.join(' AND ')} AND (${rewrittenInner}))`;
        } else if (Object.keys(outerColMap).length > 0) {
            filterSQL = RewriteRLSFilterWithOuterColumnMap(
                clause.RawFilterText,
                'postgresql',
                rules.EntitySchema,
                catalog,
                outerColMap,
                preserveViews
            );
        } else {
            filterSQL = preserveViews ? clause.ViewWrapperFilterSQL : clause.RewrittenFilterSQL;
        }

        const roleLiteral = `'${escapePGString(clause.RoleID.toLowerCase())}'`;
        roleBranches.push(
            `(${roleLiteral} = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (${filterSQL}))`
        );
    }

    if (roleBranches.length === 0) {
        return bypassBranch ?? 'FALSE';
    }

    const userBranch = `NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (${roleBranches.join(' OR ')})`;
    return bypassBranch ? `${bypassBranch} OR (${userBranch})` : userBranch;
}

function resolveHelperColumns(entity: EntityInfo, rules: RLSEntityEnforcementRules): string[] {
    const cols = new Set<string>(rules.BaseTableColumnsUsed);
    if (cols.size === 0 || rules.RequiredParentJoins.length > 0) {
        cols.add(entity.FirstPrimaryKey?.Name ?? 'ID'); // first-pk-ok: IS-A join or minimum single-column parameter for PG helper function signature
    }
    return [...cols].sort((a, b) => a.localeCompare(b));
}

function resolvePGColumnType(
    entity: EntityInfo,
    columnName: string,
    options?: RLSEnforcementDDLOptions
): string {
    const override = options?.ColumnSQLTypes?.[columnName.toLowerCase()];
    if (override) {
        return override;
    }
    const field = (entity.Fields ?? []).find(f => f.Name.toLowerCase() === columnName.toLowerCase());
    const rawType = (field?.Type ?? '').trim().toLowerCase();
    switch (rawType) {
        case 'uniqueidentifier':
        case 'uuid':
            return 'uuid';
        case 'tinyint':
        case 'smallint':
        case 'int2':
            return 'smallint';
        case 'int':
        case 'integer':
        case 'int4':
            return 'integer';
        case 'bigint':
        case 'int8':
            return 'bigint';
        case 'bit':
        case 'boolean':
        case 'bool':
            return 'boolean';
        case 'float':
        case 'float8':
        case 'double precision':
            return 'double precision';
        case 'real':
        case 'float4':
            return 'real';
        case 'decimal':
        case 'numeric':
        case 'money':
        case 'smallmoney':
            return 'numeric';
        case 'datetimeoffset':
        case 'datetime':
        case 'datetime2':
        case 'smalldatetime':
        case 'timestamptz':
        case 'timestamp with time zone':
            return 'timestamptz';
        case 'timestamp':
        case 'timestamp without time zone':
            return 'timestamp';
        case 'date':
            return 'date';
        case 'time':
            return 'time';
        case 'varbinary':
        case 'binary':
        case 'image':
        case 'bytea':
            return 'bytea';
        case 'nvarchar':
        case 'varchar':
        case 'nchar':
        case 'char':
        case 'ntext':
        case 'xml':
        case 'text':
            return 'text';
        case 'json':
        case 'jsonb':
            return rawType;
        default:
            return rawType.length > 0 ? rawType : 'uuid';
    }
}

function quotePGIdent(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
}

function escapePGString(value: string): string {
    return value.replace(/'/g, "''");
}

function sanitizePGIdent(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
}

function buildPGIndexName(tableName: string, columns: readonly string[]): string {
    const raw = `idx_rls_${sanitizePGIdent(tableName)}_${columns.map(sanitizePGIdent).join('_')}`;
    return raw.length <= 63 ? raw : raw.slice(0, 63); // PostgreSQL NAMEDATALEN limit is 63 bytes
}
