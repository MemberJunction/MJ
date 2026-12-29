import { describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    GenerateEntityRLSEnforcementPlan,
    NamedQueryParameter,
    TypedQueryParameter,
    type RowFilterBoundParameter,
} from '@memberjunction/generic-database-provider';
import {
    BuildSQLServerBarrierHelperName,
    BuildSQLServerCompiledBranchWithBarriers,
} from '../rlsCompileBarrier.js';
import {
    InjectSQLServerSubqueryStartupGuard,
    RewriteEffectivePrincipalsViewToMSTVF,
    SQLServerRLSEnforcementDriver,
} from '../rlsEnforcementDriver.js';
import { SQLServerDataProvider } from '../SQLServerDataProvider.js';

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName?: string;
    BaseTable: string;
    BaseView: string;
    Fields: Array<{ Name: string; IsPrimaryKey?: boolean; SQLFullType?: string; Type?: string }>;
}): EntityInfo {
    const entity = new EntityInfo({
        ID: init.ID,
        Name: init.Name,
        SchemaName: init.SchemaName ?? '__mj',
        BaseTable: init.BaseTable,
        BaseView: init.BaseView,
    });
    Object.defineProperty(entity, 'Fields', {
        value: init.Fields.map(f => ({
            Name: f.Name,
            IsVirtual: false,
            IsComputed: false,
            IsPrimaryKey: Boolean(f.IsPrimaryKey),
            SQLFullType: f.SQLFullType ?? 'UNIQUEIDENTIFIER',
            Type: f.Type ?? 'uniqueidentifier',
        })),
        configurable: true,
    });
    return entity;
}

const ROLE_ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROLE_UI = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const convEntity = makeEntity({
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'MJ: Conversations',
    BaseTable: 'Conversation',
    BaseView: 'vwConversations',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'UserID', SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'LinkedEntityID', SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'LinkedRecordID', SQLFullType: 'NVARCHAR(500)', Type: 'nvarchar' },
    ],
});

const convDetailEntity = makeEntity({
    ID: '22222222-2222-4222-8222-222222222222',
    Name: 'MJ: Conversation Details',
    BaseTable: 'ConversationDetail',
    BaseView: 'vwConversationDetails',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'ConversationID', SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'UserID', SQLFullType: 'UNIQUEIDENTIFIER' },
    ],
});

const grantEntity = makeEntity({
    ID: '33333333-3333-4333-8333-333333333333',
    Name: 'MJ: Record Access Grants',
    BaseTable: 'RecordAccessGrant',
    BaseView: 'vwRecordAccessGrants',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'RecordUUID', SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'CanRead', SQLFullType: 'BIT', Type: 'bit' },
    ],
});

const artifactEntity = makeEntity({
    ID: '44444444-4444-4444-8444-444444444444',
    Name: 'MJ: Artifacts',
    BaseTable: 'Artifact',
    BaseView: 'vwArtifacts',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'UserID', SQLFullType: 'UNIQUEIDENTIFIER' },
    ],
});

const artifactVersionEntity = makeEntity({
    ID: '55555555-5555-4555-8555-555555555555',
    Name: 'MJ: Artifact Versions',
    BaseTable: 'ArtifactVersion',
    BaseView: 'vwArtifactVersions',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
        { Name: 'ArtifactID', SQLFullType: 'UNIQUEIDENTIFIER' },
    ],
});

const allEntities = [convEntity, convDetailEntity, grantEntity, artifactEntity, artifactVersionEntity];

describe('SQL Server RLS Compile Barriers (rlsCompileBarrier.ts)', () => {
    it('keeps compact (< 2 SELECTs, <= 1200 chars) filters completely inline with zero helpers', () => {
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-simple',
            Name: 'Simple Own',
            FilterText: "UserID = '{{UserID}}'",
        });
        const rules = CompileRLSEntityEnforcementRules(
            convEntity,
            [new EntityPermissionInfo({ EntityID: convEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );

        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: convEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 0,
                RoleMatchExpr: `CHARINDEX(N',${ROLE_UI},', x) > 0`,
                StartupGuardExpr: `IS_MEMBER(N'mj_rls_bypass') = 0`,
                FilterSQL: `@UserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))`,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'Conversation',
                RuleHash: 'abc123',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        expect(res.BranchExpr).toBeNull();
        expect(res.HelperDefinitions).toHaveLength(0);
        expect(res.HelperNames).toHaveLength(0);
    });

    it('keeps compact (< 6 SELECT) wrapper EXISTS cleanly inline inside a single EXISTS without calling a scalar barrier UDF', () => {
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-wrapper',
            Name: 'Detail Wrapper',
            FilterText: "ConversationID IN (SELECT ID FROM __mj.Conversation WHERE UserID = '{{UserID}}')",
        });
        const rules = CompileRLSEntityEnforcementRules(
            convDetailEntity,
            [new EntityPermissionInfo({ EntityID: convDetailEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );

        const compactWrapperSQL =
            `EXISTS (SELECT 1 FROM [__mj].[Conversation] AS [c] WHERE [c].[ID] = @ConversationID AND (` +
            `[c].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) ` +
            `OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[RecordUUID] = [c].[ID] AND [rag].[CanRead] = 1) ` +
            `OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag2] WHERE [rag2].[RecordUUID] = [c].[ID] AND [rag2].[CanRead] = 1)` +
            `))`;

        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: convDetailEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 0,
                RoleMatchExpr: `CHARINDEX(N',${ROLE_UI},', x) > 0`,
                StartupGuardExpr: `IS_MEMBER(N'mj_rls_bypass') = 0`,
                FilterSQL: compactWrapperSQL,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'ConversationDetail',
                RuleHash: 'hash-wrapper-compact',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        expect(res.BranchExpr).not.toBeNull();
        expect(res.BranchExpr).toContain('EXISTS (SELECT 1 FROM [__mj].[Conversation] AS [c]');
        expect(res.BranchExpr).toContain("[c].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))");
        expect(res.BranchExpr).not.toContain('fn_rls_h_');
        expect(res.HelperNames).toHaveLength(0);
    });

    it('decomposes wrapper EXISTS with heavy (>= 6 SELECT) cold disjunct into ONE unified EXISTS with compact fast arms + 3VL-safe CASE WHEN barrier UDF', () => {
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-wrapper-heavy',
            Name: 'Detail Heavy Wrapper',
            FilterText: "ConversationID IN (SELECT ID FROM __mj.Conversation WHERE UserID = '{{UserID}}')",
        });
        const rules = CompileRLSEntityEnforcementRules(
            convDetailEntity,
            [new EntityPermissionInfo({ EntityID: convDetailEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );

        const sixColdSubqueries = Array.from({ length: 6 }, (_, i) =>
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rc${i}] WHERE [rc${i}].[RecordUUID] = [c].[ID] AND [rc${i}].[CanRead] = 1)`
        ).join(' OR ');
        const wrapperSQL =
            `EXISTS (SELECT 1 FROM [__mj].[Conversation] AS [c] WHERE [c].[ID] = @ConversationID AND (` +
            `[c].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) ` +
            `OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[RecordUUID] = [c].[ID] AND [rag].[CanRead] = 1) ` +
            `OR (@LinkedEntityID IS NOT NULL AND (${sixColdSubqueries}))` +
            `))`;

        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: convDetailEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 0,
                RoleMatchExpr: `CHARINDEX(N',${ROLE_UI},', x) > 0`,
                StartupGuardExpr: `IS_MEMBER(N'mj_rls_bypass') = 0`,
                FilterSQL: wrapperSQL,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'ConversationDetail',
                RuleHash: 'hash-wrapper',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        expect(res.BranchExpr).not.toBeNull();
        // Wrapper joins Conversation ONCE with both fast owner check and compact 1-SELECT RAG arm inline
        expect(res.BranchExpr).toContain('EXISTS (SELECT 1 FROM [__mj].[Conversation] AS [c]');
        expect(res.BranchExpr).toContain("[c].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))");
        expect(res.BranchExpr).toContain('[__mj].[RecordAccessGrant] AS [rag]');
        // 3VL-safe CASE WHEN suppresses cold barrier UDF on fast-path hits, hoists cold scalar precheck, AND honors startup guard
        expect(res.BranchExpr).toMatch(/CASE\s+WHEN \([\s\S]*?\) THEN CAST\(0 AS BIT\)\s+WHEN \(IS_MEMBER\(N'mj_rls_bypass'\) = 0 AND \(\(@LinkedEntityID IS NOT NULL\)\)\) THEN \[__mj\]\.\[fn_rls_h_ConversationDetail_read_b0\]\(/);
        expect(res.HelperNames).toEqual([
            'fn_rls_h_ConversationDetail_read_b0_l0',
            'fn_rls_h_ConversationDetail_read_b0',
        ]);
        const parentDDL = res.HelperDefinitions[1];
        expect(parentDDL).toContain('RETURNS BIT');
        expect(parentDDL).toContain('WITH SCHEMABINDING');
        expect(parentDDL).toContain('DECLARE @__mj_nb TINYINT = 0;');
        expect(parentDDL).toContain('WHILE @__mj_nb = 1 SET @__mj_nb = 0;');
    });

    it('forces branches referencing fn_mj_rls_user_effective_principals into a RoleMatch-guarded barrier UDF even when 1 SELECT', () => {
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-mstvf-role',
            Name: 'Collaboration Member Filter',
            FilterText: 'ID IN (SELECT RecordID FROM __mj.vwUserEffectivePrincipals)',
        });
        const rules = CompileRLSEntityEnforcementRules(
            convEntity,
            [new EntityPermissionInfo({ EntityID: convEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );

        const roleMatchExpr = `CHARINDEX(N',${ROLE_UI},', x) > 0`;
        const mstvfSQL = `@ID IN (SELECT [ep].[PrincipalID] FROM [__mj].[vwUserEffectivePrincipals] [ep] WHERE [ep].[UserID] = @ID)`;
        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: convEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 0,
                RoleMatchExpr: roleMatchExpr,
                StartupGuardExpr: `${roleMatchExpr} AND (IS_MEMBER(N'mj_rls_bypass') = 0)`,
                FilterSQL: mstvfSQL,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'Conversation',
                RuleHash: 'hash-mstvf',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        expect(res.BranchExpr).not.toBeNull();
        expect(res.BranchExpr).toMatch(new RegExp(`CASE\\s+WHEN \\(CHARINDEX\\(N',${ROLE_UI},', x\\) > 0 AND \\(IS_MEMBER\\(N'mj_rls_bypass'\\) = 0\\)\\) THEN \\[__mj\\]\\.\\[fn_rls_h_Conversation_read_b0\\]\\(`));
        expect(res.HelperNames).toEqual(['fn_rls_h_Conversation_read_b0']);
        expect(res.HelperDefinitions[0]).toContain('fn_mj_rls_user_effective_principals');

        // Also cover Collaboration's real pattern: vwUserEffectivePrincipals inside FROM/JOIN with OR in WHERE (ExpiresAt IS NULL OR ...)
        const joinWrapperMstvfSQL =
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
            `INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep] ON [uep].[PrincipalID] = [rag].[PrincipalID] ` +
            `WHERE [rag].[RecordUUID] = @ID AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0))`;
        const joinWrapperRes = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: convEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 3,
                RoleMatchExpr: roleMatchExpr,
                StartupGuardExpr: `${roleMatchExpr} AND (IS_MEMBER(N'mj_rls_bypass') = 0)`,
                FilterSQL: joinWrapperMstvfSQL,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'Conversation',
                RuleHash: 'hash-mstvf-join-wrapper',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        expect(joinWrapperRes.BranchExpr).not.toBeNull();
        expect(joinWrapperRes.BranchExpr).not.toContain('fn_mj_rls_user_effective_principals');
        expect(joinWrapperRes.BranchExpr).toContain('[__mj].[fn_rls_h_Conversation_read_b3](@ID)');
        expect(joinWrapperRes.HelperNames).toEqual(['fn_rls_h_Conversation_read_b3']);
        expect(joinWrapperRes.HelperDefinitions[0]).toContain('fn_mj_rls_user_effective_principals');
    });

    it('extracts heavy (>= 6 SELECT) disjuncts into nested _l* / _s* UDFs in bottom-up (leaf-first) DDL order with precheck short-circuit', () => {
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-heavy',
            Name: 'Heavy Polymorphic',
            FilterText: "UserID = '{{UserID}}'",
        });
        const rules = CompileRLSEntityEnforcementRules(
            convEntity,
            [new EntityPermissionInfo({ EntityID: convEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );

        const sixSubqueries = Array.from({ length: 6 }, (_, i) =>
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [r${i}] WHERE [r${i}].[RecordUUID] = @ID AND [r${i}].[CanRead] = 1)`
        ).join(' OR ');
        const heavyFilterSQL =
            `@UserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) ` +
            `OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[RecordUUID] = @ID AND [rag].[CanRead] = 1) ` +
            `OR (@LinkedEntityID IS NOT NULL AND (${sixSubqueries}))`;

        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: convEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 0,
                RoleMatchExpr: `CHARINDEX(N',${ROLE_UI},', x) > 0`,
                StartupGuardExpr: `IS_MEMBER(N'mj_rls_bypass') = 0`,
                FilterSQL: heavyFilterSQL,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'Conversation',
                RuleHash: 'hash-heavy',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        // Leaf `_b0_l0` MUST precede parent `_b0` so WITH SCHEMABINDING creation succeeds bottom-up
        expect(res.HelperNames).toEqual([
            'fn_rls_h_Conversation_read_b0_l0',
            'fn_rls_h_Conversation_read_b0',
        ]);
        expect(res.HelperDefinitions).toHaveLength(2);
        expect(res.HelperDefinitions[0]).toContain('[__mj].[fn_rls_h_Conversation_read_b0_l0]');
        // Both inline caller guard AND parent _b0 check `@LinkedEntityID IS NOT NULL` BEFORE invoking `_b0_l0`
        expect(res.BranchExpr).toContain('(@LinkedEntityID IS NOT NULL)');
        expect(res.HelperDefinitions[1]).toContain('@LinkedEntityID IS NOT NULL');
        expect(res.HelperDefinitions[1]).toContain('[__mj].[fn_rls_h_Conversation_read_b0_l0](@ID)');
    });

    it('BuildSQLServerBarrierHelperName preserves exact table+op prefix and bounds long names to <= 120 chars', () => {
        const shortName = BuildSQLServerBarrierHelperName('Artifact', 'read', 'b0_l0');
        expect(shortName).toBe('fn_rls_h_Artifact_read_b0_l0');

        const longTable = 'VeryLongEnterpriseConversationAttachmentPolicyBridgeTableName';
        const longName = BuildSQLServerBarrierHelperName(longTable, 'update', 'b0_l0_s0_s1_s2_s3_s4_s5_s6_s7_s8_s9_extra_lineage');
        expect(longName.length).toBeLessThanOrEqual(120);
        expect(longName.startsWith(`fn_rls_h_${longTable}_update_`)).toBe(true);
    });

    it('extracts leading FROM/JOIN wrapper aliases ([a], [te]) into nested _b0/_l0 barrier UDF parameters with zero unbound identifiers', () => {
        const entityMetaEntity = makeEntity({
            ID: '66666666-6666-4666-8666-666666666666',
            Name: 'MJ: Entities',
            BaseTable: 'Entity',
            BaseView: 'vwEntities',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'RecordAccessModel', SQLFullType: 'NVARCHAR(50)', Type: 'nvarchar' },
            ],
        });
        const richArtifactEntity = makeEntity({
            ID: artifactEntity.ID,
            Name: 'MJ: Artifacts',
            BaseTable: 'Artifact',
            BaseView: 'vwArtifacts',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'UserID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'DelegateEntityID', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'DelegateRecordUUID', SQLFullType: 'UNIQUEIDENTIFIER' },
            ],
        });
        const entitiesWithMeta = [...allEntities.filter(e => e.ID !== artifactEntity.ID), richArtifactEntity, entityMetaEntity];
        const catalog = BuildRLSFilterCatalogFromMetadata(entitiesWithMeta);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-nested-alias',
            Name: 'ArtifactVersion Nested Alias',
            FilterText: "ArtifactID IN (SELECT ID FROM __mj.Artifact WHERE UserID = '{{UserID}}')",
        });
        const rules = CompileRLSEntityEnforcementRules(
            artifactVersionEntity,
            [new EntityPermissionInfo({ EntityID: artifactVersionEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver',
            entitiesWithMeta
        );

        const sixInnerArms = Array.from({ length: 6 }, (_, i) =>
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [r${i}] WHERE [r${i}].[EntityID] = [te].[ID] AND [r${i}].[RecordUUID] = [a].[DelegateRecordUUID])`
        ).join(' OR ');

        const nestedWrapperSQL =
            `@ArtifactID IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE (` +
            `[a].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) ` +
            `OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[RecordUUID] = [a].[ID]) ` +
            `OR EXISTS (SELECT 1 FROM [__mj].[Entity] AS [te] WHERE [te].[ID] = [a].[DelegateEntityID] AND (` +
            `[te].[RecordAccessModel] = N'Catalog' OR (${sixInnerArms})` +
            `))))`;

        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: artifactVersionEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 0,
                RoleMatchExpr: `CHARINDEX(N',${ROLE_UI},', x) > 0`,
                StartupGuardExpr: `IS_MEMBER(N'mj_rls_bypass') = 0`,
                FilterSQL: nestedWrapperSQL,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'ArtifactVersion',
                RuleHash: 'hash-nested',
                AllEntities: entitiesWithMeta,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        // Unified single EXISTS avoids redundant extra Artifact wrapper hop; [te] sits in _b0 and sixInnerArms sits in _b0_l0
        expect(res.HelperNames).toContain('fn_rls_h_ArtifactVersion_read_b0_l0');
        const leafDDL = res.HelperDefinitions.find(d => d.includes('[fn_rls_h_ArtifactVersion_read_b0_l0]'))!;
        expect(leafDDL).toBeDefined();
        // Neither `[a].[DelegateRecordUUID]` nor `[te].[ID]` may leak unbound into the leaf UDF!
        expect(leafDDL).not.toContain('[a].[DelegateRecordUUID]');
        expect(leafDDL).not.toContain('[te].[ID]');
        expect(leafDDL).toContain('@__mj_p_a_DelegateRecordUUID UNIQUEIDENTIFIER');
        expect(leafDDL).toContain('@__mj_p_te_ID UNIQUEIDENTIFIER');
    });

    it('respects inner subquery FROM/JOIN alias shadowing so inner `AuthorizationRole a` does not collide with outer `Artifact a`', () => {
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-shadow',
            Name: 'Alias Shadowing',
            FilterText: "ArtifactID IN (SELECT ID FROM __mj.Artifact WHERE UserID = '{{UserID}}')",
        });
        const rules = CompileRLSEntityEnforcementRules(
            artifactVersionEntity,
            [new EntityPermissionInfo({ EntityID: artifactVersionEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver',
            allEntities
        );

        const sixInnerArms = [
            `EXISTS (SELECT 1 FROM [__mj].[AuthorizationRole] a WHERE a.AuthorizationID = '11111111-1111-4111-8111-111111111111')`,
            ...Array.from({ length: 5 }, (_, i) =>
                `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [r${i}] WHERE [r${i}].[RecordUUID] = [a].[ID])`
            ),
        ].join(' OR ');

        const wrappedSQL =
            `@ArtifactID IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE (` +
            `[a].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) ` +
            `OR (${sixInnerArms})))`;

        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: artifactVersionEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 0,
                RoleMatchExpr: `CHARINDEX(N',${ROLE_UI},', x) > 0`,
                StartupGuardExpr: `IS_MEMBER(N'mj_rls_bypass') = 0`,
                FilterSQL: wrappedSQL,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'ArtifactVersion',
                RuleHash: 'hash-shadow',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        const joinedDDL = res.HelperDefinitions.join('\n');
        // Inner `a.AuthorizationID` stays local and MUST NOT be lifted to an outer `Artifact [a]` parameter!
        expect(joinedDDL).not.toContain('@__mj_p_a_AuthorizationID');
        expect(joinedDDL).not.toContain('(a.AuthorizationID');
        expect(joinedDDL).toContain('WHERE a.AuthorizationID =');
    });

    it('decomposes top-level AND conjunctions by hoisting 0-SELECT scalar guards and splitting heavy EXISTS/IN conjuncts into _b/_l/_s helpers', () => {
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-and-conj',
            Name: 'Writable Own Conversation Details',
            FilterText: "UserID = '{{UserID}}'",
        });
        const rules = CompileRLSEntityEnforcementRules(
            convDetailEntity,
            [new EntityPermissionInfo({ EntityID: convDetailEntity.ID, RoleID: ROLE_UI, CanUpdate: true, UpdateRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );

        const sixColdArms = Array.from({ length: 6 }, (_, i) =>
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [r${i}] WHERE [r${i}].[RecordUUID] = [c].[ID] AND [r${i}].[CanUpdate] = 1)`
        ).join(' OR ');
        const andFilterSQL =
            `(@UserID IS NULL OR @UserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))) ` +
            `AND EXISTS (SELECT 1 FROM [__mj].[Conversation] AS [c] WHERE [c].[ID] = @ConversationID AND (` +
            `[c].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) ` +
            `OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[RecordUUID] = [c].[ID] AND [rag].[CanUpdate] = 1) ` +
            `OR ([c].[LinkedEntityID] IS NOT NULL AND (${sixColdArms}))))`;

        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: convDetailEntity,
                Rules: rules,
                OperationRule: rules.Operations.Update,
                BranchIndex: 0,
                RoleMatchExpr: `CHARINDEX(N',${ROLE_UI},', x) > 0`,
                StartupGuardExpr: `IS_MEMBER(N'mj_rls_bypass') = 0`,
                FilterSQL: andFilterSQL,
            },
            {
                Operation: 'Update',
                OpSuffix: 'update',
                SchemaName: '__mj',
                TableName: 'ConversationDetail',
                RuleHash: 'hash-and-conj',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        expect(res.BranchExpr).not.toBeNull();
        // Scalar guard hoisted into caller AND + CASE WHEN precheck
        expect(res.BranchExpr).toContain("@UserID IS NULL OR @UserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))");
        // Fast 1-hop owner path stays inline
        expect(res.BranchExpr).toContain('EXISTS (SELECT 1 FROM [__mj].[Conversation] AS [c]');
        // Cold arms decomposed into _b0 + _b0_l0 leaf UDFs
        expect(res.HelperNames).toContain('fn_rls_h_ConversationDetail_update_b0');
        expect(res.HelperNames).toContain('fn_rls_h_ConversationDetail_update_b0_l0');
    });

    it('respects CROSS APPLY and OUTER APPLY alias shadowing inside subqueries', () => {
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filter = new RowLevelSecurityFilterInfo({
            ID: 'f-apply',
            Name: 'Apply Shadowing',
            FilterText: "ArtifactID IN (SELECT ID FROM __mj.Artifact WHERE UserID = '{{UserID}}')",
        });
        const rules = CompileRLSEntityEnforcementRules(
            artifactVersionEntity,
            [new EntityPermissionInfo({ EntityID: artifactVersionEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: filter.ID })],
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver',
            allEntities
        );

        const sixArmsWithApply = [
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rg] CROSS APPLY (SELECT TOP (1) [rg].[RecordUUID] AS [ScopedID]) AS [a] WHERE [a].[ScopedID] = [rg].[RecordUUID])`,
            ...Array.from({ length: 5 }, (_, i) =>
                `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [r${i}] WHERE [r${i}].[RecordUUID] = [a].[ID])`
            ),
        ].join(' OR ');

        const wrappedSQL =
            `@ArtifactID IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE (` +
            `[a].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) ` +
            `OR (${sixArmsWithApply})))`;

        const res = BuildSQLServerCompiledBranchWithBarriers(
            {
                Entity: artifactVersionEntity,
                Rules: rules,
                OperationRule: rules.Operations.Read,
                BranchIndex: 0,
                RoleMatchExpr: `CHARINDEX(N',${ROLE_UI},', x) > 0`,
                StartupGuardExpr: `IS_MEMBER(N'mj_rls_bypass') = 0`,
                FilterSQL: wrappedSQL,
            },
            {
                Operation: 'Read',
                OpSuffix: 'read',
                SchemaName: '__mj',
                TableName: 'ArtifactVersion',
                RuleHash: 'hash-apply',
                AllEntities: allEntities,
                RewriteMSTVF: sql => RewriteEffectivePrincipalsViewToMSTVF(sql, '[__mj]'),
                InjectStartupGuard: InjectSQLServerSubqueryStartupGuard,
            }
        );

        const joinedDDL = res.HelperDefinitions.join('\n');
        // CROSS APPLY alias `[a].[ScopedID]` is local and MUST NOT be lifted as outer `Artifact [a]` param
        expect(joinedDDL).not.toContain('@__mj_p_a_ScopedID');
        expect(joinedDDL).toContain('[a].[ScopedID]');
    });
});

describe('SQLServerRLSEnforcementDriver barrier drop order, digest isolation, and mixed batch binding', () => {
    const driver = new SQLServerRLSEnforcementDriver();

    it('drops barrier helpers in LEN(o.name) ASC order (parents before children) and isolates Artifact vs ArtifactVersion in integrity digest', () => {
        const multiSelectFilter = new RowLevelSecurityFilterInfo({
            ID: 'f-art',
            Name: 'Artifact Multi-Branch',
            FilterText:
                `UserID = '{{UserID}}' ` +
                `OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [r1] WHERE [r1].[RecordUUID] = [__mj].[Artifact].[ID]) ` +
                `OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [r2] WHERE [r2].[RecordUUID] = [__mj].[Artifact].[ID])`,
        });
        const catalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            artifactEntity,
            [
                new EntityPermissionInfo({ EntityID: artifactEntity.ID, RoleID: ROLE_ADMIN, CanRead: true }),
                new EntityPermissionInfo({ EntityID: artifactEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: multiSelectFilter.ID }),
            ],
            new Map([[multiSelectFilter.ID, multiSelectFilter]]),
            catalog,
            { Mode: 'sensitive' }
        );

        expect(plan.EffectiveLayer).toBe('Native');
        // Dynamic drop sorts shortest names first (parents before children)
        expect(plan.EnforcementDDL).toContain('WITHIN GROUP (ORDER BY LEN(o.name) ASC, o.name ASC)');
        // Helper matching uses exact `fn_rls_h_Artifact_` + op suffix check so `fn_rls_h_ArtifactVersion_read_*` CANNOT collide
        expect(plan.EnforcementDDL).toContain("LEFT(o.name, LEN(N'fn_rls_h_Artifact_')) = N'fn_rls_h_Artifact_'");
        expect(plan.EnforcementDDL).toContain("SUBSTRING(o.name, LEN(N'fn_rls_h_Artifact_') + 1, 5) = N'read_'");
        expect(plan.EnforcementDDL).toContain("SUBSTRING(o.name, LEN(N'fn_rls_h_Artifact_') + 1, 7) IN (N'create_', N'update_', N'delete_')");
    });

    it('IntrospectLiveRLSEnforcementStateWithRunner uses matching non-colliding fn_rls_h_ predicate for live digest', async () => {
        const executedSQLs: string[] = [];
        const runner = async <T,>(sqlText: string): Promise<Array<T>> => {
            executedSQLs.push(sqlText);
            if (sqlText.includes('IS_MEMBER')) {
                return [{ current_user_name: 'mj_api_svc', is_exempt: 0, can_view_def: 1, active_policy_count: 1 }] as unknown as Array<T>;
            }
            if (sqlText.includes('DECLARE @rls_funcs TABLE')) {
                return [
                    {
                        schema_name: '__mj',
                        table_name: 'Artifact',
                        policy_name: 'sp_rls_Artifact',
                        is_enabled: 1,
                        is_schema_bound: 1,
                        fn_definition: '-- @mj-rls-rule-hash: deadbeef00012345',
                        stored_digest: 'a'.repeat(64),
                        live_digest: 'a'.repeat(64),
                    },
                ] as unknown as Array<T>;
            }
            return [] as unknown as Array<T>;
        };

        const state = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(runner, 'mj_rls_bypass');
        expect(state.PolicyHashes.get('__mj.artifact')).toBe('deadbeef00012345');
        expect(state.IntegrityViolations?.size ?? 0).toBe(0);

        const digestQuery = executedSQLs.find(q => q.includes('DECLARE @rls_funcs TABLE')) ?? '';
        expect(digestQuery).toContain("LEFT(f2.name, LEN(N'fn_rls_h_' + tp.table_name + N'_')) = N'fn_rls_h_' + tp.table_name + N'_'");
        expect(digestQuery).toContain("SUBSTRING(f2.name, LEN(N'fn_rls_h_' + tp.table_name + N'_') + 1, 5) = N'read_'");
        expect(digestQuery).toContain("SUBSTRING(f2.name, LEN(N'fn_rls_h_' + tp.table_name + N'_') + 1, 7) IN (N'create_', N'update_', N'delete_')");
    });

    it('buildBatchExecutionPayload handles mixed [NamedQueryParameter, TypedQueryParameter] lists with deduplication and collision scoping', () => {
        const buildBatch = (SQLServerDataProvider as unknown as {
            buildBatchExecutionPayload: (
                queries: string[],
                parameters?: unknown[][]
            ) => { batchSQL: string; effectiveBatchParams: Record<string, unknown> | RowFilterBoundParameter[] };
        }).buildBatchExecutionPayload;

        const u1 = '11111111-1111-4111-8111-111111111111';
        const u2 = '22222222-2222-4222-8222-222222222222';
        const queries = [
            'SELECT * FROM [__mj].[vwConversations] WHERE ID = @mj_p0 AND Status = @p0',
            'SELECT * FROM [__mj].[vwConversationDetails] WHERE ConversationID = @mj_p0 AND Role = @p0',
        ];
        const params: RowFilterBoundParameter[][] = [
            [
                new TypedQueryParameter('mj_p0', 'uniqueidentifier', u1),
                new NamedQueryParameter('p0', 'Active'),
            ],
            [
                // Identical name + value + type -> deduplicated and shared
                new TypedQueryParameter('mj_p0', 'uniqueidentifier', u1),
                // Colliding name with different value -> scoped to avoid collision
                new NamedQueryParameter('p0', 'User'),
            ],
        ];

        const { batchSQL, effectiveBatchParams } = buildBatch(queries, params);

        expect(Array.isArray(effectiveBatchParams)).toBe(true);
        const list = effectiveBatchParams as RowFilterBoundParameter[];
        expect(list).toHaveLength(3);
        expect(list[0]).toBeInstanceOf(TypedQueryParameter);
        expect((list[0] as TypedQueryParameter).Name).toBe('mj_p0');
        expect((list[0] as TypedQueryParameter).SQLType).toBe('uniqueidentifier');
        expect(list[1]).toBeInstanceOf(NamedQueryParameter);
        expect(list[1].Name).toBe('p0');
        expect(list[1].Value).toBe('Active');
        expect(list[2]).toBeInstanceOf(NamedQueryParameter);
        expect(list[2].Name).not.toBe('p0');
        expect(list[2].Value).toBe('User');
        expect(batchSQL).toContain(`Role = @${list[2].Name}`);

        // Also test TypedQueryParameter collision with different value keeps TypedQueryParameter with SQLType
        const typedCollision = buildBatch(
            ['SELECT 1 WHERE ID = @mj_p0', 'SELECT 2 WHERE ID = @mj_p0'],
            [
                [new TypedQueryParameter('mj_p0', 'uniqueidentifier', u1)],
                [new TypedQueryParameter('mj_p0', 'uniqueidentifier', u2)],
            ]
        );
        expect(Array.isArray(typedCollision.effectiveBatchParams)).toBe(true);
        const typedList = typedCollision.effectiveBatchParams as RowFilterBoundParameter[];
        expect(typedList).toHaveLength(2);
        expect(typedList[1]).toBeInstanceOf(TypedQueryParameter);
        expect((typedList[1] as TypedQueryParameter).SQLType).toBe('uniqueidentifier');
        expect(typedList[1].Value).toBe(u2);
    });
});
