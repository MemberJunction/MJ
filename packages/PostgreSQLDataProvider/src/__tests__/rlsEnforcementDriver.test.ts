import { describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    GenerateEntityRLSEnforcementPlan,
    RLS_EXPR_MD5_MARKER_PREFIX,
    RLS_RULE_HASH_MARKER_PREFIX,
} from '@memberjunction/generic-database-provider';
import { PostgreSQLRLSEnforcementDriver, RLS_HELPER_FUNCTION_COST } from '../rlsEnforcementDriver.js';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    Fields: Array<{ Name: string; IsVirtual?: boolean; IsComputed?: boolean; IsPrimaryKey?: boolean; Type?: string }>;
}): EntityInfo {
    const entity = new EntityInfo({
        ID: init.ID,
        Name: init.Name,
        SchemaName: init.SchemaName,
        BaseTable: init.BaseTable,
        BaseView: init.BaseView,
    });
    Object.defineProperty(entity, 'Fields', {
        value: init.Fields.map(f => ({
            Name: f.Name,
            IsVirtual: Boolean(f.IsVirtual),
            IsComputed: Boolean(f.IsComputed),
            IsPrimaryKey: Boolean(f.IsPrimaryKey),
            Type: f.Type ?? 'uniqueidentifier',
        })),
        configurable: true,
    });
    return entity;
}

const CONV_ID = '11111111-1111-1111-1111-111111111111';
const GP_ID = '33333333-3333-3333-3333-333333333333';
const ROLE_ADMIN = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ROLE_UI = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const FILTER_OWN_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const FILTER_SELF_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const FILTER_VIEW_ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

const convEntity = makeEntity({
    ID: CONV_ID,
    Name: 'MJ: Conversations',
    SchemaName: '__mj',
    BaseTable: 'Conversation',
    BaseView: 'vwConversations',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'UserID' },
        { Name: 'User', IsVirtual: true, Type: 'nvarchar' },
    ],
});

const graphPermEntity = makeEntity({
    ID: GP_ID,
    Name: 'MJ: Graph Permissions',
    SchemaName: '__mj',
    BaseTable: 'GraphPermission',
    BaseView: 'vwGraphPermissions',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'GraphID' },
        { Name: 'UserID' },
        { Name: 'PermissionLevel', Type: 'nvarchar' },
    ],
});

const ownFilter = new RowLevelSecurityFilterInfo({
    ID: FILTER_OWN_ID,
    Name: 'Own Conversations',
    FilterText: "\"UserID\" = '{{UserID}}'",
});

const selfRefFilter = new RowLevelSecurityFilterInfo({
    ID: FILTER_SELF_ID,
    Name: 'Self Ref Graph Perms',
    FilterText: "\"UserID\" = '{{UserID}}' OR \"GraphID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = '{{UserID}}' AND d.\"PermissionLevel\" = 'None')",
});

const viewFilter = new RowLevelSecurityFilterInfo({
    ID: FILTER_VIEW_ID,
    Name: 'View-Only User Filter',
    FilterText: "\"User\" = '{{UserEmail}}'",
});

const catalog = BuildRLSFilterCatalogFromMetadata([convEntity, graphPermEntity]);

describe('PostgreSQLRLSEnforcementDriver', () => {
    const driver = new PostgreSQLRLSEnforcementDriver();

    it('emits ENABLE + FORCE ROW LEVEL SECURITY, 4 policies, security_invoker view, and indexes for Native filters', () => {
        const perms = [
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_ADMIN,
                CanRead: true,
                CanCreate: true,
                CanUpdate: true,
                CanDelete: true,
            }),
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_UI,
                CanRead: true,
                ReadRLSFilterID: FILTER_OWN_ID,
                CanCreate: true,
                CreateRLSFilterID: FILTER_OWN_ID,
                CanUpdate: true,
                UpdateRLSFilterID: FILTER_OWN_ID,
                CanDelete: true,
                DeleteRLSFilterID: FILTER_OWN_ID,
            }),
        ];
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convEntity,
            perms,
            new Map([[FILTER_OWN_ID, ownFilter]]),
            catalog,
            { Mode: 'sensitive' }
        );

        expect(plan.Enabled).toBe(true);
        expect(plan.EffectiveLayer).toBe('Native');
        expect(plan.EnforcementDDL).toContain('ALTER TABLE "__mj"."Conversation" ENABLE ROW LEVEL SECURITY;');
        expect(plan.EnforcementDDL).toContain('ALTER TABLE "__mj"."Conversation" FORCE ROW LEVEL SECURITY;');
        expect(plan.EnforcementDDL).toMatch(/FOR SELECT\s+USING/);
        expect(plan.EnforcementDDL).toMatch(/FOR INSERT\s+WITH CHECK/);
        expect(plan.EnforcementDDL).toMatch(/FOR UPDATE\s+USING/);
        expect(plan.EnforcementDDL).toMatch(/FOR DELETE\s+USING/);
        expect(plan.EnforcementDDL).toContain('COMMENT ON POLICY');
        expect(plan.EnforcementDDL).toContain('@mj-rls-rule-hash:');
        expect(plan.EnforcementDDL).toContain('ALTER VIEW IF EXISTS "__mj"."vwConversations" SET (security_invoker = true, security_barrier = true);');
        expect(plan.EnforcementDDL).toContain('pg_catalog.pg_depend');
        expect(plan.IndexDDL).toContain('CREATE INDEX IF NOT EXISTS "idx_rls_conversation_userid"');
    });

    it('emits SECURITY DEFINER helper function owned by bypassRole when a Native PostgreSQL filter self-references its table (S1)', () => {
        const perms = [
            new EntityPermissionInfo({
                EntityID: GP_ID,
                RoleID: ROLE_UI,
                CanRead: true,
                ReadRLSFilterID: FILTER_SELF_ID,
            }),
        ];
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            graphPermEntity,
            perms,
            new Map([[FILTER_SELF_ID, selfRefFilter]]),
            catalog,
            { Mode: 'all' }
        );

        expect(plan.Enabled).toBe(true);
        expect(plan.EffectiveLayer).toBe('Native');
        expect(plan.Rules.RequiresSelfReferenceHelper).toBe(true);
        expect(plan.EnforcementDDL).toContain('SECURITY DEFINER');
        expect(plan.EnforcementDDL).toContain('SET search_path = pg_catalog, "__mj", pg_temp');
        expect(plan.EnforcementDDL).toContain('fn_rls_graphpermission_select_check');
        expect(plan.EnforcementDDL).toContain('OWNER TO "mj_rls_bypass"');
        // The helper declares a planner COST so a small table isn't seq-scanned with the
        // helper called on every row (the PG default of 100 makes the planner prefer that).
        expect(RLS_HELPER_FUNCTION_COST).toBe(1000);
        expect(plan.EnforcementDDL).toMatch(/LANGUAGE plpgsql\s+STABLE\s+COST 1000\s+SECURITY DEFINER/);
    });

    it('emits vwX_Unfiltered + security_barrier filtered vwX wrapper alongside native write policies (B2)', () => {
        const perms = [
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_UI,
                CanRead: true,
                ReadRLSFilterID: FILTER_VIEW_ID,
            }),
        ];
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convEntity,
            perms,
            new Map([[FILTER_VIEW_ID, viewFilter]]),
            catalog,
            { Mode: 'sensitive' }
        );

        expect(plan.Enabled).toBe(true);
        expect(plan.EffectiveLayer).toBe('View');
        expect(plan.NativeOperations).toEqual(['Create', 'Update', 'Delete']);
        expect(plan.EnforcementDDL).toContain('CREATE OR REPLACE VIEW "__mj"."vwConversations_Unfiltered"');
        expect(plan.EnforcementDDL).toContain('CREATE OR REPLACE VIEW "__mj"."vwConversations" WITH (security_barrier = true)');
        expect(plan.EnforcementDDL).toContain("pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')");
    });

    it('B1/B3: subtracts Deny roles and switches dependent joining views to security_invoker = true', () => {
        const ROLE_DENY = '99999999-9999-4999-8999-999999999999';
        const childEntity = makeEntity({
            ID: '66666666-6666-4666-8666-666666666666',
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'ConversationID' }],
        });
        Object.defineProperty(childEntity.Fields[1], 'RelatedEntityID', { value: CONV_ID });
        const perms = [
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_ADMIN, Type: 'Allow', CanRead: true }),
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_UI, Type: 'Allow', CanRead: true, ReadRLSFilterID: FILTER_OWN_ID }),
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_DENY, Type: 'Deny', CanRead: true }),
        ];
        const fullCat = BuildRLSFilterCatalogFromMetadata([convEntity, childEntity]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convEntity,
            perms,
            new Map([[FILTER_OWN_ID, ownFilter]]),
            fullCat,
            { Mode: 'sensitive' },
            undefined,
            [convEntity, childEntity]
        );
        expect(plan.EnforcementDDL).toContain('/* Denied Role(s):');
        expect(plan.EnforcementDDL).toMatch(
            new RegExp(`AND NOT \\([\\s\\S]*?ARRAY\\['${ROLE_DENY}'\\]::text\\[\\]`)
        );
        expect(plan.EnforcementDDL).toContain('ALTER VIEW IF EXISTS "__mj"."vwConversationDetails" SET (security_invoker = true, security_barrier = true);');
    });

    it('maps MJ SQL Server field types cleanly to PostgreSQL parameter types in SECURITY DEFINER helpers', () => {
        const typedEntity = makeEntity({
            ID: '44444444-4444-4444-8444-444444444444',
            Name: 'MJ: Graph Permissions',
            SchemaName: '__mj',
            BaseTable: 'GraphPermission',
            BaseView: 'vwGraphPermissions',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'GraphID', Type: 'uniqueidentifier' },
                { Name: 'UserID', Type: 'uniqueidentifier' },
                { Name: 'CreatedAt', Type: 'datetimeoffset' },
                { Name: 'Rank', Type: 'tinyint' },
            ],
        });
        const typedSelfFilter = new RowLevelSecurityFilterInfo({
            ID: '55555555-5555-4555-8555-555555555555',
            Name: 'Typed Self Ref',
            FilterText: "\"UserID\" = '{{UserID}}' AND \"CreatedAt\" IS NOT NULL AND \"Rank\" > 0 AND \"GraphID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = '{{UserID}}')",
        });
        const cat = BuildRLSFilterCatalogFromMetadata([typedEntity]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            typedEntity,
            [new EntityPermissionInfo({ EntityID: typedEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: typedSelfFilter.ID })],
            new Map([[typedSelfFilter.ID, typedSelfFilter]]),
            cat,
            { Mode: 'all' }
        );
        expect(plan.EnforcementDDL).toContain('p_createdat timestamptz');
        expect(plan.EnforcementDDL).toContain('p_rank smallint');
        expect(plan.EnforcementDDL).not.toContain('datetimeoffset');
    });

    it('embeds live policy expression MD5 digest (@mj-rls-expr-md5:) inside COMMENT ON POLICY block', () => {
        const perms = [
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_UI,
                CanRead: true,
                ReadRLSFilterID: FILTER_OWN_ID,
            }),
        ];
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convEntity,
            perms,
            new Map([[FILTER_OWN_ID, ownFilter]]),
            catalog,
            { Mode: 'sensitive' }
        );
        expect(plan.EnforcementDDL).toContain(RLS_EXPR_MD5_MARKER_PREFIX);
        expect(plan.EnforcementDDL).toContain('pg_catalog.pg_get_expr(p.polqual, p.polrelid)');
        expect(plan.EnforcementDDL).toContain('DO $mj_rls_comment$');
    });
});

describe('PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner integrity checks', () => {
    const hash = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
    const digest = '0123456789abcdef0123456789abcdef';
    const validComment = `${RLS_RULE_HASH_MARKER_PREFIX} ${hash} | ${RLS_EXPR_MD5_MARKER_PREFIX} ${digest} | Filtered: UI`;

    function makePolRows(overrides?: Partial<{
        rls_enabled: boolean;
        rls_forced: boolean;
        live_expr_md5: string;
        cmds: string[];
    }>) {
        const cmds = overrides?.cmds ?? ['r', 'a', 'w', 'd'];
        const suffixByCmd: Record<string, string> = { r: 'select', a: 'insert', w: 'update', d: 'delete' };
        return cmds.map(cmd => ({
            schema_name: '__mj',
            table_name: 'Conversation',
            rls_enabled: overrides?.rls_enabled ?? true,
            rls_forced: overrides?.rls_forced ?? true,
            policy_name: `pol_rls_conversation_${suffixByCmd[cmd] ?? cmd}`,
            policy_cmd: cmd,
            qual_expr: '(("UserID")::text = current_setting(\'mj.user_id\', true))',
            with_check_expr: '',
            live_expr_md5: overrides?.live_expr_md5 ?? digest,
            comment: validComment,
        }));
    }

    it('reports zero integrity violations when relrowsecurity, relforcerowsecurity, 4 command digests, and dependent view reloptions are intact', async () => {
        const state = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
                if (sql.includes('current_user::text')) {
                    return [{ current_user_name: 'mj_migrator', is_exempt: true, active_policy_count: 4 }] as unknown as T[];
                }
                if (sql.includes('pg_catalog.pg_get_expr')) {
                    return makePolRows() as unknown as T[];
                }
                if (sql.includes('WITH RECURSIVE rls_tables')) {
                    return [{
                        src_schema: '__mj',
                        src_table: 'Conversation',
                        view_schema: '__mj',
                        view_name: 'vwConversations',
                        reloptions: ['security_invoker=true', 'security_barrier=true'],
                    }] as unknown as T[];
                }
                return [] as T[];
            }
        );

        expect(state.PolicyHashes.get('__mj.conversation')).toBe(hash);
        expect(state.IntegrityViolationsByTable?.size ?? 0).toBe(0);
    });

    it('detects DISABLE RLS, NO FORCE RLS, altered policy predicate digest, missing command policy, and stripped view security_invoker', async () => {
        const state = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
                if (sql.includes('current_user::text')) {
                    return [{ current_user_name: 'mj_migrator', is_exempt: true, active_policy_count: 3 }] as unknown as T[];
                }
                if (sql.includes('pg_catalog.pg_get_expr')) {
                    return makePolRows({
                        rls_enabled: false,
                        rls_forced: false,
                        live_expr_md5: 'ffffffffffffffffffffffffffffffff',
                        cmds: ['r', 'a', 'w'],
                    }) as unknown as T[];
                }
                if (sql.includes('WITH RECURSIVE rls_tables')) {
                    return [{
                        src_schema: '__mj',
                        src_table: 'Conversation',
                        view_schema: '__mj',
                        view_name: 'vwConversations',
                        reloptions: [],
                    }] as unknown as T[];
                }
                return [] as T[];
            }
        );

        const violations = state.IntegrityViolationsByTable?.get('__mj.conversation') ?? [];
        expect(violations.some(v => v.includes('relrowsecurity = false'))).toBe(true);
        expect(violations.some(v => v.includes('relforcerowsecurity = false'))).toBe(true);
        expect(violations.some(v => v.includes('expression drifted from compiled digest'))).toBe(true);
        expect(violations.some(v => v.includes('3/4 command policies'))).toBe(true);
        expect(violations.some(v => v.includes('vwConversations') && v.includes('security_invoker=true'))).toBe(true);
    });

    it('detects stale PG RLS helper EXECUTE grants for newly table-privileged roles and PUBLIC EXECUTE drift (F4)', async () => {
        const capturedSql: string[] = [];
        const state = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
                capturedSql.push(sql);
                if (sql.includes('current_user::text')) {
                    return [{ current_user_name: 'mj_migrator', is_exempt: true, active_policy_count: 4 }] as unknown as T[];
                }
                if (sql.includes('pg_catalog.pg_get_expr')) {
                    return makePolRows() as unknown as T[];
                }
                if (sql.includes('WITH policy_helpers AS')) {
                    return [
                        {
                            schema_name: '__mj',
                            table_name: 'Conversation',
                            fn_name: 'fn_rls_conversation_select_check',
                            issue_kind: 'missing_role_execute',
                            role_name: 'late_app_reader',
                        },
                        {
                            schema_name: '__mj',
                            table_name: 'Conversation',
                            fn_name: 'fn_rls_conversation_select_check',
                            issue_kind: 'public_execute',
                            role_name: 'PUBLIC',
                        },
                    ] as unknown as T[];
                }
                if (sql.includes('WITH RECURSIVE rls_tables')) {
                    return [{
                        src_schema: '__mj',
                        src_table: 'Conversation',
                        view_schema: '__mj',
                        view_name: 'vwConversations',
                        reloptions: ['security_invoker=true', 'security_barrier=true'],
                    }] as unknown as T[];
                }
                return [] as T[];
            }
        );

        const violations = state.IntegrityViolationsByTable?.get('__mj.conversation') ?? [];
        expect(violations.some(v => v.includes('late_app_reader') && v.includes('fn_rls_conversation_select_check'))).toBe(true);
        expect(violations.some(v => v.includes('PUBLIC') && v.includes('fn_rls_conversation_select_check'))).toBe(true);
        // Verify pg_ system-role exclusion escapes underscore so user roles like pgapp/pgbouncer are NOT skipped
        const helperAclSql = capturedSql.find(q => q.includes('missing_role_execute')) ?? '';
        expect(helperAclSql).toContain("r.rolname NOT LIKE 'pg\\_%' ESCAPE '\\'");
        // Verify _Unfiltered SQL predicate escapes literal underscore
        const depViewSql = capturedSql.find(q => q.includes('WITH RECURSIVE rls_tables')) ?? '';
        expect(depViewSql).toContain("vc.relname NOT ILIKE '%!_Unfiltered' ESCAPE '!'");
    });

    it('matches the "| PassThrough (" comment segment exactly during live introspection', async () => {
        const filterNamedPassThroughComment = `${RLS_RULE_HASH_MARKER_PREFIX} ${hash} | ${RLS_EXPR_MD5_MARKER_PREFIX} ${digest} | Filtered=[e0: UI: PassThrough Access]`;
        const realPassThroughComment = `${RLS_RULE_HASH_MARKER_PREFIX} ${hash} | ${RLS_EXPR_MD5_MARKER_PREFIX} ${digest} | PassThrough (Read)`;

        const runWithComment = async (comment: string) =>
            PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
                async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
                    if (sql.includes('current_user::text')) {
                        return [{ current_user_name: 'mj_migrator', is_exempt: true, active_policy_count: 4 }] as unknown as T[];
                    }
                    if (sql.includes('pg_catalog.pg_get_expr')) {
                        return makePolRows().map(row => (row.policy_cmd === 'r' ? { ...row, comment } : row)) as unknown as T[];
                    }
                    if (sql.includes('WITH RECURSIVE rls_tables')) {
                        return [{
                            src_schema: '__mj',
                            src_table: 'Conversation',
                            view_schema: '__mj',
                            view_name: 'vwConversations',
                            reloptions: [],
                        }] as unknown as T[];
                    }
                    return [] as T[];
                }
            );

        // Comment with "PassThrough" inside the Filtered segment is not treated as pass-through
        const filteredState = await runWithComment(filterNamedPassThroughComment);
        const filteredViolations = filteredState.IntegrityViolationsByTable?.get('__mj.conversation') ?? [];
        expect(filteredViolations.some(v => v.includes('vwConversations') && v.includes('security_invoker=true'))).toBe(true);

        // Comment with the "| PassThrough (Read)" segment is treated as pass-through
        const passThroughState = await runWithComment(realPassThroughComment);
        const passThroughViolations = passThroughState.IntegrityViolationsByTable?.get('__mj.conversation') ?? [];
        expect(passThroughViolations.some(v => v.includes('vwConversations'))).toBe(false);
    });

    it('uses ESCAPE on the _Unfiltered exclusion in buildPGDependentViewSecurityInvokerBlock', () => {
        const driver = new PostgreSQLRLSEnforcementDriver();
        const entity = makeEntity({
            ID: CONV_ID,
            Name: 'Conversation',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
            ],
        });
        const perm = new EntityPermissionInfo({
            EntityID: entity.ID,
            RoleID: ROLE_UI,
            Role: 'UI',
            CanRead: true,
            ReadRLSFilterID: FILTER_OWN_ID,
        });
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_OWN_ID,
            Name: 'Own Rows',
            FilterText: `"UserID" = '{{UserID}}'`,
        });
        const rules = CompileRLSEntityEnforcementRules(
            entity,
            [perm],
            new Map([[FILTER_OWN_ID, filter]]),
            BuildRLSFilterCatalogFromMetadata([entity]),
            'postgresql'
        );
        const ddl = driver.GenerateNativeEnforcement(entity, rules, { NativeOperations: ['Read'] });
        expect(ddl).toContain("AND c.relname NOT ILIKE '%!_Unfiltered' ESCAPE '!'");
    });

    it('sanitizes dollar-quotes and newlines in PG helper DDL and revokes EXECUTE on fn_rls_*_check from PUBLIC', () => {
        const driver = new PostgreSQLRLSEnforcementDriver();
        const entity = makeEntity({
            ID: CONV_ID,
            Name: "Evil $$ $mj_rls_fn$\nDROP TABLE x; -- */",
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
            ],
        });
        const perm = new EntityPermissionInfo({
            EntityID: entity.ID,
            RoleID: ROLE_UI,
            Role: "UI $$ $mj_rls_fn$ */ \r\nSELECT 1",
            CanRead: true,
            ReadRLSFilterID: FILTER_SELF_ID,
        });
        // Self-referencing filter forces generation of SECURITY DEFINER helper fn_rls_conversation_select_check
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_SELF_ID,
            Name: "SelfRef $$ $mj_rls_fn$ */ \nDROP SCHEMA x",
            FilterText: `"UserID" = '{{UserID}}' OR "ID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = '{{UserID}}')`,
        });
        const rules = CompileRLSEntityEnforcementRules(
            entity,
            [perm],
            new Map([[FILTER_SELF_ID, filter]]),
            BuildRLSFilterCatalogFromMetadata([entity]),
            'postgresql'
        );
        const ddl = driver.GenerateNativeEnforcement(entity, rules, { NativeOperations: ['Read'] });
        // Helper function must use tagged $mj_rls_fn$ delimiter and NEVER allow unescaped $$ or $mj_rls_fn$ inside comments
        expect(ddl).toContain('AS $mj_rls_fn$');
        expect(ddl).toContain('$mj_rls_fn$;');
        const fnBodyMatch = /AS \$mj_rls_fn\$([\s\S]*?)\$mj_rls_fn\$;/.exec(ddl);
        expect(fnBodyMatch).not.toBeNull();
        expect(fnBodyMatch![1]).not.toContain('$$');
        expect(fnBodyMatch![1]).not.toContain('$mj_rls_fn$');
        expect(ddl).not.toMatch(/^\s*DROP TABLE/m);
        expect(ddl).not.toMatch(/^\s*DROP SCHEMA/m);
        // Item 9 + SF3: EXECUTE on fn_rls_*_check MUST be revoked from PUBLIC and granted to all non-pg_ table-privileged roles (escaping underscore so pgapp/pgbouncer are included)
        expect(ddl).toContain('REVOKE ALL ON FUNCTION "__mj"."fn_rls_conversation_select_check"');
        expect(ddl).toContain('FROM PUBLIC;');
        expect(ddl).toContain("WHERE r.rolname NOT LIKE 'pg\\_%' ESCAPE '\\'");
        expect(ddl).toContain('has_table_privilege(r.oid,');
    });

    it('grants EXECUTE on fn_mj_rls_is_conversation_soft_deleted to cdp roles and table DML roles on Conversation child tables', () => {
        const driver = new PostgreSQLRLSEnforcementDriver();
        const entity = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'ConversationID' },
                { Name: 'UserID' },
            ],
        });
        const perm = new EntityPermissionInfo({
            EntityID: entity.ID,
            RoleID: ROLE_UI,
            Role: 'UI',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            ReadRLSFilterID: FILTER_SELF_ID,
            CreateRLSFilterID: FILTER_SELF_ID,
            UpdateRLSFilterID: FILTER_SELF_ID,
        });
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_SELF_ID,
            Name: 'UI: Own Details',
            FilterText: `"UserID" = '{{UserID}}'`,
        });
        const rules = CompileRLSEntityEnforcementRules(
            entity,
            [perm],
            new Map([[FILTER_SELF_ID, filter]]),
            BuildRLSFilterCatalogFromMetadata([entity]),
            'postgresql'
        );
        const ddl = driver.GenerateNativeEnforcement(entity, rules, { NativeOperations: ['Read', 'Create', 'Update'] });
        expect(ddl).toContain('fn_mj_rls_is_conversation_soft_deleted');
        expect(ddl).toContain("r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')");
        expect(ddl).toContain("r.rolname NOT LIKE 'pg\\_%' ESCAPE '\\'");
        expect(ddl).toContain("has_table_privilege(r.oid, '\"__mj\".\"ConversationDetail\"', 'INSERT')");
    });

    it('emits SECURITY DEFINER helper with explicit substrate SELECT grants (never ALL TABLES IN SCHEMA) when querying locked-down RecordAccessGrant / vwUserEffectivePrincipals even without self-reference (Slice 4)', () => {
        const driver = new PostgreSQLRLSEnforcementDriver();
        const ragEntity = makeEntity({
            ID: '99999999-9999-4999-8999-111111111111',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'EntityID', Type: 'uniqueidentifier' },
                { Name: 'RecordUUID', Type: 'uniqueidentifier' },
                { Name: 'PrincipalType', Type: 'nvarchar' },
                { Name: 'PrincipalID', Type: 'uniqueidentifier' },
                { Name: 'CanRead', Type: 'bit' },
            ],
        });
        const convWithComputed = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'UserID', Type: 'uniqueidentifier' },
                { Name: 'LinkedEntityID', Type: 'uniqueidentifier' },
                { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: true, Type: 'uniqueidentifier' },
            ],
        });
        const ragFilter = new RowLevelSecurityFilterInfo({
            ID: '77777777-7777-4777-8777-222222222222',
            Name: 'Grant + Effective Principals Lookup',
            FilterText:
                `"UserID" = '{{UserID}}' OR EXISTS (` +
                `SELECT 1 FROM "__mj"."RecordAccessGrant" AS rag ` +
                `INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep ` +
                `ON uep."PrincipalType" = rag."PrincipalType" AND uep."PrincipalID" = rag."PrincipalID" ` +
                `WHERE rag."EntityID" = "LinkedEntityID" AND rag."RecordUUID" = "LinkedRecordUUID" AND uep."UserID" = '{{UserID}}' AND rag."CanRead" = TRUE)`,
        });
        const cat = BuildRLSFilterCatalogFromMetadata([ragEntity, convWithComputed]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convWithComputed,
            [new EntityPermissionInfo({ EntityID: convWithComputed.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: ragFilter.ID })],
            new Map([[ragFilter.ID, ragFilter]]),
            cat,
            { Mode: 'sensitive' }
        );

        expect(plan.EffectiveLayer).toBe('Native');
        expect(plan.Rules.RequiresSelfReferenceHelper).toBe(false);
        expect(plan.EnforcementDDL).toContain('CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversation_select_check"');
        expect(plan.EnforcementDDL).toContain('SECURITY DEFINER');
        expect(plan.EnforcementDDL).toContain('OWNER TO "mj_rls_bypass"');
        expect(plan.EnforcementDDL).toContain('p_linkedrecorduuid uuid');
        expect(plan.EnforcementDDL).toContain('GRANT SELECT ON "__mj"."RecordAccessGrant" TO "mj_rls_bypass"');
        expect(plan.EnforcementDDL).toContain('GRANT SELECT ON "__mj"."vwUserEffectivePrincipals" TO "mj_rls_bypass"');
        expect(plan.EnforcementDDL).toContain('GRANT SELECT ON "__mj"."PrincipalGroupMember" TO "mj_rls_bypass"');
        expect(plan.EnforcementDDL).not.toContain('ALL TABLES IN SCHEMA');
        // Non-superuser managed PG (Aurora/RDS) requires temporary CREATE on the schema for ALTER FUNCTION ... OWNER TO
        expect(plan.EnforcementDDL).toContain('pg_catalog.pg_has_role(current_user');
        expect(plan.EnforcementDDL).toContain('has_schema_privilege(');
        expect(plan.EnforcementDDL).toContain('GRANT CREATE ON SCHEMA "__mj" TO "mj_rls_bypass"');
        expect(plan.EnforcementDDL).toContain('REVOKE CREATE ON SCHEMA "__mj" FROM "mj_rls_bypass"');
        expect(plan.EnforcementDDL).toContain('RAISE WARNING');
        expect(plan.EnforcementDDL).toContain('not a member of');
    });

    it('Pillar 2: wraps policies referencing materialized __mj."UserEffectivePrincipal" in SECURITY DEFINER helper with explicit GRANT SELECT', () => {
        const driver = new PostgreSQLRLSEnforcementDriver();
        const ragEntity = makeEntity({
            ID: '99999999-9999-4999-8999-222222222222',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'EntityID', Type: 'uniqueidentifier' },
                { Name: 'RecordUUID', Type: 'uniqueidentifier' },
                { Name: 'PrincipalType', Type: 'nvarchar' },
                { Name: 'PrincipalID', Type: 'uniqueidentifier' },
                { Name: 'CanRead', Type: 'bit' },
            ],
        });
        const convEnt = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'UserID', Type: 'uniqueidentifier' },
            ],
        });
        const uepFilter = new RowLevelSecurityFilterInfo({
            ID: '77777777-7777-4777-8777-333333333333',
            Name: 'Direct Materialized UEP Filter',
            FilterText:
                `"UserID" = '{{UserID}}' OR "ID" IN (` +
                `SELECT rag."RecordUUID" FROM "__mj"."RecordAccessGrant" AS rag ` +
                `INNER JOIN "__mj"."UserEffectivePrincipal" AS uep ` +
                `ON uep."PrincipalType" = rag."PrincipalType" AND uep."PrincipalID" = rag."PrincipalID" ` +
                `WHERE uep."UserID" = '{{UserID}}' AND (uep."ExpiresAt" IS NULL OR uep."ExpiresAt" > NOW()) AND rag."CanRead" = TRUE)`,
        });
        const cat = BuildRLSFilterCatalogFromMetadata([ragEntity, convEnt]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convEnt,
            [new EntityPermissionInfo({ EntityID: convEnt.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: uepFilter.ID })],
            new Map([[uepFilter.ID, uepFilter]]),
            cat,
            { Mode: 'sensitive' }
        );
        expect(plan.EffectiveLayer).toBe('Native');
        expect(plan.EnforcementDDL).toContain('SECURITY DEFINER');
        expect(plan.EnforcementDDL).toContain('GRANT SELECT ON "__mj"."UserEffectivePrincipal" TO "mj_rls_bypass"');
        expect(plan.EnforcementDDL).toContain('LANGUAGE plpgsql');
        expect(plan.EnforcementDDL).toContain('v_role_ids :=');
        // Scalar owner check short-circuits BEFORE RecordAccessGrant subquery
        const scalarPos = plan.EnforcementDDL.indexOf('p_userid =');
        const grantPos = plan.EnforcementDDL.indexOf('RecordAccessGrant');
        expect(scalarPos).toBeGreaterThan(-1);
        expect(grantPos).toBeGreaterThan(scalarPos);
    });

    it('Pillar 3: emits PL/pgSQL short-circuit IF-ladder with nested scalar guards ahead of polymorphic subqueries', () => {
        const driver = new PostgreSQLRLSEnforcementDriver();
        const ROLE_DENY = '99999999-9999-4999-8999-888888888888';
        const convEnt = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'UserID', Type: 'uniqueidentifier' },
                { Name: 'AnchorType', Type: 'nvarchar' },
            ],
        });
        const ragEntity = makeEntity({
            ID: '99999999-9999-4999-8999-222222222222',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'RecordUUID', Type: 'uniqueidentifier' },
            ],
        });
        const guardedFilter = new RowLevelSecurityFilterInfo({
            ID: '77777777-7777-4777-8777-444444444444',
            Name: 'Guarded Polymorphic Filter',
            FilterText:
                `"UserID" = '{{UserID}}' OR ("AnchorType" IS NOT NULL AND EXISTS (` +
                `SELECT 1 FROM "__mj"."RecordAccessGrant" AS rag WHERE rag."RecordUUID" = "ID"))`,
        });
        const cat = BuildRLSFilterCatalogFromMetadata([ragEntity, convEnt]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convEnt,
            [
                new EntityPermissionInfo({ EntityID: convEnt.ID, RoleID: ROLE_DENY, Type: 'Deny', CanRead: true }),
                new EntityPermissionInfo({ EntityID: convEnt.ID, RoleID: ROLE_ADMIN, Type: 'Allow', CanRead: true }),
                new EntityPermissionInfo({ EntityID: convEnt.ID, RoleID: ROLE_UI, Type: 'Allow', CanRead: true, ReadRLSFilterID: guardedFilter.ID }),
            ],
            new Map([[guardedFilter.ID, guardedFilter]]),
            cat,
            { Mode: 'sensitive' }
        );
        expect(plan.EffectiveLayer).toBe('Native');
        expect(plan.EnforcementDDL).toContain('LANGUAGE plpgsql');
        const denyIdx = plan.EnforcementDDL.indexOf(`ARRAY['${ROLE_DENY}']::text[]`);
        const exemptIdx = plan.EnforcementDDL.indexOf(`ARRAY['${ROLE_ADMIN}']::text[]`);
        const uiIdx = plan.EnforcementDDL.indexOf(`'${ROLE_UI}' = ANY(v_role_ids)`);
        const guardIdx = plan.EnforcementDDL.indexOf('IF COALESCE(((p_anchortype IS NOT NULL)), FALSE) THEN');
        expect(denyIdx).toBeGreaterThan(-1);
        expect(exemptIdx).toBeGreaterThan(denyIdx);
        expect(uiIdx).toBeGreaterThan(exemptIdx);
        expect(guardIdx).toBeGreaterThan(uiIdx);
    });
});
