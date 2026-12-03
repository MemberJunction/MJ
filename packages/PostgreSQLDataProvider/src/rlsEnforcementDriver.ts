import { EntityInfo, type DatabasePlatform } from '@memberjunction/core';
import {
    BuildRLSAllowedExpression,
    DEFAULT_RLS_BYPASS_ROLE,
    type IRowLevelSecurityEnforcementDriver,
    type RLSDialectPrimitives,
    type RLSEnforcementDDLOptions,
    type RLSEnforcementDriverCapabilities,
    type RLSEntityEnforcementRules,
    type RLSOperationType,
} from '@memberjunction/generic-database-provider';

const POSTGRESQL_RLS_CAPABILITIES: RLSEnforcementDriverCapabilities = Object.freeze({
    SupportsNativeBaseTableRLS: true,
    SupportsSelfReferenceInNativePolicy: true,
    SupportsSchemaBoundViews: false,
    SupportsBypassRole: true,
    SupportsSecurityInvokerViews: true,
});

const POSTGRESQL_RLS_PRIMITIVES: RLSDialectPrimitives = Object.freeze<RLSDialectPrimitives>({
    Platform: 'postgresql',
    RenderBypassRoleCheck: (bypassRoleName: string): string => buildPGBypassBranch(escapePGString(bypassRoleName)),
    RenderUserPresentCheck: (): string => `NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL`,
    RenderAnyRoleMatch: (roleIds: readonly string[]): string => {
        const arr = roleIds.map(id => `'${escapePGString(id.toLowerCase())}'`).join(', ');
        return `string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY[${arr}]::text[]`;
    },
    RenderSingleRoleMatch: (roleId: string): string =>
        `'${escapePGString(roleId.toLowerCase())}' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ','))`,
    RenderNullSafeAllow: (expr: string): string => `COALESCE((${expr}), FALSE)`,
    QuoteIdent: quotePGIdent,
    RenderInlineParentJoin: (parentJoins, pkExpr, innerFilterSQL): string => {
        const joinTables = parentJoins.map(
            p => `${quotePGIdent(p.SchemaName)}.${quotePGIdent(p.BaseTable)} AS ${p.Alias}`
        );
        const joinPredicates = parentJoins.map(
            p => `${p.Alias}.${quotePGIdent(p.JoinColumn)} = ${pkExpr}`
        );
        return `EXISTS (SELECT 1 FROM ${joinTables.join(', ')} WHERE ${joinPredicates.join(' AND ')} AND (${innerFilterSQL}))`;
    },
});

const POSTGRESQL_OP_SPECS: ReadonlyArray<{
    readonly Op: RLSOperationType;
    readonly Command: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
    readonly PolicySuffix: string;
}> = Object.freeze([
    { Op: 'Read', Command: 'SELECT', PolicySuffix: 'select' },
    { Op: 'Create', Command: 'INSERT', PolicySuffix: 'insert' },
    { Op: 'Update', Command: 'UPDATE', PolicySuffix: 'update' },
    { Op: 'Delete', Command: 'DELETE', PolicySuffix: 'delete' },
]);

/**
 * PostgreSQL implementation of {@link IRowLevelSecurityEnforcementDriver}.
 *
 * Emits ONLY PostgreSQL dialect DDL (`ENABLE` + `FORCE ROW LEVEL SECURITY`, `CREATE POLICY` per
 * command, optional `SECURITY DEFINER` helper functions owned by `bypassRole` for self-referencing
 * subqueries without infinite recursion even under `FORCE ROW LEVEL SECURITY`, `security_invoker = true,
 * security_barrier = true` hardening on all dependent views including via `pg_depend`, `vwX_Unfiltered`
 * + filtered `vwX` wrappers, and idempotent `CREATE INDEX IF NOT EXISTS`).
 */
export class PostgreSQLRLSEnforcementDriver implements IRowLevelSecurityEnforcementDriver {
    public readonly Platform: DatabasePlatform = 'postgresql';
    public readonly Capabilities: RLSEnforcementDriverCapabilities = POSTGRESQL_RLS_CAPABILITIES;

    public GenerateNativeEnforcement(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRoleRaw = options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE;
        const bypassRole = escapePGString(bypassRoleRaw);
        const targetOps = options?.NativeOperations
            ? new Set<RLSOperationType>(options.NativeOperations)
            : new Set<RLSOperationType>(['Read', 'Create', 'Update', 'Delete']);
        if (targetOps.size === 0) {
            return '';
        }

        const schemaQ = quotePGIdent(rules.SchemaName);
        const tableQ = quotePGIdent(rules.BaseTable);
        const qualifiedTable = `${schemaQ}.${tableQ}`;

        const statements: string[] = [];
        statements.push(`-- Native PostgreSQL RLS enforcement for ${rules.EntityName} (${rules.SchemaName}.${rules.BaseTable}) [ops: ${[...targetOps].join(', ')}]`);
        statements.push(`ALTER TABLE ${qualifiedTable} ENABLE ROW LEVEL SECURITY;`);
        statements.push(`ALTER TABLE ${qualifiedTable} FORCE ROW LEVEL SECURITY;`);

        for (const spec of POSTGRESQL_OP_SPECS) {
            const policyName = `pol_rls_${sanitizePGIdent(rules.BaseTable)}_${spec.PolicySuffix}`;
            statements.push(`DROP POLICY IF EXISTS ${quotePGIdent(policyName)} ON ${qualifiedTable};`);

            if (!targetOps.has(spec.Op)) {
                // Hybrid per-operation enforcement (B2): when a table has native write policies
                // while Read is enforced via a filtered View wrapper (or an individual write op is
                // app-layer enforced), PostgreSQL's default-deny under ENABLE RLS requires an
                // explicit pass-through policy for that command so the View wrapper / app layer
                // remains functional while caller-SQL screens block direct base-table reads.
                const passThrough = spec.Command === 'INSERT'
                    ? `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable} FOR INSERT WITH CHECK (TRUE);`
                    : spec.Command === 'UPDATE'
                        ? `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable} FOR UPDATE USING (TRUE) WITH CHECK (TRUE);`
                        : `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable} FOR ${spec.Command} USING (TRUE);`;
                statements.push(passThrough);
                continue;
            }

            const opRule = rules.Operations[spec.Op];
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
                // S1: The helper runs SECURITY DEFINER and is transferred to `bypassRole` (e.g.
                // `mj_rls_bypass`, which does NOT require superuser or BYPASSRLS). Inside the
                // helper, `current_user` becomes `bypassRole`, so any inner read against the
                // FORCE ROW LEVEL SECURITY table immediately matches `pg_has_role(current_user,
                // '<bypassRole>', 'MEMBER')` on the outer policy and short-circuits with ZERO
                // infinite recursion even when the table owner is a non-bypass service login!
                const helperAllowed = BuildRLSAllowedExpression(POSTGRESQL_RLS_PRIMITIVES, {
                    Entity: entity,
                    Rules: rules,
                    OperationRule: opRule,
                    BypassRoleName: null,
                    OuterColumnMap: outerColMap,
                    PreserveViews: false,
                    InlineParentJoins: true,
                });
                const paramTypes = helperCols.map(col => resolvePGColumnType(entity, col, options)).join(', ');
                statements.push(
                    [
                        `CREATE OR REPLACE FUNCTION ${fnQ}(${paramDecls.join(', ')})`,
                        `RETURNS boolean`,
                        `LANGUAGE sql`,
                        `STABLE`,
                        `SECURITY DEFINER`,
                        `SET search_path = pg_catalog, ${schemaQ}, pg_temp`,
                        `AS $$`,
                        `    SELECT ${POSTGRESQL_RLS_PRIMITIVES.RenderNullSafeAllow(helperAllowed)};`,
                        `$$;`,
                    ].join('\n')
                );
                const referencedSchemas = new Set<string>([rules.SchemaName]);
                for (const clause of opRule.FilteredRoles) {
                    for (const obj of clause.Classification.ReferencedObjects) {
                        if (obj.Schema && obj.Schema.trim().length > 0) {
                            referencedSchemas.add(obj.Schema.trim());
                        }
                    }
                }
                const grantLines = [...referencedSchemas]
                    .sort((a, b) => a.localeCompare(b))
                    .flatMap(sch => {
                        const schQ = quotePGIdent(sch);
                        return [
                            `        EXECUTE 'GRANT USAGE ON SCHEMA ${escapePGString(schQ)} TO ${escapePGString(quotePGIdent(bypassRoleRaw))}';`,
                            `        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA ${escapePGString(schQ)} TO ${escapePGString(quotePGIdent(bypassRoleRaw))}';`,
                        ];
                    });
                statements.push(
                    [
                        `DO $$`,
                        `BEGIN`,
                        `    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${bypassRole}') THEN`,
                        ...grantLines,
                        `        EXECUTE 'ALTER FUNCTION ${escapePGString(fnQ)}(${escapePGString(paramTypes)}) OWNER TO ${escapePGString(quotePGIdent(bypassRoleRaw))}';`,
                        `    END IF;`,
                        `END $$;`,
                    ].join('\n')
                );
                const argList = helperCols.map(col => `${tableQ}.${quotePGIdent(col)}`).join(', ');
                policyExpr = `(${buildPGBypassBranch(bypassRole)} OR ${fnQ}(${argList}))`;
            } else {
                const allowed = BuildRLSAllowedExpression(POSTGRESQL_RLS_PRIMITIVES, {
                    Entity: entity,
                    Rules: rules,
                    OperationRule: opRule,
                    BypassRoleName: bypassRoleRaw,
                    PreserveViews: false,
                    InlineParentJoins: true,
                });
                policyExpr = POSTGRESQL_RLS_PRIMITIVES.RenderNullSafeAllow(allowed);
            }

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

        // B3: Switch EVERY dependent view (own BaseView, usable AlternateBaseViews, metadata-discovered
        // joining views from other entities, PLUS any custom/reporting view discovered dynamically via
        // pg_depend at apply time) to security_invoker = true, security_barrier = true so no view
        // owned by the migration login can bypass the base table's RLS policy!
        if (targetOps.has('Read')) {
            const dependentViews = rules.DependentViews.length > 0
                ? rules.DependentViews
                : [{ SchemaName: rules.SchemaName, ViewName: rules.BaseView }];

            for (const dep of dependentViews) {
                const depQ = `${quotePGIdent(dep.SchemaName)}.${quotePGIdent(dep.ViewName)}`;
                statements.push(
                    `ALTER VIEW IF EXISTS ${depQ} SET (security_invoker = true, security_barrier = true);`
                );
            }

            statements.push(buildPGDependentViewSecurityInvokerBlock(rules.SchemaName, rules.BaseTable));
        }

        return statements.join('\n\n');
    }

    public GenerateViewWrapper(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRole = options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE;
        const schemaQ = quotePGIdent(rules.SchemaName);
        const qualifiedTable = `${schemaQ}.${quotePGIdent(rules.BaseTable)}`;
        const unfilteredViewQ = `${schemaQ}.${quotePGIdent(`${rules.BaseView}_Unfiltered`)}`;
        const publicViewQ = `${schemaQ}.${quotePGIdent(rules.BaseView)}`;
        const innerSelect = options?.BaseViewSelectSQL?.trim()
            ? options.BaseViewSelectSQL.trim()
            : `SELECT * FROM ${qualifiedTable}`;

        const readAllowed = BuildRLSAllowedExpression(POSTGRESQL_RLS_PRIMITIVES, {
            Entity: entity,
            Rules: rules,
            OperationRule: rules.Operations.Read,
            BypassRoleName: bypassRole,
            PreserveViews: true,
        });

        const statements: string[] = [
            `-- Filtered View Wrapper RLS enforcement for ${rules.EntityName} (${rules.SchemaName}.${rules.BaseView})`,
        ];
        if (!options?.KeepNativeWritePolicies) {
            statements.push(
                `ALTER TABLE ${qualifiedTable} NO FORCE ROW LEVEL SECURITY;`,
                `ALTER TABLE ${qualifiedTable} DISABLE ROW LEVEL SECURITY;`,
            );
        }
        statements.push(
            `CREATE OR REPLACE VIEW ${unfilteredViewQ} AS\n${innerSelect};`,
            `CREATE OR REPLACE VIEW ${publicViewQ} WITH (security_barrier = true) AS\nSELECT *\nFROM ${unfilteredViewQ}\nWHERE ${POSTGRESQL_RLS_PRIMITIVES.RenderNullSafeAllow(readAllowed)};`,
        );
        return statements.join('\n\n');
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
}

// ---------------------------------------------------------------------------
// Internal PostgreSQL DDL formatting helpers
// ---------------------------------------------------------------------------

function buildPGBypassBranch(escapedBypassRole: string): string {
    return `(EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${escapedBypassRole}') AND pg_has_role(current_user, '${escapedBypassRole}', 'MEMBER'))`;
}

/**
 * Emits a PostgreSQL `DO $$` block that walks `pg_depend` + `pg_rewrite` transitively from
 * `schemaName.tableName` to find EVERY view in the database that joins or reads the protected
 * table (excluding system schemas and `*_Unfiltered` internal wrappers) and sets
 * `(security_invoker = true, security_barrier = true)` on each (B3).
 */
function buildPGDependentViewSecurityInvokerBlock(schemaName: string, tableName: string): string {
    const s = escapePGString(schemaName);
    const t = escapePGString(tableName);
    return [
        `DO $$`,
        `DECLARE`,
        `    v_rec RECORD;`,
        `BEGIN`,
        `    FOR v_rec IN`,
        `        WITH RECURSIVE dep_views(view_oid) AS (`,
        `            SELECT DISTINCT rw.ev_class`,
        `            FROM pg_catalog.pg_depend d`,
        `            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid`,
        `            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid`,
        `            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace`,
        `            WHERE src_ns.nspname = '${s}'`,
        `              AND src.relname = '${t}'`,
        `              AND d.classid = 'pg_catalog.pg_rewrite'::regclass`,
        `              AND d.refclassid = 'pg_catalog.pg_class'::regclass`,
        `              AND d.deptype = 'n'`,
        `            UNION`,
        `            SELECT DISTINCT rw.ev_class`,
        `            FROM dep_views dv`,
        `            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid`,
        `            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid`,
        `            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass`,
        `              AND d.refclassid = 'pg_catalog.pg_class'::regclass`,
        `              AND d.deptype = 'n'`,
        `        )`,
        `        SELECT n.nspname AS schema_name, c.relname AS view_name`,
        `        FROM dep_views dv`,
        `        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'`,
        `        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace`,
        `        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')`,
        `          AND c.relname NOT ILIKE '%_Unfiltered'`,
        `    LOOP`,
        `        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);`,
        `    END LOOP;`,
        `END $$;`,
    ].join('\n');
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
        case 'character varying':
        case 'character':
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

function fnv1aHex8(input: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

function buildPGIndexName(tableName: string, columns: readonly string[]): string {
    const raw = `idx_rls_${sanitizePGIdent(tableName)}_${columns.map(sanitizePGIdent).join('_')}`;
    // PostgreSQL NAMEDATALEN limit is 63 bytes: append an 8-char hash suffix when truncating
    // so two distinct long composite column lists never collide on the same 63-byte prefix.
    return raw.length <= 63 ? raw : `${raw.slice(0, 54)}_${fnv1aHex8(raw)}`;
}
