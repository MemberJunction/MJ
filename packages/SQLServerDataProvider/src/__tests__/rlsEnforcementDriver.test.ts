import { describe, expect, it, vi } from 'vitest';
import * as sql from 'mssql';
import { EntityFieldInfo, EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo, UserInfo, type RowFilterParameterBinder } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    GenerateEntityRLSEnforcementPlan,
    NamedQueryParameter,
    TypedQueryParameter,
} from '@memberjunction/generic-database-provider';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import {
    RewriteEffectivePrincipalsViewToMSTVF,
    SQLSERVER_RLS_COMPILE_BARRIER_THRESHOLD_CHARS,
    SQLServerRLSEnforcementDriver,
} from '../rlsEnforcementDriver';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    Fields: Array<{ Name: string; IsVirtual?: boolean; IsComputed?: boolean; IsPrimaryKey?: boolean; SQLFullType?: string; Type?: string }>;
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
        // Exact 8-name TVF list matches IntrospectLiveEnforcement and avoids SQL LIKE '_' wildcard prefix collisions (e.g. Conversation vs ConversationDetail, AIAgentUserPolicy vs AIAgentUserPolicyCommunicationChannel)
        expect(plan.EnforcementDDL).toContain(
            "o.name IN (N'fn_rls_Conversation_read', N'fn_rls_Conversation_create', N'fn_rls_Conversation_update', N'fn_rls_Conversation_delete', N'fn_rls_Conversation_read_eval', N'fn_rls_Conversation_create_eval', N'fn_rls_Conversation_update_eval', N'fn_rls_Conversation_delete_eval')"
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

    it('emits persisted computed UUID column parameters inside WITH SCHEMABINDING inline TVF and security policy', () => {
        const convWithComputed = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'UserID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'LinkedEntityID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: true, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
            ],
        });
        const ragEntity = makeEntity({
            ID: '99999999-9999-4999-8999-111111111111',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'EntityID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'RecordUUID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'CanRead', SQLFullType: 'BIT', Type: 'bit' },
            ],
        });
        const filter = new RowLevelSecurityFilterInfo({
            ID: '88888888-8888-4888-8888-333333333333',
            Name: 'Computed Key Grant Filter',
            FilterText:
                `UserID = '{{UserID}}' OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
                `WHERE [rag].[EntityID] = [LinkedEntityID] AND [rag].[RecordUUID] = [LinkedRecordUUID] AND [rag].[CanRead] = 1)`,
        });
        const fullCatalog = BuildRLSFilterCatalogFromMetadata([convWithComputed, ragEntity]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convWithComputed,
            [new EntityPermissionInfo({ EntityID: convWithComputed.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            fullCatalog,
            { Mode: 'sensitive' }
        );

        expect(plan.EffectiveLayer).toBe('Native');
        expect(plan.EnforcementDDL).toContain('@LinkedRecordUUID UNIQUEIDENTIFIER');
        expect(plan.EnforcementDDL).toContain('WITH SCHEMABINDING');
        expect(plan.EnforcementDDL).toContain('[__mj].[fn_rls_Conversation_read]([LinkedEntityID], [LinkedRecordUUID], [UserID]) ON [__mj].[Conversation]');
        expect(plan.EnforcementDDL).toContain('WITH (STATE = ON, SCHEMABINDING = ON);');
    });

    it('produces distinct <=120-char index names when long composite column lists share the first 120 characters', () => {
        const longPrefixCols = [
            'CanRead',
            'EntityID',
            'ExpiresAt',
            'InheritUpHierarchy',
            'MaxVisibilityTier',
            'PrincipalID',
            'PrincipalType',
            'PropagatesToLinked',
        ];
        const colsA = [...longPrefixCols, 'RecordUUID'];
        const colsB = [...longPrefixCols, 'RecordUUID', 'SourceKind'];
        const rulesBase = {
            Platform: 'sqlserver' as const,
            EntityName: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            EntitySchema: catalog.Entities[0],
            Catalog: catalog,
            Operations: {} as ReturnType<typeof CompileRLSEntityEnforcementRules>['Operations'],
            NativeOperations: ['Read' as const],
            ViewOperations: [],
            AppLayerOnlyOperations: [],
            DependentViews: [],
            HasAnyRLSFilter: true,
            EffectiveLayer: 'Native' as const,
            BaseTableColumnsUsed: ['ID'],
            RequiredParentJoins: [],
            RequiresSelfReferenceHelper: false,
        };
        const ddlA = driver.GenerateRequiredIndexes(convEntity, {
            ...rulesBase,
            RequiredIndexes: [{ SchemaName: '__mj', TableName: 'RecordAccessGrant', Columns: colsA, Reason: 'Test A' }],
        });
        const ddlB = driver.GenerateRequiredIndexes(convEntity, {
            ...rulesBase,
            RequiredIndexes: [{ SchemaName: '__mj', TableName: 'RecordAccessGrant', Columns: colsB, Reason: 'Test B' }],
        });

        const matchA = /CREATE NONCLUSTERED INDEX \[([^\]]+)\]/.exec(ddlA);
        const matchB = /CREATE NONCLUSTERED INDEX \[([^\]]+)\]/.exec(ddlB);
        expect(matchA).not.toBeNull();
        expect(matchB).not.toBeNull();
        expect(matchA![1].length).toBeLessThanOrEqual(120);
        expect(matchB![1].length).toBeLessThanOrEqual(120);
        expect(matchA![1]).not.toBe(matchB![1]);
    });

    it('rewrites vwUserEffectivePrincipals to fn_mj_rls_user_effective_principals inside SQL Server native TVFs while preserving cross-schema prefix', () => {
        const crmEntity = makeEntity({
            ID: '44444444-4444-4444-4444-444444444444',
            Name: 'CRM: Deals',
            SchemaName: 'crm',
            BaseTable: 'Deal',
            BaseView: 'vwDeals',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
            ],
        });
        const grantEntity = makeEntity({
            ID: '99999999-9999-4999-8999-111111111111',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'EntityID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'RecordUUID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'PrincipalType', SQLFullType: 'NVARCHAR(50)', Type: 'nvarchar' },
                { Name: 'PrincipalID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'CanRead', SQLFullType: 'BIT', Type: 'bit' },
            ],
        });
        const grantFilter = new RowLevelSecurityFilterInfo({
            ID: '55555555-5555-4555-8555-555555555555',
            Name: 'CRM Deal RecordGrant Read',
            FilterText:
                `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
                `INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep] ` +
                `ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] ` +
                `WHERE [rag].[EntityID] = '44444444-4444-4444-4444-444444444444' AND [rag].[RecordUUID] = [ID] ` +
                `AND [rag].[CanRead] = 1 AND [uep].[UserID] = '{{UserID}}')`,
        });
        const fullCatalog = BuildRLSFilterCatalogFromMetadata([crmEntity, grantEntity]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            crmEntity,
            [new EntityPermissionInfo({ EntityID: crmEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: grantFilter.ID })],
            new Map([[grantFilter.ID, grantFilter]]),
            fullCatalog,
            { Mode: 'sensitive', EntityOverrides: { 'CRM: Deals': 'on' } }
        );

        expect(plan.EffectiveLayer).toBe('Native');
        expect(plan.EnforcementDDL).toContain(
            `[__mj].[fn_mj_rls_user_effective_principals](TRY_CONVERT(UNIQUEIDENTIFIER, NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'')))`
        );
        expect(plan.EnforcementDDL).not.toContain('[vwUserEffectivePrincipals]');
    });

    it('rewrites app-layer vwUserEffectivePrincipals via RewriteEffectivePrincipalsViewToMSTVF across bracketed, unbracketed, and custom-bound inputs', () => {
        const clause =
            `EXISTS (SELECT 1 FROM [__mj].[vwUserEffectivePrincipals] AS [uep] WHERE [uep].[UserID] = @rls_p0) ` +
            `OR EXISTS (SELECT 1 FROM __mj.vwUserEffectivePrincipals u2 WHERE u2.[UserID] = @rls_p0) ` +
            `OR EXISTS (SELECT 1 FROM [vwUserEffectivePrincipals] u3 WHERE u3.[UserID] = @rls_p0)`;
        const rewritten = RewriteEffectivePrincipalsViewToMSTVF(clause, '[__mj]', 'TRY_CONVERT(UNIQUEIDENTIFIER, @rls_p1)');
        expect(rewritten).toContain('[__mj].[fn_mj_rls_user_effective_principals](TRY_CONVERT(UNIQUEIDENTIFIER, @rls_p1)) AS [uep]');
        expect(rewritten).toContain('__mj.[fn_mj_rls_user_effective_principals](TRY_CONVERT(UNIQUEIDENTIFIER, @rls_p1)) u2');
        expect(rewritten).toContain('[__mj].[fn_mj_rls_user_effective_principals](TRY_CONVERT(UNIQUEIDENTIFIER, @rls_p1)) u3');
        expect(rewritten).not.toMatch(/vwUserEffectivePrincipals/i);
    });

    it('SQLServerDataProvider rewrites app-layer vwUserEffectivePrincipals to MSTVF based on per-pool capability & stamping mode and invalidates cleanly', async () => {
        interface ProviderMstvfTestSurface {
            _pool: sql.ConnectionPool;
            loadMstvfCapabilityCache(): Promise<void>;
            ExecuteSQL(query: string, parameters?: unknown, options?: unknown): Promise<unknown>;
            RewriteRLSClauseForTargetRelation(
                rlsClause: string,
                entityInfo: EntityInfo,
                targetRelationName: string,
                targetSchemaName?: string,
                user?: UserInfo,
                rlsBinder?: RowFilterParameterBinder | null
            ): string;
        }

        const clause =
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
            `INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep] ON [uep].[PrincipalID] = [rag].[PrincipalID] ` +
            `WHERE [uep].[UserID] = @rls_p0) OR EXISTS (SELECT 1 FROM [__mj].[vwUserEffectivePrincipals] AS [uep2] WHERE [uep2].[UserID] = @rls_p0)`;
        const userA = new UserInfo(undefined, { ID: '11111111-2222-4333-8444-555555555555', Name: 'Alice', Email: 'alice@example.com' });

        // 1. Bypass / db_owner pool -> binds one parameter and uses MSTVF even when EnableRLSSessionStamping = false
        const bypassPool = {} as sql.ConnectionPool;
        const bypassProvider = new SQLServerDataProvider();
        bypassProvider.EnableRLSSessionStamping = false;
        const bypassSurface = bypassProvider as unknown as ProviderMstvfTestSurface;
        bypassSurface._pool = bypassPool;
        const bypassSpy = vi.fn(async () => [{ CanBypassOrOwner: 1, HasSelect: 1 }]);
        bypassSurface.ExecuteSQL = bypassSpy;
        await bypassSurface.loadMstvfCapabilityCache();
        expect(bypassSpy).toHaveBeenCalledTimes(1);

        const boundCalls: Array<{ token: string; value: string }> = [];
        const binder: RowFilterParameterBinder = {
            Bind: (token: string, value: string): string | null => {
                boundCalls.push({ token, value });
                return `@rls_p${boundCalls.length}`;
            },
        };
        const bypassSQL = bypassSurface.RewriteRLSClauseForTargetRelation(clause, convEntity, 'vwConversations', '__mj', userA, binder);
        expect(boundCalls).toEqual([{ token: 'UserID', value: userA.ID }]);
        expect(bypassSQL).toContain('[__mj].[fn_mj_rls_user_effective_principals](TRY_CONVERT(UNIQUEIDENTIFIER, @rls_p1)) AS [uep]');
        expect(bypassSQL).toContain('[__mj].[fn_mj_rls_user_effective_principals](TRY_CONVERT(UNIQUEIDENTIFIER, @rls_p1)) AS [uep2]');
        expect(bypassSQL).not.toContain('vwUserEffectivePrincipals');

        // Null binder falls back cleanly to literal TRY_CONVERT(UNIQUEIDENTIFIER, N'...')
        const bypassLiteralSQL = bypassSurface.RewriteRLSClauseForTargetRelation(clause, convEntity, 'vwConversations', '__mj', userA, null);
        expect(bypassLiteralSQL).toContain(`TRY_CONVERT(UNIQUEIDENTIFIER, N'${userA.ID}')`);

        // 2. Non-bypass stamped login with SELECT -> uses SESSION_CONTEXT without extra parameter binding
        const svcPool = {} as sql.ConnectionPool;
        const svcProvider = new SQLServerDataProvider();
        svcProvider.EnableRLSSessionStamping = true;
        const svcSurface = svcProvider as unknown as ProviderMstvfTestSurface;
        svcSurface._pool = svcPool;
        svcSurface.ExecuteSQL = vi.fn(async () => [{ CanBypassOrOwner: 0, HasSelect: 1 }]);
        await svcSurface.loadMstvfCapabilityCache();
        const svcSQL = svcSurface.RewriteRLSClauseForTargetRelation(clause, convEntity, 'vwConversations', '__mj', userA, binder);
        expect(boundCalls).toHaveLength(1);
        expect(svcSQL).toContain("SESSION_CONTEXT(N'mj.user_id')");
        expect(svcSQL).not.toContain('vwUserEffectivePrincipals');

        // 3. Unpermitted / pre-migration pool -> fails closed to original vwUserEffectivePrincipals
        const restrictedPool = {} as sql.ConnectionPool;
        const restrictedProvider = new SQLServerDataProvider();
        restrictedProvider.EnableRLSSessionStamping = true;
        const restrictedSurface = restrictedProvider as unknown as ProviderMstvfTestSurface;
        restrictedSurface._pool = restrictedPool;
        const restrictedSpy = vi.fn(async () => [{ CanBypassOrOwner: 0, HasSelect: 0 }]);
        restrictedSurface.ExecuteSQL = restrictedSpy;
        await restrictedSurface.loadMstvfCapabilityCache();
        expect(
            restrictedSurface.RewriteRLSClauseForTargetRelation(clause, convEntity, 'vwConversations', '__mj', userA, binder)
        ).toContain('[vwUserEffectivePrincipals]');

        // Invalidating pool clears cached capability so subsequent load probes again
        SQLServerDataProvider.InvalidateViewColumnOrderCache(restrictedPool);
        await restrictedSurface.loadMstvfCapabilityCache();
        expect(restrictedSpy).toHaveBeenCalledTimes(2);
    });

    it('SQLServerDataProvider binds supported SQL types as TypedQueryParameter and falls back to NamedQueryParameter for unsupported types', () => {
        const provider = new SQLServerDataProvider() as unknown as {
            BindTypedOrNamedKeyParameter(
                dialect: SQLServerDialect,
                field: EntityFieldInfo | undefined,
                value: unknown,
                needsQuotes: boolean,
                fieldName: string | undefined,
                entityName: string,
                paramIndex: number
            ): { placeholder: string; parameter: unknown };
        };
        const dialect = new SQLServerDialect();

        const varcharField = { Name: 'Code', Type: 'varchar', Length: 50, MaxLength: 50, Precision: 0, Scale: 0 } as unknown as EntityFieldInfo;
        const typedRes = provider.BindTypedOrNamedKeyParameter(dialect, varcharField, 'ABC-123', true, 'Code', 'Widgets', 0);
        expect(typedRes.placeholder).toBe('@mj_p0');
        expect(typedRes.parameter).toBeInstanceOf(TypedQueryParameter);
        expect((typedRes.parameter as TypedQueryParameter).SQLType).toBe('VARCHAR(50)');

        const xmlField = { Name: 'Payload', Type: 'xml', Length: -1, MaxLength: -1, Precision: 0, Scale: 0 } as unknown as EntityFieldInfo;
        const fallbackRes = provider.BindTypedOrNamedKeyParameter(dialect, xmlField, '<a/>', true, 'Payload', 'Widgets', 1);
        expect(fallbackRes.placeholder).toBe('@p1');
        expect(fallbackRes.parameter).toBeInstanceOf(NamedQueryParameter);
        expect((fallbackRes.parameter as NamedQueryParameter).Value).toBe('<a/>');
    });

    it('isolates large (>= threshold) SQL Server predicates behind a SCHEMABINDING _eval MSTVF while keeping bypass/exempt/deny inline', () => {
        const ROLE_DENY = '99999999-9999-4999-8999-999999999999';
        const largeFilterId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
        // Construct a valid filter exceeding SQLSERVER_RLS_COMPILE_BARRIER_THRESHOLD_CHARS
        const repeatCount = Math.ceil(SQLSERVER_RLS_COMPILE_BARRIER_THRESHOLD_CHARS / 20) + 20;
        const largeBranches = Array.from({ length: repeatCount }, (_, i) => `ExternalID = 'branch_${i}'`).join(' OR ');
        const largeFilter = new RowLevelSecurityFilterInfo({
            ID: largeFilterId,
            Name: 'Large Polymorphic Filter',
            FilterText: `(UserID = '{{UserID}}' OR ${largeBranches})`,
        });

        const perms = [
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_ADMIN, Type: 'Allow', CanRead: true, CanCreate: true }),
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_DENY, Type: 'Deny', CanRead: true }),
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_UI,
                Type: 'Allow',
                CanRead: true,
                ReadRLSFilterID: largeFilterId,
                CanCreate: true,
                CreateRLSFilterID: FILTER_OWN_ID,
            }),
        ];
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            convEntity,
            perms,
            new Map([
                [largeFilterId, largeFilter],
                [FILTER_OWN_ID, ownFilter],
            ]),
            catalog,
            { Mode: 'sensitive' }
        );

        expect(plan.Enabled).toBe(true);
        expect(plan.EffectiveLayer).toBe('Native');

        // Read (>= threshold): drops outer TVF before creating SCHEMABINDING _eval MSTVF, then recreates small inline wrapper
        expect(plan.EnforcementDDL).toContain('DROP FUNCTION IF EXISTS [__mj].[fn_rls_Conversation_read];');
        expect(plan.EnforcementDDL).toContain('CREATE OR ALTER FUNCTION [__mj].[fn_rls_Conversation_read_eval]');
        expect(plan.EnforcementDDL).toContain('RETURNS @out TABLE ([fn_rls_result] BIT NOT NULL)');
        expect(plan.EnforcementDDL).toContain('DECLARE @__mj_rls_eval_roles NVARCHAR(4000)');
        expect(plan.EnforcementDDL).toContain('INSERT INTO @out ([fn_rls_result]) VALUES (1);');
        expect(plan.EnforcementDDL).toContain('EXISTS (SELECT 1 FROM [__mj].[fn_rls_Conversation_read_eval](@ExternalID, @UserID))');

        // Outer wrapper stays small and retains inline bypass, denied-role, and exempt-role short-circuits
        const wrapperMatch = plan.EnforcementDDL.match(
            /CREATE OR ALTER FUNCTION \[__mj\]\.\[fn_rls_Conversation_read\]\([\s\S]*?\n\);/
        );
        expect(wrapperMatch).not.toBeNull();
        expect(wrapperMatch![0].length).toBeLessThan(2500);
        expect(wrapperMatch![0]).toContain("IS_MEMBER(N'mj_rls_bypass') = 1");
        expect(wrapperMatch![0]).toContain('/* Denied Role(s):');
        expect(wrapperMatch![0]).toContain('(exempt — no filter)');

        // Create (< threshold): stays inline without an _eval MSTVF, and drops any stale _eval
        expect(plan.EnforcementDDL).not.toContain('CREATE OR ALTER FUNCTION [__mj].[fn_rls_Conversation_create_eval]');
        expect(plan.EnforcementDDL).toContain('DROP FUNCTION IF EXISTS [__mj].[fn_rls_Conversation_create_eval];');

        // Integrity digest always covers the fixed 8-name list matching IntrospectLiveEnforcement
        expect(plan.EnforcementDDL).toContain(
            "o.name IN (N'fn_rls_Conversation_read', N'fn_rls_Conversation_create', N'fn_rls_Conversation_update', N'fn_rls_Conversation_delete', N'fn_rls_Conversation_read_eval', N'fn_rls_Conversation_create_eval', N'fn_rls_Conversation_update_eval', N'fn_rls_Conversation_delete_eval')"
        );

        // Drop DDL cleans up both base and _eval functions
        const dropDDL = driver.GenerateDropEnforcement(convEntity);
        expect(dropDDL).toContain('DROP FUNCTION IF EXISTS [__mj].[fn_rls_Conversation_read_eval];');
        expect(dropDDL).toContain('DROP FUNCTION IF EXISTS [__mj].[fn_rls_Conversation_delete_eval];');
    });

    it('drops stale inactive outer and _eval functions on Native -> View transition and keeps digest name list aligned with live introspection', async () => {
        const perms = [
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_UI,
                CanRead: true,
                ReadRLSFilterID: FILTER_VIEW_ID,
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
            new Map([
                [FILTER_VIEW_ID, viewFilter],
                [FILTER_OWN_ID, ownFilter],
            ]),
            catalog,
            { Mode: 'sensitive' },
            { BaseViewSelectSQL: 'SELECT c.*, u.Email AS [User] FROM [__mj].[Conversation] c LEFT JOIN [__mj].[User] u ON u.ID = c.UserID' }
        );

        expect(plan.EffectiveLayer).toBe('View');
        expect(plan.NativeOperations).toEqual(['Create', 'Update', 'Delete']);
        // Inactive Read op's outer TVF and `_eval` MSTVF are both dropped so no stale function can drift the digest
        expect(plan.EnforcementDDL).toContain('DROP FUNCTION IF EXISTS [__mj].[fn_rls_Conversation_read];');
        expect(plan.EnforcementDDL).toContain('DROP FUNCTION IF EXISTS [__mj].[fn_rls_Conversation_read_eval];');
        expect(plan.EnforcementDDL).toContain(
            "o.name IN (N'fn_rls_Conversation_read', N'fn_rls_Conversation_create', N'fn_rls_Conversation_update', N'fn_rls_Conversation_delete', N'fn_rls_Conversation_read_eval', N'fn_rls_Conversation_create_eval', N'fn_rls_Conversation_update_eval', N'fn_rls_Conversation_delete_eval')"
        );

        // Verify IntrospectLiveRLSEnforcementStateWithRunner queries the exact same 8 suffix names
        let capturedDigestSQL = '';
        await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(async <T extends Record<string, unknown>>(sqlText: string): Promise<T[]> => {
            if (sqlText.includes('MJ_RLS_IntegrityDigest')) {
                capturedDigestSQL = sqlText;
            }
            return [] as T[];
        });
        for (const suffix of ['read', 'create', 'update', 'delete', 'read_eval', 'create_eval', 'update_eval', 'delete_eval']) {
            expect(capturedDigestSQL).toContain(`+ N'_${suffix}'`);
        }
    });

    it('covers compile-barrier security branches: no-bypass mode, grouped multi-role + distinct filters, and IS-A parent joins', () => {
        const ROLE_SECOND = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
        const ROLE_THIRD = '77777777-7777-4777-8777-777777777777';
        const parentId = '33333333-3333-4333-8333-333333333333';
        const childId = '44444444-4444-4444-8444-444444444444';
        const parentEntity = makeEntity({
            ID: parentId,
            Name: 'MJ: Base Items',
            SchemaName: '__mj',
            BaseTable: 'BaseItem',
            BaseView: 'vwBaseItems',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'OwnerUserID', SQLFullType: 'UNIQUEIDENTIFIER' },
            ],
        });
        const childEntity = makeEntity({
            ID: childId,
            Name: 'MJ: Child Items',
            SchemaName: '__mj',
            BaseTable: 'ChildItem',
            BaseView: 'vwChildItems',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'Code', SQLFullType: 'NVARCHAR(255)', Type: 'nvarchar' },
            ],
        });
        Object.defineProperty(childEntity, 'ParentID', { value: parentId, configurable: true });
        Object.defineProperty(childEntity, 'ParentEntityInfo', { value: parentEntity, configurable: true });
        const isaCatalog = BuildRLSFilterCatalogFromMetadata([parentEntity, childEntity]);

        const repeatCount = Math.ceil(SQLSERVER_RLS_COMPILE_BARRIER_THRESHOLD_CHARS / 20) + 20;
        const largeBranches = Array.from({ length: repeatCount }, (_, i) => `Code = 'b_${i}'`).join(' OR ');
        const largeSharedFilterId = 'f1111111-1111-4111-8111-111111111111';
        const secondFilterId = 'f2222222-2222-4222-8222-222222222222';
        const largeSharedFilter = new RowLevelSecurityFilterInfo({
            ID: largeSharedFilterId,
            Name: 'Large IS-A Filter',
            FilterText: `(OwnerUserID = '{{UserID}}' OR ${largeBranches})`,
        });
        const secondFilter = new RowLevelSecurityFilterInfo({
            ID: secondFilterId,
            Name: 'Owner Only Filter',
            FilterText: `OwnerUserID = '{{UserID}}'`,
        });

        const perms = [
            new EntityPermissionInfo({ EntityID: childId, RoleID: ROLE_UI, Type: 'Allow', CanRead: true, ReadRLSFilterID: largeSharedFilterId }),
            new EntityPermissionInfo({ EntityID: childId, RoleID: ROLE_SECOND, Type: 'Allow', CanRead: true, ReadRLSFilterID: largeSharedFilterId }),
            new EntityPermissionInfo({ EntityID: childId, RoleID: ROLE_THIRD, Type: 'Allow', CanRead: true, ReadRLSFilterID: secondFilterId }),
        ];

        const rules = CompileRLSEntityEnforcementRules(
            childEntity,
            perms,
            new Map([
                [largeSharedFilterId, largeSharedFilter],
                [secondFilterId, secondFilter],
            ]),
            isaCatalog,
            'sqlserver'
        );
        const ddl = driver.GenerateNativeEnforcement(childEntity, rules, { BypassRoleName: '', NativeOperations: ['Read'] });

        // No bypass role -> outer wrapper omits IS_MEMBER and starts directly with userPresent check
        const wrapperMatch = ddl.match(/CREATE OR ALTER FUNCTION \[__mj\]\.\[fn_rls_ChildItem_read\]\([\s\S]*?\n\);/);
        expect(wrapperMatch).not.toBeNull();
        expect(wrapperMatch![0]).not.toContain('IS_MEMBER(');
        expect(wrapperMatch![0]).toContain("SESSION_CONTEXT(N'mj.user_id')");
        expect(wrapperMatch![0]).toContain('EXISTS (SELECT 1 FROM [__mj].[fn_rls_ChildItem_read_eval](@Code, @ID))');

        // Grouped roles share one IF (CHARINDEX(...) OR CHARINDEX(...)) block; distinct filter gets a second IF block
        const evalMatch = ddl.match(/CREATE OR ALTER FUNCTION \[__mj\]\.\[fn_rls_ChildItem_read_eval\]\([\s\S]*?\nEND;/);
        expect(evalMatch).not.toBeNull();
        expect(evalMatch![0]).toContain(
            `IF (CHARINDEX(N',${ROLE_UI},', @__mj_rls_eval_roles) > 0 OR CHARINDEX(N',${ROLE_SECOND},', @__mj_rls_eval_roles) > 0)`
        );
        expect(evalMatch![0]).toContain(`IF CHARINDEX(N',${ROLE_THIRD},', @__mj_rls_eval_roles) > 0`);

        // IS-A parent join is preserved cleanly inside `_eval` MSTVF
        expect(evalMatch![0]).toContain('SELECT 1\n            FROM (SELECT 1 AS [_rls_seed]) AS [_seed]\n            LEFT JOIN [__mj].[BaseItem] AS [_isa_0] ON [_isa_0].[ID] = @ID');
        expect(evalMatch![0]).toContain('[_isa_0].[OwnerUserID]');
    });
});
