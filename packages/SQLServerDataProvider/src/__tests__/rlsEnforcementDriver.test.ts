import { describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    GenerateEntityRLSEnforcementPlan,
} from '@memberjunction/generic-database-provider';
import { SQLServerRLSEnforcementDriver } from '../rlsEnforcementDriver';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    Fields: Array<{ Name: string; IsVirtual?: boolean; IsPrimaryKey?: boolean; SQLFullType?: string; Type?: string }>;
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
            IsPrimaryKey: Boolean(f.IsPrimaryKey),
            SQLFullType: f.SQLFullType ?? 'UNIQUEIDENTIFIER',
            Type: f.Type ?? 'uniqueidentifier',
        })),
        configurable: true,
    });
    return entity;
}

const CONV_ID = '11111111-1111-1111-1111-111111111111';
const ROLE_ADMIN = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ROLE_UI = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const FILTER_OWN_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const FILTER_VIEW_ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

const convEntity = makeEntity({
    ID: CONV_ID,
    Name: 'MJ: Conversations',
    SchemaName: '__mj',
    BaseTable: 'Conversation',
    BaseView: 'vwConversations',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'UserID', SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'ExternalID', SQLFullType: 'NVARCHAR(255)', Type: 'nvarchar' },
        { Name: 'User', IsVirtual: true, SQLFullType: 'NVARCHAR(255)', Type: 'nvarchar' },
    ],
});

const ownFilter = new RowLevelSecurityFilterInfo({
    ID: FILTER_OWN_ID,
    Name: 'Own Conversations',
    FilterText: "UserID = '{{UserID}}'",
});

const viewFilter = new RowLevelSecurityFilterInfo({
    ID: FILTER_VIEW_ID,
    Name: 'View-Only User Filter',
    FilterText: "User = '{{UserEmail}}'",
});

const catalog = BuildRLSFilterCatalogFromMetadata([convEntity]);

describe('SQLServerRLSEnforcementDriver', () => {
    const driver = new SQLServerRLSEnforcementDriver();

    it('emits WITH SCHEMABINDING inline TVFs, 3VL-safe FILTER + 4 BLOCK predicates, bypass role, and indexes for Native filters', () => {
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
        expect(plan.EnforcementDDL).toContain('WITH SCHEMABINDING');
        expect(plan.EnforcementDDL).toContain("IS_MEMBER(N'mj_rls_bypass') = 1");
        expect(plan.EnforcementDDL).toContain("SESSION_CONTEXT(N'mj.user_id')");
        expect(plan.EnforcementDDL).toContain("SESSION_CONTEXT(N'mj.role_ids')");
        expect(plan.EnforcementDDL).toContain('ADD FILTER PREDICATE [__mj].[fn_rls_Conversation_read]([UserID]) ON [__mj].[Conversation]');
        expect(plan.EnforcementDDL).toContain('ADD BLOCK PREDICATE [__mj].[fn_rls_Conversation_create]([UserID]) ON [__mj].[Conversation] AFTER INSERT');
        expect(plan.EnforcementDDL).toContain('BEFORE UPDATE');
        expect(plan.EnforcementDDL).toContain('AFTER UPDATE');
        expect(plan.EnforcementDDL).toContain('BEFORE DELETE');
        // Direct 3VL-safe boolean predicate (no CASE WHEN wrapper; scalar CHARINDEX role check for sargability)
        expect(plan.EnforcementDDL).toContain('CHARINDEX(N\',');
        expect(plan.EnforcementDDL).not.toContain('STRING_SPLIT(');
        expect(plan.EnforcementDDL).toContain('/* Bypass role: mj_rls_bypass */');
        expect(plan.EnforcementDDL).toContain('@mj-rls-rule-hash:');
        expect(plan.IndexDDL).toContain('CREATE NONCLUSTERED INDEX [IDX_RLS_Conversation_UserID]');
    });

    it('emits vwX_Unfiltered + filtered vwX wrapper for View-layer filters', () => {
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
            { Mode: 'sensitive' },
            { BaseViewSelectSQL: 'SELECT c.*, u.Email AS [User] FROM [__mj].[Conversation] c LEFT JOIN [__mj].[User] u ON u.ID = c.UserID' }
        );

        expect(plan.Enabled).toBe(true);
        expect(plan.EffectiveLayer).toBe('View');
        expect(plan.EnforcementDDL).toContain('CREATE OR ALTER VIEW [__mj].[vwConversations_Unfiltered]');
        expect(plan.EnforcementDDL).toContain('CREATE OR ALTER VIEW [__mj].[vwConversations]');
        expect(plan.EnforcementDDL).toContain("SESSION_CONTEXT(N'mj.user_email')");
        // Per-operation retention (B2): Read is View while Create/Update/Delete stay Native on the base table!
        expect(plan.NativeOperations).toEqual(['Create', 'Update', 'Delete']);
        expect(plan.EnforcementDDL).toContain('ADD BLOCK PREDICATE [__mj].[fn_rls_Conversation_create]');
        expect(plan.EnforcementDDL).not.toContain('ADD FILTER PREDICATE');
    });

    it('emits NOT role-match guard for Deny permission rows (B1) and never treats Deny as exempt', () => {
        const ROLE_DENY = '99999999-9999-4999-8999-999999999999';
        const perms = [
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_ADMIN, Type: 'Allow', CanRead: true }),
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_UI, Type: 'Allow', CanRead: true, ReadRLSFilterID: FILTER_OWN_ID }),
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_DENY, Type: 'Deny', CanRead: true }),
        ];
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convEntity,
            perms,
            new Map([[FILTER_OWN_ID, ownFilter]]),
            catalog,
            { Mode: 'sensitive' }
        );
        expect(plan.EnforcementDDL).toContain('/* Denied Role(s):');
        expect(plan.EnforcementDDL).toMatch(
            new RegExp(`AND NOT \\([\\s\\S]*?CHARINDEX\\(N',${ROLE_DENY},'`)
        );
    });

    it('preserves cross-entity vw* -> BaseTable rewrites inside WITH SCHEMABINDING inline TVF alongside outer column params', () => {
        const detailId = '22222222-2222-2222-2222-222222222222';
        const detailEntity = makeEntity({
            ID: detailId,
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'ConversationID', SQLFullType: 'UNIQUEIDENTIFIER' },
            ],
        });
        const crossViewFilter = new RowLevelSecurityFilterInfo({
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'Widget Guest: Own Conversation Details',
            FilterText: "ConversationID IN (SELECT ID FROM __mj.vwConversations WHERE ExternalID = '{{ScopeResourceID}}')",
        });
        const fullCatalog = BuildRLSFilterCatalogFromMetadata([convEntity, detailEntity]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            detailEntity,
            [new EntityPermissionInfo({ EntityID: detailId, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: crossViewFilter.ID })],
            new Map([[crossViewFilter.ID, crossViewFilter]]),
            fullCatalog,
            { Mode: 'sensitive' }
        );
        expect(plan.EffectiveLayer).toBe('Native');
        expect(plan.EnforcementDDL).toContain('@ConversationID');
        expect(plan.EnforcementDDL).toContain('[__mj].[Conversation]');
        expect(plan.EnforcementDDL).not.toContain('vwConversations');
    });

    it('stamps MJ_RLS_IntegrityDigest extended property on Native apply and drops it on cleanup (S4)', () => {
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
        expect(plan.EnforcementDDL).toContain("N'MJ_RLS_IntegrityDigest'");
        expect(plan.EnforcementDDL).toContain('sp_addextendedproperty');
        expect(plan.EnforcementDDL).toContain('sp_updateextendedproperty');
        expect(plan.EnforcementDDL).toContain("HASHBYTES('SHA2_256'");
        // Exact TVF name list avoids SQL LIKE '_' wildcard prefix collisions (e.g. Conversation vs ConversationDetail, AIAgentUserPolicy vs AIAgentUserPolicyCommunicationChannel)
        expect(plan.EnforcementDDL).toContain(
            "o.name IN (N'fn_rls_Conversation_read', N'fn_rls_Conversation_create', N'fn_rls_Conversation_update', N'fn_rls_Conversation_delete')"
        );
        expect(plan.EnforcementDDL).not.toContain("LIKE N'fn_rls_Conversation_%'");

        const dropDDL = driver.GenerateDropEnforcement(convEntity);
        expect(dropDDL).toContain("N'MJ_RLS_IntegrityDigest'");
        expect(dropDDL).toContain('sp_dropextendedproperty');
    });

    it('detects disabled, un-schemabound, drifted, missing-digest, and foreign SQL Server security policies (S4)', async () => {
        const ruleHashComment = '/* @mj-rls-rule-hash: abc123def456 */';
        const makeRunner = (options: {
            polRows: Array<Record<string, unknown>>;
            foreignRows?: Array<Record<string, unknown>>;
        }) => {
            return async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
                if (sql.includes('current_user_name')) {
                    return [{ current_user_name: 'mj_app', is_exempt: 0, can_view_def: 1, active_policy_count: 1 }] as unknown as T[];
                }
                if (sql.includes('MJ_RLS_IntegrityDigest')) {
                    return options.polRows as unknown as T[];
                }
                if (sql.includes("NOT LIKE N'sp_rls_%'")) {
                    return (options.foreignRows ?? []) as unknown as T[];
                }
                return [] as T[];
            };
        };

        // 1. Clean state -> zero integrity violations
        const clean = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({
                polRows: [{
                    schema_name: '__mj',
                    table_name: 'Conversation',
                    policy_name: 'sp_rls_Conversation',
                    is_enabled: 1,
                    is_schema_bound: 1,
                    fn_definition: ruleHashComment,
                    stored_digest: 'a'.repeat(64),
                    live_digest: 'a'.repeat(64),
                }],
            })
        );
        expect(clean.IntegrityViolationsByTable.size).toBe(0);

        // 2. Disabled policy, missing SCHEMABINDING, drifted digest, AND foreign policy -> all flagged!
        const tampered = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({
                polRows: [{
                    schema_name: '__mj',
                    table_name: 'Conversation',
                    policy_name: 'sp_rls_Conversation',
                    is_enabled: 0,
                    is_schema_bound: 0,
                    fn_definition: ruleHashComment,
                    stored_digest: 'a'.repeat(64),
                    live_digest: 'b'.repeat(64),
                }],
                foreignRows: [{
                    schema_name: '__mj',
                    table_name: 'Conversation',
                    policy_name: 'sp_rogue_bypass',
                }],
            })
        );
        const violations = tampered.IntegrityViolationsByTable.get('__mj.conversation') ?? [];
        expect(violations.some(v => v.includes('is disabled'))).toBe(true);
        expect(violations.some(v => v.includes('SCHEMABINDING'))).toBe(true);
        expect(violations.some(v => v.includes('drifted from compiled digest'))).toBe(true);
        expect(violations.some(v => v.includes('sp_rogue_bypass'))).toBe(true);

        // 3. Missing digest -> flagged so legacy databases restamp cleanly
        const missingDigest = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({
                polRows: [{
                    schema_name: '__mj',
                    table_name: 'Conversation',
                    policy_name: 'sp_rls_Conversation',
                    is_enabled: 1,
                    is_schema_bound: 1,
                    fn_definition: ruleHashComment,
                    stored_digest: null,
                    live_digest: 'a'.repeat(64),
                }],
            })
        );
        const missingViolations = missingDigest.IntegrityViolationsByTable.get('__mj.conversation') ?? [];
        expect(missingViolations.some(v => v.includes('missing MJ_RLS_IntegrityDigest'))).toBe(true);
    });

    it('sanitizes hostile EntityName, RoleName, and FilterName in generated SQL Server comments without breaking out of comment lines', () => {
        const driver = new SQLServerRLSEnforcementDriver();
        const entity = makeEntity({
            ID: CONV_ID,
            Name: "Evil\nDROP TABLE [__mj].[User]; -- */ $$",
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'UserID', SQLFullType: 'UNIQUEIDENTIFIER' },
            ],
        });
        const perm = new EntityPermissionInfo({
            EntityID: entity.ID,
            RoleID: ROLE_UI,
            Role: "UI */ -- $$ \r\nSELECT 1",
            CanRead: true,
            ReadRLSFilterID: FILTER_OWN_ID,
        });
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_OWN_ID,
            Name: "Filter */ -- $mj_rls_fn$ \nDROP VIEW x",
            FilterText: `UserID = '{{UserID}}'`,
        });
        const rules = CompileRLSEntityEnforcementRules(
            entity,
            [perm],
            new Map([[FILTER_OWN_ID, filter]]),
            BuildRLSFilterCatalogFromMetadata([entity]),
            'sqlserver'
        );
        const ddl = driver.GenerateNativeEnforcement(entity, rules, { NativeOperations: ['Read'] });
        expect(ddl).not.toMatch(/^\s*DROP TABLE/m);
        expect(ddl).not.toMatch(/^\s*DROP VIEW/m);
        expect(ddl).not.toContain('$$');
        expect(ddl).not.toContain('$mj_rls_fn$');
        const viewDDL = driver.GenerateViewWrapper(entity, rules, { BaseViewSelectSQL: 'SELECT * FROM [__mj].[Conversation]' });
        expect(viewDDL).not.toMatch(/^\s*DROP TABLE/m);
        const dropDDL = driver.GenerateDropEnforcement(entity);
        expect(dropDDL).not.toMatch(/^\s*DROP TABLE/m);
    });
});
