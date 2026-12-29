import { EntityInfo, type DatabasePlatform } from '@memberjunction/core';
import {
    BuildRLSAllowedExpression,
    BuildRLSFilteredRoleBranches,
    BuildRLSViewWrapperOuterColumnMap,
    ComputeRLSEntityRuleHash,
    DEFAULT_RLS_BYPASS_ROLE,
    FormatRLSOperationRoleSummary,
    IndentSQLBlock,
    RLS_EXPR_MD5_MARKER_PREFIX,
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
import {
    RLS_DIGEST_SEARCH_PATH_DECLARE,
    RLS_DIGEST_SEARCH_PATH_RESTORE,
    RLS_DIGEST_SEARCH_PATH_SET,
} from './rlsDigestSearchPath.js';

/**
 * Planner cost declared on every generated `fn_rls_*_check` helper (`COST` in `CREATE FUNCTION`).
 *
 * Without it PostgreSQL assumes the default of 100 for a PL/pgSQL function, far below what a
 * helper that falls through to RecordAccessGrant / UserEffectivePrincipal lookups really costs.
 * On small tables the planner then prefers sequential scans that call the helper on every row,
 * even for a primary-key lookup: a view that reads its own table several times (such as
 * `vwConversations`, with its self-joins and hierarchy lookup) then pays for every other user's
 * row on a single-row read. Declaring the real cost makes index scans win, so the helper runs
 * only on the rows the query actually reaches.
 */
export const RLS_HELPER_FUNCTION_COST = 1000;

/**
 * ACL substrate tables and security_invoker views revoked from PUBLIC / cdp_* roles so
 * direct DB connections cannot enumerate grants or closures. Any PostgreSQL RLS policy
 * referencing them MUST evaluate through a SECURITY DEFINER helper owned by `bypassRole`.
 */
const PROTECTED_ACL_SUBSTRATE_OBJECTS = new Set<string>([
    'recordaccessgrant',
    'recordhierarchyclosure',
    'principalgroupmember',
    'usereffectiveprincipal',
    'vwusereffectiveprincipals',
    'vwuserheldauthorizations',
]);

const PROTECTED_ACL_SUBSTRATE_CANONICAL_NAMES: Readonly<Record<string, string>> = Object.freeze({
    recordaccessgrant: 'RecordAccessGrant',
    recordhierarchyclosure: 'RecordHierarchyClosure',
    principalgroupmember: 'PrincipalGroupMember',
    usereffectiveprincipal: 'UserEffectivePrincipal',
    vwusereffectiveprincipals: 'vwUserEffectivePrincipals',
    vwuserheldauthorizations: 'vwUserHeldAuthorizations',
});

const PROTECTED_ACL_SUBSTRATE_REGEX =
    /\b(RecordAccessGrant|RecordHierarchyClosure|PrincipalGroupMember|UserEffectivePrincipal|vwUserEffectivePrincipals|vwUserHeldAuthorizations)\b/gi;

function opRuleRequiresSecurityDefinerHelper(opRule: RLSOperationEnforcementRule): boolean {
    if (opRule.RequiresSelfReferenceHelper) {
        return true;
    }
    for (const clause of opRule.FilteredRoles) {
        if (
            clause.Classification.ReferencedObjects.some((obj) =>
                PROTECTED_ACL_SUBSTRATE_OBJECTS.has(obj.Name.trim().toLowerCase())
            )
        ) {
            return true;
        }
        PROTECTED_ACL_SUBSTRATE_REGEX.lastIndex = 0;
        if (
            PROTECTED_ACL_SUBSTRATE_REGEX.test(clause.RewrittenFilterSQL) ||
            PROTECTED_ACL_SUBSTRATE_REGEX.test(clause.RawFilterText)
        ) {
            return true;
        }
    }
    return false;
}

function collectHelperBypassGrantObjects(
    rules: RLSEntityEnforcementRules,
    opRule: RLSOperationEnforcementRule
): { schemas: string[]; objects: Array<{ Schema: string; Name: string }> } {
    const schemas = new Set<string>([rules.SchemaName]);
    const objects = new Map<string, { Schema: string; Name: string }>();
    const addObj = (schemaName: string, objName: string): void => {
        const sch = schemaName.trim() || rules.SchemaName;
        const name = objName.trim();
        if (!name) {
            return;
        }
        schemas.add(sch);
        objects.set(`${sch.toLowerCase()}.${name.toLowerCase()}`, { Schema: sch, Name: name });
    };

    if (opRule.RequiresSelfReferenceHelper) {
        addObj(rules.SchemaName, rules.BaseTable);
    }
    for (const parentKey of rules.RequiredParentJoins) {
        const dotIdx = parentKey.indexOf('.');
        if (dotIdx > 0) {
            addObj(parentKey.slice(0, dotIdx), parentKey.slice(dotIdx + 1));
        } else {
            addObj(rules.SchemaName, parentKey);
        }
    }
    for (const clause of opRule.FilteredRoles) {
        for (const obj of clause.Classification.ReferencedObjects) {
            addObj(obj.Schema?.trim() || rules.SchemaName, obj.Name);
        }
        for (const sourceSql of [clause.RewrittenFilterSQL, clause.RawFilterText]) {
            PROTECTED_ACL_SUBSTRATE_REGEX.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = PROTECTED_ACL_SUBSTRATE_REGEX.exec(sourceSql)) !== null) {
                const canonical = PROTECTED_ACL_SUBSTRATE_CANONICAL_NAMES[match[1].toLowerCase()] ?? match[1];
                addObj(rules.SchemaName, canonical);
            }
        }
    }

    // security_invoker = true views read their underlying tables under current_user (`bypassRole`):
    if (
        objects.has(`${rules.SchemaName.toLowerCase()}.vwusereffectiveprincipals`) ||
        Array.from(objects.values()).some((o) => o.Name.toLowerCase() === 'vwusereffectiveprincipals')
    ) {
        for (const underlying of ['User', 'UserRole', 'Employee', 'RecordHierarchyClosure', 'PrincipalGroupMember']) {
            addObj(rules.SchemaName, underlying);
        }
    }
    if (Array.from(objects.values()).some((o) => o.Name.toLowerCase() === 'vwuserheldauthorizations')) {
        for (const underlying of ['Authorization', 'AuthorizationRole', 'UserRole', 'User']) {
            addObj(rules.SchemaName, underlying);
        }
    }

    return {
        schemas: [...schemas].sort((a, b) => a.localeCompare(b)),
        objects: [...objects.values()].sort((a, b) =>
            `${a.Schema}.${a.Name}`.localeCompare(`${b.Schema}.${b.Name}`)
        ),
    };
}

const POSTGRESQL_RLS_CAPABILITIES: RLSEnforcementDriverCapabilities = Object.freeze({
    SupportsNativeBaseTableRLS: true,
    SupportsSelfReferenceInNativePolicy: true,
    SupportsSchemaBoundViews: false,
    SupportsBypassRole: true,
    SupportsSecurityInvokerViews: true,
});

/** Conversation-linked child tables whose SECURITY INVOKER ownership triggers invoke fn_mj_rls_is_conversation_soft_deleted. */
const CONVERSATION_CHILD_TRIGGER_TABLES = new Set<string>([
    'ConversationDetail',
    'ConversationBranch',
    'ConversationArtifact',
    'ConversationDetailAttachment',
    'ConversationDetailArtifact',
    'ConversationDetailRating',
    'AIAgentRun',
    'AgentChannelParticipant',
]);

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
    RenderNullSafeAllow: (expr: string): string =>
        `COALESCE((\n${IndentSQLBlock(expr, 4)}\n), FALSE)`,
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

        const safeEntityName = SanitizeSQLLineComment(rules.EntityName);
        const safeSchemaTable = SanitizeSQLLineComment(`${rules.SchemaName}.${rules.BaseTable}`);
        const safeBypassComment = SanitizeSQLBlockComment(bypassRoleRaw);
        const ruleHash = options?.RuleHash ?? ComputeRLSEntityRuleHash(rules, bypassRoleRaw);
        const statements: string[] = [];
        statements.push(
            `-- Native PostgreSQL RLS enforcement for ${safeEntityName} (${safeSchemaTable}) [ops: ${[...targetOps].join(', ')}]\n` +
            `-- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`
        );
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
                statements.push(
                    buildPGPolicyCommentWithExprMd5Block(
                        rules.SchemaName,
                        rules.BaseTable,
                        policyName,
                        ruleHash,
                        `PassThrough (${spec.Op})`
                    )
                );
                continue;
            }

            const opRule = rules.Operations[spec.Op];
            const roleSummary = FormatRLSOperationRoleSummary(opRule);
            let policyExpr: string;

            if (opRuleRequiresSecurityDefinerHelper(opRule)) {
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
                // S1 + Slice 4: The helper runs SECURITY DEFINER and is transferred to `bypassRole`
                // (`mj_rls_bypass`, non-superuser). Inside the helper, `current_user` becomes `bypassRole`,
                // so BOTH self-referencing RLS subqueries (preventing infinite recursion under FORCE RLS) AND
                // lookups against locked-down ACL substrate objects (`RecordAccessGrant`, `RecordHierarchyClosure`,
                // `PrincipalGroupMember`, `UserEffectivePrincipal`, `vwUserEffectivePrincipals`,
                // `vwUserHeldAuthorizations` — all revoked from `cdp_*` / `PUBLIC`) evaluate safely for `cdp_UI` callers!
                // Emit a LANGUAGE plpgsql STABLE SECURITY DEFINER function with an explicit IF-ladder so:
                // 1. PostgreSQL's SPI plan cache retains compiled plans across statements for the session
                //    (eliminating 7-13 ms / thousands-of-catalog-buffer per-statement re-planning on
                //    polymorphic RecordGrant predicates).
                // 2. Role branches, cheap scalar owner checks, and nullable column guards short-circuit
                //    imperatively BEFORE PostgreSQL ever evaluates downstream subquery InitPlans.
                // 3. The declared COST (RLS_HELPER_FUNCTION_COST) keeps the planner from choosing
                //    sequential scans that call the helper on every row of a small table.
                const plpgsqlBody = buildPGPlpgsqlHelperBody(entity, rules, opRule, outerColMap);
                const paramTypes = helperCols.map(col => resolvePGColumnType(entity, col, options)).join(', ');
                statements.push(
                    [
                        `CREATE OR REPLACE FUNCTION ${fnQ}(${paramDecls.join(', ')})`,
                        `RETURNS boolean`,
                        `LANGUAGE plpgsql`,
                        `STABLE`,
                        `COST ${RLS_HELPER_FUNCTION_COST}`,
                        `SECURITY DEFINER`,
                        `SET search_path = pg_catalog, ${schemaQ}, pg_temp`,
                        `AS $mj_rls_fn$`,
                        `    -- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`,
                        `    -- Entity: ${safeEntityName} | Operation: ${spec.Op} | ${roleSummary}`,
                        plpgsqlBody,
                        `$mj_rls_fn$;`,
                    ].join('\n')
                );
                const bypassRoleQ = quotePGIdent(bypassRoleRaw);
                const { schemas: grantSchemas, objects: grantObjects } = collectHelperBypassGrantObjects(rules, opRule);
                const grantLines = [
                    ...grantSchemas.map((sch) => {
                        const schQ = quotePGIdent(sch);
                        return `        EXECUTE 'GRANT USAGE ON SCHEMA ${escapePGString(schQ)} TO ${escapePGString(bypassRoleQ)}';`;
                    }),
                    ...grantObjects.flatMap((obj) => {
                        const objQ = `${quotePGIdent(obj.Schema)}.${quotePGIdent(obj.Name)}`;
                        return [
                            `        IF to_regclass('${escapePGString(objQ)}') IS NOT NULL THEN`,
                            `            EXECUTE 'GRANT SELECT ON ${escapePGString(objQ)} TO ${escapePGString(bypassRoleQ)}';`,
                            `        END IF;`,
                        ];
                    }),
                ];
                statements.push(
                    `REVOKE ALL ON FUNCTION ${fnQ}(${paramTypes}) FROM PUBLIC;`
                );
                statements.push(
                    [
                        `DO $mj_rls_owner$`,
                        `DECLARE`,
                        `    v_grantee RECORD;`,
                        `    v_had_create BOOLEAN;`,
                        `BEGIN`,
                        `    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${bypassRole}') THEN`,
                        ...grantLines,
                        `        IF pg_catalog.pg_has_role(current_user, '${bypassRole}', 'MEMBER') THEN`,
                        `            SELECT pg_catalog.has_schema_privilege(r.oid, pg_catalog.to_regnamespace('${escapePGString(schemaQ)}'), 'CREATE')`,
                        `            INTO v_had_create`,
                        `            FROM pg_catalog.pg_roles r`,
                        `            WHERE r.rolname = '${bypassRole}';`,
                        `            IF NOT COALESCE(v_had_create, FALSE) THEN`,
                        `                EXECUTE 'GRANT CREATE ON SCHEMA ${escapePGString(schemaQ)} TO ${escapePGString(bypassRoleQ)}';`,
                        `            END IF;`,
                        `            EXECUTE 'ALTER FUNCTION ${escapePGString(fnQ)}(${escapePGString(paramTypes)}) OWNER TO ${escapePGString(bypassRoleQ)}';`,
                        `            IF NOT COALESCE(v_had_create, FALSE) THEN`,
                        `                EXECUTE 'REVOKE CREATE ON SCHEMA ${escapePGString(schemaQ)} FROM ${escapePGString(bypassRoleQ)}';`,
                        `            END IF;`,
                        `        ELSE`,
                        `            RAISE WARNING 'Skipping OWNER TO % for function %(%): current_user (%) is not a member of %. Run: GRANT % TO %;',`,
                        `                '${bypassRole}', '${escapePGString(fnQ)}', '${escapePGString(paramTypes)}', current_user, '${bypassRole}', '${bypassRole}', current_user;`,
                        `        END IF;`,
                        `        EXECUTE 'GRANT EXECUTE ON FUNCTION ${escapePGString(fnQ)}(${escapePGString(paramTypes)}) TO ${escapePGString(bypassRoleQ)}';`,
                        `    END IF;`,
                        `    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table`,
                        `    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.`,
                        `    FOR v_grantee IN`,
                        `        SELECT r.rolname`,
                        `        FROM pg_catalog.pg_roles r`,
                        `        WHERE r.rolname NOT LIKE 'pg\\_%' ESCAPE '\\'`,
                        `          AND (`,
                        `              has_table_privilege(r.oid, '${escapePGString(qualifiedTable)}', 'SELECT')`,
                        `              OR has_table_privilege(r.oid, '${escapePGString(qualifiedTable)}', 'INSERT')`,
                        `              OR has_table_privilege(r.oid, '${escapePGString(qualifiedTable)}', 'UPDATE')`,
                        `              OR has_table_privilege(r.oid, '${escapePGString(qualifiedTable)}', 'DELETE')`,
                        `              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')`,
                        `          )`,
                        `    LOOP`,
                        `        EXECUTE format('GRANT EXECUTE ON FUNCTION ${escapePGString(fnQ)}(${escapePGString(paramTypes)}) TO %I', v_grantee.rolname);`,
                        `    END LOOP;`,
                        `END $mj_rls_owner$;`,
                    ].join('\n')
                );
                const argList = helperCols.map(col => `${tableQ}.${quotePGIdent(col)}`).join(', ');
                policyExpr = `(\n    ${buildPGBypassBranch(bypassRole)} /* Bypass role: ${safeBypassComment} */\n    OR ${fnQ}(${argList})\n)`;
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
                    `-- Entity: ${safeEntityName} | Operation: ${spec.Op} | ${roleSummary}\n` +
                    `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable}\nFOR ${spec.Command}\nUSING (\n${IndentSQLBlock(policyExpr, 4)}\n);`
                );
            } else if (spec.Command === 'INSERT') {
                statements.push(
                    `-- Entity: ${safeEntityName} | Operation: ${spec.Op} | ${roleSummary}\n` +
                    `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable}\nFOR INSERT\nWITH CHECK (\n${IndentSQLBlock(policyExpr, 4)}\n);`
                );
            } else {
                statements.push(
                    `-- Entity: ${safeEntityName} | Operation: ${spec.Op} | ${roleSummary}\n` +
                    `CREATE POLICY ${quotePGIdent(policyName)} ON ${qualifiedTable}\nFOR UPDATE\nUSING (\n${IndentSQLBlock(policyExpr, 4)}\n)\nWITH CHECK (\n${IndentSQLBlock(policyExpr, 4)}\n);`
                );
            }
            statements.push(
                buildPGPolicyCommentWithExprMd5Block(
                    rules.SchemaName,
                    rules.BaseTable,
                    policyName,
                    ruleHash,
                    roleSummary
                )
            );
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

        // Ensure distinct native-RLS service logins and cdp_* roles writing Conversation child tables
        // hold EXECUTE on fn_mj_rls_is_conversation_soft_deleted (PUBLIC is revoked, triggers are SECURITY INVOKER).
        if (CONVERSATION_CHILD_TRIGGER_TABLES.has(rules.BaseTable) && (targetOps.has('Create') || targetOps.has('Update'))) {
            const softDelFnQ = `${schemaQ}."fn_mj_rls_is_conversation_soft_deleted"`;
            statements.push(
                [
                    `DO $mj_rls_softdel_acl$`,
                    `DECLARE`,
                    `    v_grantee RECORD;`,
                    `BEGIN`,
                    `    IF to_regprocedure('${escapePGString(softDelFnQ)}(uuid)') IS NOT NULL THEN`,
                    `        FOR v_grantee IN`,
                    `            SELECT r.rolname`,
                    `            FROM pg_catalog.pg_roles r`,
                    `            WHERE r.rolname NOT LIKE 'pg\\_%' ESCAPE '\\'`,
                    `              AND (`,
                    `                  r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')`,
                    `                  OR has_table_privilege(r.oid, '${escapePGString(qualifiedTable)}', 'INSERT')`,
                    `                  OR has_table_privilege(r.oid, '${escapePGString(qualifiedTable)}', 'UPDATE')`,
                    `              )`,
                    `        LOOP`,
                    `            EXECUTE format('GRANT EXECUTE ON FUNCTION ${escapePGString(softDelFnQ)}(uuid) TO %I', v_grantee.rolname);`,
                    `        END LOOP;`,
                    `    END IF;`,
                    `END $mj_rls_softdel_acl$;`,
                ].join('\n')
            );
        }

        return statements.join('\n\n');
    }

    public GenerateViewWrapper(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string {
        const bypassRole = options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE;
        const ruleHash = options?.RuleHash ?? ComputeRLSEntityRuleHash(rules, bypassRole);
        const schemaQ = quotePGIdent(rules.SchemaName);
        const qualifiedTable = `${schemaQ}.${quotePGIdent(rules.BaseTable)}`;
        const unfilteredViewQ = `${schemaQ}.${quotePGIdent(`${rules.BaseView}_Unfiltered`)}`;
        const publicViewQ = `${schemaQ}.${quotePGIdent(rules.BaseView)}`;
        const innerSelect = options?.BaseViewSelectSQL?.trim()
            ? options.BaseViewSelectSQL.trim()
            : `SELECT * FROM ${qualifiedTable}`;

        const outerAlias = '__mj_rls_outer__';
        const outerColMap = BuildRLSViewWrapperOuterColumnMap(rules.EntitySchema, outerAlias, quotePGIdent);
        const readAllowed = BuildRLSAllowedExpression(POSTGRESQL_RLS_PRIMITIVES, {
            Entity: entity,
            Rules: rules,
            OperationRule: rules.Operations.Read,
            BypassRoleName: bypassRole,
            OuterColumnMap: outerColMap,
            PreserveViews: true,
        });
        const roleSummary = FormatRLSOperationRoleSummary(rules.Operations.Read);

        const safeEntityName = SanitizeSQLLineComment(rules.EntityName);
        const safeSchemaView = SanitizeSQLLineComment(`${rules.SchemaName}.${rules.BaseView}`);
        const statements: string[] = [
            `-- Filtered View Wrapper RLS enforcement for ${safeEntityName} (${safeSchemaView})\n` +
            `-- ${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash}`,
        ];
        if (!options?.KeepNativeWritePolicies) {
            statements.push(
                `ALTER TABLE ${qualifiedTable} NO FORCE ROW LEVEL SECURITY;`,
                `ALTER TABLE ${qualifiedTable} DISABLE ROW LEVEL SECURITY;`,
            );
        }
        statements.push(
            `CREATE OR REPLACE VIEW ${unfilteredViewQ} AS\n${innerSelect};`,
            [
                `-- Entity: ${safeEntityName} | Operation: Read (View Wrapper) | ${roleSummary}`,
                `CREATE OR REPLACE VIEW ${publicViewQ} WITH (security_barrier = true) AS`,
                `SELECT *`,
                `FROM ${unfilteredViewQ} AS ${quotePGIdent(outerAlias)}`,
                `WHERE`,
                IndentSQLBlock(POSTGRESQL_RLS_PRIMITIVES.RenderNullSafeAllow(readAllowed), 4) + `;`,
            ].join('\n'),
            buildPGViewCommentWithExprMd5Block(rules.SchemaName, rules.BaseView, ruleHash, roleSummary),
        );
        return statements.join('\n\n');
    }

    public GenerateDropEnforcement(
        entity: EntityInfo,
        rules?: Pick<RLSEntityEnforcementRules, 'SchemaName' | 'BaseTable' | 'BaseView'>,
        options?: Pick<RLSEnforcementDDLOptions, 'BaseViewSelectSQL'>
    ): string {
        const schemaName = rules?.SchemaName ?? entity.SchemaName;
        const baseTable = rules?.BaseTable ?? entity.BaseTable;
        const baseView = rules?.BaseView ?? entity.BaseView;
        const schemaQ = quotePGIdent(schemaName);
        const qualifiedTable = `${schemaQ}.${quotePGIdent(baseTable)}`;
        const ident = sanitizePGIdent(baseTable);
        const statements: string[] = [
            `-- Drop PostgreSQL RLS enforcement for ${SanitizeSQLLineComment(entity.Name)} (${SanitizeSQLLineComment(`${schemaName}.${baseTable}`)})`,
        ];
        for (const spec of POSTGRESQL_OP_SPECS) {
            const policyName = `pol_rls_${ident}_${spec.PolicySuffix}`;
            statements.push(`DROP POLICY IF EXISTS ${quotePGIdent(policyName)} ON ${qualifiedTable};`);
        }
        statements.push(
            `ALTER TABLE IF EXISTS ${qualifiedTable} NO FORCE ROW LEVEL SECURITY;`,
            `ALTER TABLE IF EXISTS ${qualifiedTable} DISABLE ROW LEVEL SECURITY;`
        );
        for (const spec of POSTGRESQL_OP_SPECS) {
            const fnName = `fn_rls_${ident}_${spec.PolicySuffix}_check`;
            statements.push(
                `DO $mj_rls_drop$ DECLARE r record; BEGIN FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '${escapePGString(schemaName)}' AND p.proname = '${escapePGString(fnName)}' LOOP EXECUTE 'DROP FUNCTION IF EXISTS ' || r.sig; END LOOP; END $mj_rls_drop$;`
            );
        }
        if (options?.BaseViewSelectSQL?.trim() && baseView) {
            const publicViewQ = `${schemaQ}.${quotePGIdent(baseView)}`;
            const unfilteredViewQ = `${schemaQ}.${quotePGIdent(`${baseView}_Unfiltered`)}`;
            statements.push(
                `CREATE OR REPLACE VIEW ${publicViewQ} AS\n${options.BaseViewSelectSQL.trim()};`,
                `COMMENT ON VIEW ${publicViewQ} IS NULL;`,
                `DROP VIEW IF EXISTS ${unfilteredViewQ};`
            );
        }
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
 * Stamps `COMMENT ON POLICY` with BOTH the deterministic `@mj-rls-rule-hash:` marker AND the
 * live MD5 digest (`@mj-rls-expr-md5:`) of PostgreSQL's canonicalized `pg_policy` expression
 * (`polqual`, `polwithcheck`, `polcmd`, `polpermissive`) immediately after `CREATE POLICY`.
 * Live catalog introspection compares this stored digest against `pg_get_expr(...)` so out-of-band
 * `ALTER POLICY ... USING (true)` tampering is detected even though `ALTER POLICY` preserves comments.
 */
function buildPGPolicyCommentWithExprMd5Block(
    schemaName: string,
    tableName: string,
    policyName: string,
    ruleHash: string,
    summary: string
): string {
    const s = escapePGString(schemaName);
    const t = escapePGString(tableName);
    const p = escapePGString(policyName);
    const prefix = escapePGString(`${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash} | ${RLS_EXPR_MD5_MARKER_PREFIX} `);
    const suffix = escapePGString(` | ${summary}`);
    return [
        `DO $mj_rls_comment$`,
        `DECLARE`,
        `    v_expr_md5 TEXT;`,
        RLS_DIGEST_SEARCH_PATH_DECLARE,
        `BEGIN`,
        RLS_DIGEST_SEARCH_PATH_SET,
        `    SELECT md5(`,
        `        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\\x1f' ||`,
        `        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\\x1f' ||`,
        `        p.polcmd::text || E'\\x1f' ||`,
        `        p.polpermissive::text || E'\\x1f' ||`,
        `        COALESCE(`,
        `            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\\x1e' ORDER BY fn.oid)`,
        `             FROM pg_catalog.pg_proc fn`,
        `             WHERE fn.pronamespace = c.relnamespace`,
        `               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||`,
        `                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),`,
        `            ''`,
        `        )`,
        `    )`,
        `    INTO v_expr_md5`,
        `    FROM pg_catalog.pg_policy p`,
        `    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid`,
        `    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace`,
        `    WHERE n.nspname = '${s}' AND c.relname = '${t}' AND p.polname = '${p}';`,
        RLS_DIGEST_SEARCH_PATH_RESTORE,
        `    EXECUTE format(`,
        `        'COMMENT ON POLICY %I ON %I.%I IS %L',`,
        `        '${p}', '${s}', '${t}',`,
        `        '${prefix}' || COALESCE(v_expr_md5, '') || '${suffix}'`,
        `    );`,
        `END $mj_rls_comment$;`,
    ].join('\n');
}

/**
 * Stamps `COMMENT ON VIEW` on a View-layer RLS wrapper with BOTH `@mj-rls-rule-hash:` and
 * `@mj-rls-expr-md5:` (computed over `pg_get_viewdef(c.oid, true)` and `c.reloptions`) so
 * live catalog introspection catches altered view definitions or stripped `security_barrier`
 * options even if the view comment stays intact.
 */
function buildPGViewCommentWithExprMd5Block(
    schemaName: string,
    viewName: string,
    ruleHash: string,
    summary: string
): string {
    const s = escapePGString(schemaName);
    const v = escapePGString(viewName);
    const prefix = escapePGString(`${RLS_RULE_HASH_MARKER_PREFIX} ${ruleHash} | ${RLS_EXPR_MD5_MARKER_PREFIX} `);
    const suffix = escapePGString(` | ${summary}`);
    return [
        `DO $mj_rls_view_comment$`,
        `DECLARE`,
        `    v_view_md5 TEXT;`,
        RLS_DIGEST_SEARCH_PATH_DECLARE,
        `BEGIN`,
        RLS_DIGEST_SEARCH_PATH_SET,
        `    SELECT md5(`,
        `        COALESCE(pg_catalog.pg_get_viewdef(c.oid, true), '') || E'\\x1f' ||`,
        `        COALESCE(array_to_string(c.reloptions, ','), '')`,
        `    )`,
        `    INTO v_view_md5`,
        `    FROM pg_catalog.pg_class c`,
        `    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace`,
        `    WHERE n.nspname = '${s}' AND c.relname = '${v}' AND c.relkind = 'v';`,
        RLS_DIGEST_SEARCH_PATH_RESTORE,
        `    EXECUTE format(`,
        `        'COMMENT ON VIEW %I.%I IS %L',`,
        `        '${s}', '${v}',`,
        `        '${prefix}' || COALESCE(v_view_md5, '') || '${suffix}'`,
        `    );`,
        `END $mj_rls_view_comment$;`,
    ].join('\n');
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
        `DO $mj_rls_depviews$`,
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
        `          AND c.relname NOT ILIKE '%!_Unfiltered' ESCAPE '!'`,
        `    LOOP`,
        `        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);`,
        `    END LOOP;`,
        `END $mj_rls_depviews$;`,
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

function isSQLIdentChar(ch: string | undefined): boolean {
    return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Advances past a SQL string literal, quoted identifier, dollar-quoted string, or comment
 * starting at `sql[i]`. Returns the new index after the skipped token, or `-1` if `sql[i]`
 * does not begin a quoted/comment token.
 */
function skipPGSQLNonCodeToken(sql: string, i: number): number {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
        const nl = sql.indexOf('\n', i + 2);
        return nl === -1 ? sql.length : nl + 1;
    }
    if (ch === '/' && next === '*') {
        const end = sql.indexOf('*/', i + 2);
        return end === -1 ? sql.length : end + 2;
    }
    if (ch === "'") {
        let j = i + 1;
        while (j < sql.length) {
            if (sql[j] === "'") {
                if (sql[j + 1] === "'") {
                    j += 2;
                    continue;
                }
                return j + 1;
            }
            j++;
        }
        return sql.length;
    }
    if (ch === '"') {
        let j = i + 1;
        while (j < sql.length) {
            if (sql[j] === '"') {
                if (sql[j + 1] === '"') {
                    j += 2;
                    continue;
                }
                return j + 1;
            }
            j++;
        }
        return sql.length;
    }
    if (ch === '$') {
        const match = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(i));
        if (match) {
            const tag = match[0];
            const closeIdx = sql.indexOf(tag, i + tag.length);
            return closeIdx === -1 ? sql.length : closeIdx + tag.length;
        }
    }
    return -1;
}

/**
 * Strips redundant outer balanced parentheses wrapping an entire SQL expression.
 */
function stripOuterBalancedParens(sql: string): string {
    let current = sql.trim();
    while (current.startsWith('(') && current.endsWith(')')) {
        let depth = 0;
        let wrapsEntire = true;
        for (let i = 0; i < current.length; i++) {
            const skipped = skipPGSQLNonCodeToken(current, i);
            if (skipped !== -1) {
                i = skipped - 1;
                continue;
            }
            const ch = current[i];
            if (ch === '(') {
                depth++;
            } else if (ch === ')') {
                depth--;
                if (depth === 0 && i < current.length - 1) {
                    wrapsEntire = false;
                    break;
                }
            }
        }
        if (!wrapsEntire || depth !== 0) {
            break;
        }
        current = current.slice(1, -1).trim();
    }
    return current;
}

const SQL_BETWEEN_KEYWORD = 'BETWEEN';
const SQL_SELECT_KEYWORD = 'SELECT';
const PLPGSQL_INDENT_STEP = 4;

/**
 * Splits a SQL boolean expression on top-level (`depth === 0`) `OR` or `AND` keywords outside
 * string literals, quoted identifiers, and comments. Respects `BETWEEN ... AND ...` when
 * splitting on `AND`.
 */
function splitTopLevelPGSQLByKeyword(sql: string, keyword: 'OR' | 'AND'): string[] {
    const trimmed = stripOuterBalancedParens(sql);
    if (trimmed.length === 0) {
        return [];
    }
    const kwLen = keyword.length;
    const betweenLen = SQL_BETWEEN_KEYWORD.length;
    const parts: string[] = [];
    let depth = 0;
    let pendingBetweenAnd = 0;
    let partStart = 0;

    for (let i = 0; i < trimmed.length; i++) {
        const skipped = skipPGSQLNonCodeToken(trimmed, i);
        if (skipped !== -1) {
            i = skipped - 1;
            continue;
        }
        const ch = trimmed[i];
        if (ch === '(') {
            depth++;
            continue;
        }
        if (ch === ')') {
            depth = Math.max(0, depth - 1);
            continue;
        }
        if (depth !== 0) {
            continue;
        }
        if (
            keyword === 'AND' &&
            !isSQLIdentChar(trimmed[i - 1]) &&
            trimmed.slice(i, i + betweenLen).toUpperCase() === SQL_BETWEEN_KEYWORD &&
            !isSQLIdentChar(trimmed[i + betweenLen])
        ) {
            pendingBetweenAnd++;
            i += betweenLen - 1;
            continue;
        }
        if (
            !isSQLIdentChar(trimmed[i - 1]) &&
            trimmed.slice(i, i + kwLen).toUpperCase() === keyword &&
            !isSQLIdentChar(trimmed[i + kwLen])
        ) {
            if (keyword === 'AND' && pendingBetweenAnd > 0) {
                pendingBetweenAnd--;
                i += kwLen - 1;
                continue;
            }
            const chunk = trimmed.slice(partStart, i).trim();
            if (chunk.length > 0) {
                parts.push(chunk);
            }
            partStart = i + kwLen;
            i += kwLen - 1;
        }
    }

    const tail = trimmed.slice(partStart).trim();
    if (tail.length > 0) {
        parts.push(tail);
    }
    return parts.length > 0 ? parts : [trimmed];
}

/**
 * Returns true if `sql` contains a `SELECT` keyword outside string literals, identifiers, and comments.
 */
function containsPGSelectKeyword(sql: string): boolean {
    const selectLen = SQL_SELECT_KEYWORD.length;
    for (let i = 0; i < sql.length; i++) {
        const skipped = skipPGSQLNonCodeToken(sql, i);
        if (skipped !== -1) {
            i = skipped - 1;
            continue;
        }
        if (
            !isSQLIdentChar(sql[i - 1]) &&
            sql.slice(i, i + selectLen).toUpperCase() === SQL_SELECT_KEYWORD &&
            !isSQLIdentChar(sql[i + selectLen])
        ) {
            return true;
        }
    }
    return false;
}

/**
 * Renders one subquery-bearing disjunct inside a PL/pgSQL role block. If the disjunct is a
 * top-level `AND` conjunction containing cheap scalar guard(s) (e.g. `p_anchortype IS NOT NULL`)
 * ahead of subquery conjunct(s), emits nested `IF` statements so PostgreSQL never evaluates the
 * subquery SPI plan when the scalar guard is false or NULL.
 */
function renderPGSubqueryDisjunctCheck(disjunctSql: string, indentSpaces: number): string {
    const pad = ' '.repeat(indentSpaces);
    const andParts = splitTopLevelPGSQLByKeyword(disjunctSql, 'AND');
    if (andParts.length > 1) {
        const scalarGuards = andParts.filter(p => !containsPGSelectKeyword(p));
        const subqueryParts = andParts.filter(p => containsPGSelectKeyword(p));
        if (scalarGuards.length > 0 && subqueryParts.length > 0) {
            const guardExpr = scalarGuards.map(g => `(${g})`).join(' AND ');
            const innerExpr = subqueryParts.map(s => `(${s})`).join('\nAND ');
            return [
                `${pad}IF COALESCE((${guardExpr}), FALSE) THEN`,
                `${pad}    IF COALESCE((`,
                IndentSQLBlock(innerExpr, indentSpaces + PLPGSQL_INDENT_STEP * 2),
                `${pad}    ), FALSE) THEN`,
                `${pad}        RETURN TRUE;`,
                `${pad}    END IF;`,
                `${pad}END IF;`,
            ].join('\n');
        }
    }
    return [
        `${pad}IF COALESCE((`,
        IndentSQLBlock(disjunctSql, indentSpaces + PLPGSQL_INDENT_STEP),
        `${pad}), FALSE) THEN`,
        `${pad}    RETURN TRUE;`,
        `${pad}END IF;`,
    ].join('\n');
}

/**
 * Builds an imperative PL/pgSQL `DECLARE ... BEGIN ... END;` body for a PostgreSQL
 * `SECURITY DEFINER` RLS helper function. Evaluates user presence, deny roles, exempt roles,
 * each filtered role branch, cheap scalar disjuncts, and subquery disjuncts in an explicit
 * short-circuit `IF`-ladder so PostgreSQL skips unheld role branches and subquery InitPlans
 * on fast-path hits (exempt users, owners, unanchored rows).
 */
function buildPGPlpgsqlHelperBody(
    entity: EntityInfo,
    rules: RLSEntityEnforcementRules,
    opRule: RLSOperationEnforcementRule,
    outerColMap: Readonly<Record<string, string>>
): string {
    if (!opRule.HasAnyGrant) {
        return ['BEGIN', '    RETURN FALSE;', 'END;'].join('\n');
    }

    const bodyLines: string[] = [
        `DECLARE`,
        `    v_role_ids text[];`,
        `BEGIN`,
        `    IF NULLIF(current_setting('mj.user_id', true), '') IS NULL THEN`,
        `        RETURN FALSE;`,
        `    END IF;`,
        `    v_role_ids := string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',');`,
    ];

    if (opRule.DeniedRoleIDs.length > 0) {
        const deniedNames = (
            opRule.DeniedRoles && opRule.DeniedRoles.length > 0
                ? opRule.DeniedRoles
                : opRule.DeniedRoleIDs.map(id => ({ RoleID: id, RoleName: id }))
        ).map(r => SanitizeSQLBlockComment(r.RoleName));
        const deniedArr = opRule.DeniedRoleIDs.map(id => `'${escapePGString(id.toLowerCase())}'`).join(', ');
        bodyLines.push(
            `    /* Denied Role(s): ${deniedNames.join(', ')} */`,
            `    IF v_role_ids && ARRAY[${deniedArr}]::text[] THEN`,
            `        RETURN FALSE;`,
            `    END IF;`
        );
    }

    if (opRule.ExemptRoleIDs.length > 0) {
        const exemptNames = (
            opRule.ExemptRoles && opRule.ExemptRoles.length > 0
                ? opRule.ExemptRoles
                : opRule.ExemptRoleIDs.map(id => ({ RoleID: id, RoleName: id }))
        ).map(r => SanitizeSQLBlockComment(r.RoleName));
        const exemptArr = opRule.ExemptRoleIDs.map(id => `'${escapePGString(id.toLowerCase())}'`).join(', ');
        const exemptComment = exemptNames.length === 1
            ? `/* Role: ${exemptNames[0]} (exempt — no filter) */`
            : `/* Roles: ${exemptNames.join(', ')} (exempt — no filter) */`;
        bodyLines.push(
            `    ${exemptComment}`,
            `    IF v_role_ids && ARRAY[${exemptArr}]::text[] THEN`,
            `        RETURN TRUE;`,
            `    END IF;`
        );
    }

    const groupedBranches = BuildRLSFilteredRoleBranches(POSTGRESQL_RLS_PRIMITIVES, {
        Entity: entity,
        Rules: rules,
        OperationRule: opRule,
        BypassRoleName: null,
        OuterColumnMap: outerColMap,
        PreserveViews: false,
        InlineParentJoins: true,
    });

    for (const group of groupedBranches) {
        const commentLine =
            group.RoleLabels.length === 1
                ? `    /* Role: ${group.RoleLabels[0]} | Filter: ${group.FilterName} */`
                : `    /* Roles: ${group.RoleLabels.join(', ')} | Filter: ${group.FilterName} */`;
        const roleCondition =
            group.RoleIDs.length === 1
                ? `'${escapePGString(group.RoleIDs[0].toLowerCase())}' = ANY(v_role_ids)`
                : `v_role_ids && ARRAY[${group.RoleIDs.map(id => `'${escapePGString(id.toLowerCase())}'`).join(', ')}]::text[]`;

        bodyLines.push(commentLine, `    IF ${roleCondition} THEN`);

        const disjuncts = splitTopLevelPGSQLByKeyword(group.FilterSQL, 'OR');
        const scalarDisjuncts = disjuncts.filter(d => !containsPGSelectKeyword(d));
        const subqueryDisjuncts = disjuncts.filter(d => containsPGSelectKeyword(d));

        if (scalarDisjuncts.length > 0) {
            const scalarExpr = scalarDisjuncts.map(d => `(${d})`).join('\nOR ');
            bodyLines.push(
                `        IF COALESCE((`,
                IndentSQLBlock(scalarExpr, PLPGSQL_INDENT_STEP * 3),
                `        ), FALSE) THEN`,
                `            RETURN TRUE;`,
                `        END IF;`
            );
        }

        for (const sq of subqueryDisjuncts) {
            bodyLines.push(renderPGSubqueryDisjunctCheck(sq, PLPGSQL_INDENT_STEP * 2));
        }

        bodyLines.push(`    END IF;`);
    }

    bodyLines.push(`    RETURN FALSE;`, `END;`);
    return bodyLines.join('\n');
}
