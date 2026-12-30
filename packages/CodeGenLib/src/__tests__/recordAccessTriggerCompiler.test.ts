import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { ValidateEntityAccessPolicyMetadata, ValidateEntityFieldHierarchyConfig, type EntityAccessPolicyInput } from '@memberjunction/core-entities-server';
import type { CodeGenConnection } from '../Database/codeGenDatabaseProvider';
import { ReconcileRLSEnforcement } from '../Database/reconcileRLSEnforcement';
import {
    BuildClosureTriggerName,
    BuildPolicyProjectionTriggerName,
    CompileDeclarativeRecordAccessPlan,
    CompileEntityAccessPolicyTriggerDDL,
    CompileHierarchyClosureTriggerDDL,
    ExtractDeclarativeTriggerHash,
    ReconcileDeclarativeRecordAccess,
} from '../Database/recordAccessTriggerCompiler';

const DEAL_ID = '22222222-2222-4222-8222-222222222201';
const DEAL_TEAM_ID = '22222222-2222-4222-8222-222222222202';
const TASK_ID = '22222222-2222-4222-8222-222222222203';
const SPACE_ID = '22222222-2222-4222-8222-222222222204';
const VERY_LONG_TABLE_ID = '22222222-2222-4222-8222-222222222205';

function makeTestEntities(): EntityInfo[] {
    const deal = new EntityInfo({
        ID: DEAL_ID,
        Name: 'Deals',
        SchemaName: 'sales',
        BaseTable: 'Deal',
        BaseView: 'vwDeals',
        RecordAccessModel: 'Catalog',
        EntityFields: [
            { ID: 'df-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
            { ID: 'df-2', Name: 'OwnerEmployeeID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
            { ID: 'df-3', Name: 'CompanyID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
            { ID: 'df-4', Name: 'OrganizationID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, Sequence: 4 },
            { ID: 'df-5', Name: 'Visibility', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, Sequence: 5 },
        ],
    });

    const dealTeam = new EntityInfo({
        ID: DEAL_TEAM_ID,
        Name: 'Deal Team Members',
        SchemaName: 'sales',
        BaseTable: 'DealTeamMember',
        BaseView: 'vwDealTeamMembers',
        EntityFields: [
            { ID: 'dt-1', Name: 'DealID', Type: 'uniqueidentifier', RelatedEntityID: DEAL_ID, IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
            { ID: 'dt-2', Name: 'EmployeeID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 2 },
            { ID: 'dt-3', Name: 'IsActive', Type: 'bit', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
        ],
    });

    const task = new EntityInfo({
        ID: TASK_ID,
        Name: 'Work Tasks',
        SchemaName: 'tasks',
        BaseTable: 'Task',
        BaseView: 'vwTasks',
        HasContainmentClosure: false,
        EntityFields: [
            { ID: 'tk-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
            {
                ID: 'tk-2',
                Name: 'ParentID',
                Type: 'uniqueidentifier',
                RelatedEntityID: TASK_ID,
                IsPrimaryKey: false,
                IsVirtual: false,
                Sequence: 2,
                Configuration: JSON.stringify({
                    Hierarchy: {
                        IsHierarchy: true,
                        MaintainClosure: true,
                        ClosureInheritanceScope: 'Containment',
                        ClosureInheritanceCondition: { Field: 'Visibility', Op: '<>', Values: ['Private'] },
                        MaxClosureDepth: 32,
                    },
                }),
            },
            { ID: 'tk-3', Name: 'Visibility', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
        ],
    });

    const space = new EntityInfo({
        ID: SPACE_ID,
        Name: 'Spaces',
        SchemaName: 'collab',
        BaseTable: 'Space',
        BaseView: 'vwSpaces',
        EntityFields: [
            { ID: 'sp-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
            {
                ID: 'sp-2',
                Name: 'ParentID',
                Type: 'uniqueidentifier',
                RelatedEntityID: SPACE_ID,
                IsPrimaryKey: false,
                IsVirtual: false,
                Sequence: 2,
                Configuration: JSON.stringify({
                    Hierarchy: {
                        IsHierarchy: true,
                        MaintainClosure: true,
                        ClosureInheritanceScope: 'Membership',
                        ClosureInheritanceColumn: 'InheritsMembership',
                        MaxClosureDepth: 20,
                    },
                }),
            },
            { ID: 'sp-3', Name: 'InheritsMembership', Type: 'bit', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
        ],
    });

    const veryLong = new EntityInfo({
        ID: VERY_LONG_TABLE_ID,
        Name: 'Enterprise Revenue Forecast Attribution Assignments',
        SchemaName: 'sales',
        BaseTable: 'EnterpriseRevenueForecastAttributionAssignmentDetail',
        BaseView: 'vwEnterpriseRevenueForecastAttributionAssignmentDetails',
        EntityFields: [
            { ID: 'vl-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
            { ID: 'vl-2', Name: 'ParentAssignmentID', Type: 'uniqueidentifier', RelatedEntityID: VERY_LONG_TABLE_ID, IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
        ],
    });

    return [deal, dealTeam, task, space, veryLong];
}

describe('recordAccessTriggerCompiler', () => {
    it('preserves canonical _HierarchyClosure and _ProjectEntityAccessPolicy suffixes when bounding long identifiers', () => {
        const longTable = 'EnterpriseRevenueForecastAttributionAssignmentDetailExtraLong';
        const pgClosure = BuildClosureTriggerName(longTable, 'ParentAssignmentID', 'postgresql');
        expect(pgClosure.length).toBeLessThanOrEqual(58);
        expect(pgClosure).toMatch(/^trg.+_HierarchyClosure$/);

        const pgPolicy = BuildPolicyProjectionTriggerName(longTable, 'postgresql');
        expect(pgPolicy.length).toBeLessThanOrEqual(58);
        expect(pgPolicy).toMatch(/^trg.+_ProjectEntityAccessPolicy$/);
    });

    it('compiles MaintainClosure triggers for Containment (ClosureInheritanceCondition) and Membership (ClosureInheritanceColumn) across both dialects', () => {
        const entities = makeTestEntities();
        const task = entities.find((e) => e.ID === TASK_ID)!;
        const space = entities.find((e) => e.ID === SPACE_ID)!;

        const taskHier = ValidateEntityFieldHierarchyConfig(task, task.Fields.find((f) => f.Name === 'ParentID')!).Resolved!;
        const taskSql = CompileHierarchyClosureTriggerDDL(taskHier, 'sqlserver');
        expect(taskSql.TriggerName).toBe('trgTask_ParentID_HierarchyClosure');
        expect(taskSql.DDL).toContain("WITH EXECUTE AS N'mj_rls_trigger_exec'");
        expect(taskSql.DDL).toContain('UPDATE([ParentID]) OR UPDATE([Visibility])');
        expect(taskSql.DDL).toContain('AND rhc.[Depth] > 0');
        expect(taskSql.DDL).toContain("[Visibility] <> N'Private'");
        expect(taskSql.DDL).toContain('WITH _phys_anc AS');
        // B2: sp_getapplock must execute BEFORE _phys_anc and BEFORE effNew === effOld short-circuit
        expect(taskSql.DDL.indexOf('EXEC @LockRes = sp_getapplock')).toBeGreaterThan(-1);
        expect(taskSql.DDL.indexOf('EXEC @LockRes = sp_getapplock')).toBeLessThan(taskSql.DDL.indexOf('_phys_anc'));
        expect(taskSql.DDL.indexOf('EXEC @LockRes = sp_getapplock')).toBeLessThan(taskSql.DDL.indexOf('eff.NewEff <> eff.OldEff'));
        expect(taskSql.DDL.match(/\bFROM\s+inserted\b/gi)).toHaveLength(1);
        expect(taskSql.DDL.match(/\bFROM\s+deleted\b/gi)).toHaveLength(1);
        expect(taskSql.DDL).toContain('DECLARE @Ins TABLE');
        expect(taskSql.DDL).toContain('DECLARE @Del TABLE');
        expect(ExtractDeclarativeTriggerHash(taskSql.DDL)).toBe(taskSql.RuleHash);

        const taskPg = CompileHierarchyClosureTriggerDDL(taskHier, 'postgresql');
        expect(taskPg.DDL).toContain('SECURITY DEFINER');
        expect(taskPg.DDL).toContain('OWNER TO "mj_rls_bypass"');
        expect(taskPg.DDL).toContain('has_schema_privilege(');
        expect(taskPg.DDL).toContain('GRANT CREATE ON SCHEMA');
        expect(taskPg.DDL).toContain('REVOKE CREATE ON SCHEMA');
        expect(taskPg.DDL).toContain('(n."Visibility" <> \'Private\')');
        expect(taskPg.DDL).toContain('WITH RECURSIVE phys_anc AS');
        // B2: pg_advisory_xact_lock must execute BEFORE phys_anc and BEFORE IS DISTINCT FROM short-circuit
        expect(taskPg.DDL.indexOf('pg_catalog.pg_advisory_xact_lock')).toBeGreaterThan(-1);
        expect(taskPg.DDL.indexOf('pg_catalog.pg_advisory_xact_lock')).toBeLessThan(taskPg.DDL.indexOf('WITH RECURSIVE phys_anc'));
        expect(taskPg.DDL.indexOf('pg_catalog.pg_advisory_xact_lock')).toBeLessThan(taskPg.DDL.indexOf('IS DISTINCT FROM'));
        expect(taskPg.DDL).toContain('fn_mj_rls_apply_hierarchy_closure_delta');
        expect(ExtractDeclarativeTriggerHash(taskPg.DDL)).toBe(taskPg.RuleHash);

        const spaceHier = ValidateEntityFieldHierarchyConfig(space, space.Fields.find((f) => f.Name === 'ParentID')!).Resolved!;
        const spaceSql = CompileHierarchyClosureTriggerDDL(spaceHier, 'sqlserver');
        expect(spaceSql.DDL).toContain('UPDATE([ParentID]) OR UPDATE([InheritsMembership])');
        expect(spaceSql.DDL).toContain('[InheritsMembership] = 1');
        expect(spaceSql.DDL).toContain('anc.[Depth] + 1 + dsc.[Depth] > 20');
    });

    it('consolidates Tier-1 Owner, Company, Organization, Public, and composite-PK TeamJoin policies with UTF-8/DATALENGTH parity', () => {
        const entities = makeTestEntities();
        const dealPoliciesRaw: EntityAccessPolicyInput[] = [
            {
                EntityID: DEAL_ID,
                Name: 'Deal Owner Policy',
                PolicyKind: 'Owner',
                SourceEntityID: DEAL_ID,
                TargetRecordField: 'ID',
                PrincipalSourceType: 'Employee',
                PrincipalIDField: 'OwnerEmployeeID',
                VisibilityField: 'Visibility',
                VisibilityTierMapJSON: JSON.stringify({ Private: 0, Team: 1, Organization: 2, Public: 3 }),
                DefaultMaxVisibilityTier: 0,
                InheritUpHierarchy: true,
                PropagatesToLinked: true,
                CanRead: true,
                CanUpdate: true,
                CanDelete: true,
                CanShare: true,
                ConditionRulesJSON: JSON.stringify([{ Field: 'OwnerEmployeeID', Op: 'IS NOT NULL' }]),
                Sequence: 1,
                IsActive: true,
            },
            {
                EntityID: DEAL_ID,
                Name: 'Deal Company Policy',
                PolicyKind: 'Company',
                SourceEntityID: DEAL_ID,
                TargetRecordField: 'ID',
                PrincipalSourceType: 'Company',
                PrincipalIDField: 'CompanyID',
                DefaultMaxVisibilityTier: 2,
                InheritUpHierarchy: false,
                PropagatesToLinked: true,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
                Sequence: 2,
                IsActive: true,
            },
            {
                EntityID: DEAL_ID,
                Name: 'Deal Org Policy',
                PolicyKind: 'Organization',
                SourceEntityID: DEAL_ID,
                TargetRecordField: 'ID',
                PrincipalSourceType: 'Organization',
                PrincipalIDField: 'OrganizationID',
                DefaultMaxVisibilityTier: 2,
                InheritUpHierarchy: true,
                PropagatesToLinked: true,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
                ConditionRulesJSON: JSON.stringify([{ Field: 'Visibility', Op: 'IN', Values: ['Organization', 'Public'] }]),
                Sequence: 3,
                IsActive: true,
            },
            {
                EntityID: DEAL_ID,
                Name: 'Deal Public Broadcast',
                PolicyKind: 'Organization',
                SourceEntityID: DEAL_ID,
                TargetRecordField: 'ID',
                PrincipalSourceType: 'Public',
                PrincipalIDField: null,
                DefaultMaxVisibilityTier: 3,
                InheritUpHierarchy: false,
                PropagatesToLinked: false,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
                ConditionRulesJSON: JSON.stringify([{ Field: 'Visibility', Op: '=', Values: ['Public'] }]),
                Sequence: 4,
                IsActive: true,
            },
        ];

        const validatedDealPolicies = dealPoliciesRaw.map(
            (p) => ValidateEntityAccessPolicyMetadata(p, entities).Resolved!
        );
        const dealSql = CompileEntityAccessPolicyTriggerDDL(validatedDealPolicies, 'sqlserver');
        expect(dealSql.TriggerName).toBe('trgDeal_ProjectEntityAccessPolicy');
        expect(dealSql.DDL).toContain('DATALENGTH(');
        expect(dealSql.DDL).not.toContain('LEN(');
        expect(dealSql.DDL).toContain("N'Owner'");
        expect(dealSql.DDL).toContain("N'Company'");
        expect(dealSql.DDL).toContain("N'Organization'");
        expect(dealSql.DDL).toContain('CAST(NULL AS UNIQUEIDENTIFIER) AS [PrincipalID]');
        expect(dealSql.DDL).toContain('CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT)');
        expect(dealSql.DDL.match(/\bFROM\s+inserted\b/gi)).toHaveLength(1);
        expect(dealSql.DDL.match(/\bFROM\s+deleted\b/gi)).toHaveLength(1);
        expect(dealSql.DDL).toContain('DECLARE @Ins TABLE');
        expect(dealSql.DDL).toContain('DECLARE @Del TABLE');

        const dealPg = CompileEntityAccessPolicyTriggerDDL(validatedDealPolicies, 'postgresql');
        expect(dealPg.DDL).toContain('BOOL_OR(u."CanRead")');
        expect(dealPg.DDL).toContain('NULL::uuid AS "PrincipalID"');
        expect(dealPg.DDL).toContain('has_schema_privilege(');
        expect(dealPg.DDL).toContain('GRANT CREATE ON SCHEMA');
        expect(dealPg.DDL).toContain('REVOKE CREATE ON SCHEMA');

        // Composite PK TeamJoin source
        const teamJoinValidated = ValidateEntityAccessPolicyMetadata(
            {
                EntityID: DEAL_ID,
                Name: 'Deal Team Members',
                PolicyKind: 'TeamJoin',
                SourceEntityID: DEAL_TEAM_ID,
                TargetRecordField: 'DealID',
                PrincipalSourceType: 'Employee',
                PrincipalIDField: 'EmployeeID',
                DefaultMaxVisibilityTier: 1,
                InheritUpHierarchy: true,
                PropagatesToLinked: true,
                CanRead: true,
                CanUpdate: true,
                CanDelete: false,
                CanShare: false,
                ConditionRulesJSON: JSON.stringify([{ Field: 'IsActive', Op: '=', Values: [true] }]),
                IsActive: true,
            },
            entities
        ).Resolved!;

        const teamSql = CompileEntityAccessPolicyTriggerDDL([teamJoinValidated], 'sqlserver');
        expect(teamSql.TriggerName).toBe('trgDealTeamMember_ProjectEntityAccessPolicy');
        expect(teamSql.DDL).toContain('dealid=');
        expect(teamSql.DDL).toContain('employeeid=');
        expect(teamSql.DDL).toContain('fn_mj_rls_utf8_byte_length');

        const teamPg = CompileEntityAccessPolicyTriggerDDL([teamJoinValidated], 'postgresql');
        expect(teamPg.DDL).toContain('octet_length(convert_to(');
        expect(teamPg.DDL).toContain("concat_ws('||'");
    });

    it('supports warm-twice zero-drift reconciliation, orphan trigger drop, HasContainmentClosure sync, and fail-closed Model invariance', async () => {
        const entities = makeTestEntities();
        const deal = entities.find((e) => e.ID === DEAL_ID)!;
        const task = entities.find((e) => e.ID === TASK_ID)!;
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-slice3-'));

        try {
            const policies: EntityAccessPolicyInput[] = [
                {
                    EntityID: DEAL_ID,
                    Name: 'Deal Owner',
                    PolicyKind: 'Owner',
                    SourceEntityID: DEAL_ID,
                    TargetRecordField: 'ID',
                    PrincipalSourceType: 'Employee',
                    PrincipalIDField: 'OwnerEmployeeID',
                    DefaultMaxVisibilityTier: 0,
                    InheritUpHierarchy: true,
                    PropagatesToLinked: true,
                    CanRead: true,
                    CanUpdate: true,
                    CanDelete: false,
                    CanShare: false,
                    IsActive: true,
                },
            ];

            // Reject invalid metadata before touching DB or writing files
            const badPlan = CompileDeclarativeRecordAccessPlan({
                Entities: entities,
                AccessPolicies: [
                    {
                        ...policies[0],
                        ConditionRulesJSON: JSON.stringify([{ Field: 'MissingCol', Op: '=', Values: ['x'] }]),
                    },
                ],
                Platform: 'sqlserver',
            });
            expect(badPlan.ValidationErrors.length).toBeGreaterThan(0);

            const appliedBatches: string[] = [];
            const liveTriggerRows: Array<{
                schema_name: string;
                table_name: string;
                trigger_name: string;
                trigger_definition: string;
            }> = [
                {
                    schema_name: 'sales',
                    table_name: 'OldPolicyTable',
                    trigger_name: 'trgOldPolicyTable_ProjectEntityAccessPolicy',
                    trigger_definition: `-- @mj-rls-policy-hash: ${'a'.repeat(64)}`,
                },
            ];

            const mockConn = {
                beginTransaction: vi.fn(async () => ({
                    query: vi.fn(async (sql: string) => {
                        appliedBatches.push(sql);
                        return { recordset: [] };
                    }),
                    commit: vi.fn(async () => undefined),
                    rollback: vi.fn(async () => undefined),
                })),
                query: vi.fn(async (sql: string) => {
                    if (sql.includes('sys.triggers')) {
                        return { recordset: liveTriggerRows };
                    }
                    return { recordset: [] };
                }),
            } as unknown as CodeGenConnection;

            // Cold run: applies closure triggers + Deal policy trigger, drops orphan, syncs HasContainmentClosure on Task, keeps RecordAccessModel='Catalog'!
            const coldRes = await ReconcileDeclarativeRecordAccess({
                Entities: entities,
                AccessPolicies: policies,
                Platform: 'sqlserver',
                Conn: mockConn,
                SqlOutputDir: tmpDir,
                CoreSchema: '__mj',
            });
            expect(coldRes.Success).toBe(true);
            expect(coldRes.TriggersApplied).toContain('trgDeal_ProjectEntityAccessPolicy');
            expect(coldRes.TriggersApplied).toContain('trgTask_ParentID_HierarchyClosure');
            expect(coldRes.TriggersDropped).toEqual(['trgOldPolicyTable_ProjectEntityAccessPolicy']);
            expect(coldRes.ContainmentEntitiesSynced).toEqual(['Work Tasks']);
            expect(task.HasContainmentClosure).toBe(true);
            // Fail-closed backfill discipline: RecordAccessModel MUST NOT flip during CodeGen
            expect(deal.RecordAccessModel).toBe('Catalog');
            expect(coldRes.Warnings.some((w) => w.includes('RecordAccessModel') && w.includes('Deals'))).toBe(true);
            expect(coldRes.FilesWritten.some((f) => f.endsWith('_rls_policy_triggers.trgDeal_ProjectEntityAccessPolicy.sql'))).toBe(true);

            // Populate liveTriggerRows with emitted hashes -> Warm run skips every trigger with zero files written!
            const expectedPlan = CompileDeclarativeRecordAccessPlan({
                Entities: entities,
                AccessPolicies: policies,
                Platform: 'sqlserver',
                CoreSchema: '__mj',
            });
            liveTriggerRows.length = 0;
            for (const art of [...expectedPlan.ClosureTriggers, ...expectedPlan.PolicyTriggers]) {
                liveTriggerRows.push({
                    schema_name: art.SchemaName,
                    table_name: art.BaseTable,
                    trigger_name: art.TriggerName,
                    trigger_definition: art.DDL,
                });
            }

            const warmRes = await ReconcileDeclarativeRecordAccess({
                Entities: entities,
                AccessPolicies: policies,
                Platform: 'sqlserver',
                Conn: mockConn,
                SqlOutputDir: tmpDir,
                CoreSchema: '__mj',
            });
            expect(warmRes.Success).toBe(true);
            expect(warmRes.TriggersApplied).toEqual([]);
            expect(warmRes.TriggersDropped).toEqual([]);
            expect(warmRes.TriggersSkippedUnchanged).toHaveLength(
                expectedPlan.ClosureTriggers.length + expectedPlan.PolicyTriggers.length
            );
            expect(warmRes.FilesWritten).toEqual([]);

            // Integrated check inside ReconcileRLSEnforcement works with mode='off'
            const mockProvider = {
                Entities: entities,
                RowLevelSecurityFilters: [],
            } as unknown as Parameters<typeof ReconcileRLSEnforcement>[0];
            const integratedRes = await ReconcileRLSEnforcement(
                mockProvider,
                new UserInfo({ ID: '99999999-9999-4999-8999-999999999999', Name: 'System' }),
                { mode: 'off', classifyFilters: false },
                tmpDir,
                mockConn,
                { AccessPolicies: policies }
            );
            expect(integratedRes.Success).toBe(true);
            expect(integratedRes.DeclarativeTriggers?.TriggersSkippedUnchanged).toEqual(warmRes.TriggersSkippedUnchanged);
            expect(deal.RecordAccessModel).toBe('Catalog');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('B4/B5/B6: rejects duplicate (EntityID, Scope) and cross-entity ParentInherit cycles, guards dirty PG text PrincipalIDs, preserves unmarked triggers, uses exact PG tgnames/pronamespace, and skips HasContainmentClosure on failed closure apply', async () => {
        const entities = makeTestEntities();
        const deal = entities.find((e) => e.ID === DEAL_ID)!;
        const task = entities.find((e) => e.ID === TASK_ID)!;

        // B5: non-UUID string PrincipalIDField on PG must use ~* regex guard instead of unsafe ::uuid cast
        const dealWithTextOwner = new EntityInfo({
            ID: DEAL_ID,
            Name: 'Deals',
            SchemaName: 'sales',
            BaseTable: 'Deal',
            BaseView: 'vwDeals',
            EntityFields: [
                { ID: 'df-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
                { ID: 'df-2', Name: 'OwnerUserKey', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
            ],
        });
        const validatedTextPolicy = ValidateEntityAccessPolicyMetadata(
            {
                EntityID: DEAL_ID,
                Name: 'Text Principal Owner',
                PolicyKind: 'Owner',
                SourceEntityID: DEAL_ID,
                TargetRecordField: 'ID',
                PrincipalSourceType: 'User',
                PrincipalIDField: 'OwnerUserKey',
                DefaultMaxVisibilityTier: 0,
                InheritUpHierarchy: false,
                PropagatesToLinked: true,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
            },
            [dealWithTextOwner]
        ).Resolved!;
        const pgTextTrigger = CompileEntityAccessPolicyTriggerDDL([validatedTextPolicy], 'postgresql');
        expect(pgTextTrigger.DDL).toContain("~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'");
        expect(pgTextTrigger.DDL).not.toContain('(i."OwnerUserKey")::uuid');

        // B4: duplicate (EntityID, Scope) MaintainClosure configs fail closed
        const dupScopeTask = new EntityInfo({
            ID: TASK_ID,
            Name: 'Work Tasks',
            SchemaName: 'tasks',
            BaseTable: 'Task',
            BaseView: 'vwTasks',
            EntityFields: [
                { ID: 'tk-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
                {
                    ID: 'tk-2',
                    Name: 'ParentID',
                    Type: 'uniqueidentifier',
                    RelatedEntityID: TASK_ID,
                    IsPrimaryKey: false,
                    IsVirtual: false,
                    Sequence: 2,
                    Configuration: JSON.stringify({ Hierarchy: { IsHierarchy: true, MaintainClosure: true, ClosureInheritanceScope: 'Containment' } }),
                },
                {
                    ID: 'tk-3',
                    Name: 'AltParentID',
                    Type: 'uniqueidentifier',
                    RelatedEntityID: TASK_ID,
                    IsPrimaryKey: false,
                    IsVirtual: false,
                    Sequence: 3,
                    Configuration: JSON.stringify({ Hierarchy: { IsHierarchy: true, MaintainClosure: true, ClosureInheritanceScope: 'Containment' } }),
                },
            ],
        });
        const dupPlan = CompileDeclarativeRecordAccessPlan({
            Entities: [dupScopeTask],
            AccessPolicies: [],
            Platform: 'sqlserver',
        });
        expect(dupPlan.ValidationErrors.some((e) => e.includes('Duplicate MaintainClosure'))).toBe(true);

        // B4: cross-entity ParentInherit cycle (EntityA -> EntityB -> EntityA) rejects in CompileDeclarativeRecordAccessPlan
        const ENT_A = '33333333-3333-4333-8333-333333333301';
        const ENT_B = '33333333-3333-4333-8333-333333333302';
        const entA = new EntityInfo({
            ID: ENT_A,
            Name: 'Cyclic Entity A',
            SchemaName: 'ext',
            BaseTable: 'EntityA',
            BaseView: 'vwEntityAs',
            EntityFields: [
                { ID: 'ea-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
                { ID: 'ea-2', Name: 'ParentB_ID', Type: 'uniqueidentifier', RelatedEntityID: ENT_B, IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
            ],
        });
        const entB = new EntityInfo({
            ID: ENT_B,
            Name: 'Cyclic Entity B',
            SchemaName: 'ext',
            BaseTable: 'EntityB',
            BaseView: 'vwEntityBs',
            EntityFields: [
                { ID: 'eb-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
                { ID: 'eb-2', Name: 'ParentA_ID', Type: 'uniqueidentifier', RelatedEntityID: ENT_A, IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
            ],
        });
        const cyclicPlan = CompileDeclarativeRecordAccessPlan({
            Entities: [entA, entB],
            AccessPolicies: [
                {
                    EntityID: ENT_A,
                    Name: 'A from B',
                    PolicyKind: 'ParentInherit',
                    SourceEntityID: ENT_B,
                    TargetRecordField: 'ID',
                    ParentEntityField: 'ParentB_ID',
                    DefaultMaxVisibilityTier: 1,
                    InheritUpHierarchy: false,
                    PropagatesToLinked: true,
                    CanRead: true,
                    CanUpdate: false,
                    CanDelete: false,
                    CanShare: false,
                },
                {
                    EntityID: ENT_B,
                    Name: 'B from A',
                    PolicyKind: 'ParentInherit',
                    SourceEntityID: ENT_A,
                    TargetRecordField: 'ID',
                    ParentEntityField: 'ParentA_ID',
                    DefaultMaxVisibilityTier: 1,
                    InheritUpHierarchy: false,
                    PropagatesToLinked: true,
                    CanRead: true,
                    CanUpdate: false,
                    CanDelete: false,
                    CanShare: false,
                },
            ],
            Platform: 'postgresql',
        });
        expect(cyclicPlan.ValidationErrors.some((e) => /Cyclic cross-entity ParentInherit/i.test(e))).toBe(true);

        // B6 (PG): unmarked manual trigger must NEVER be dropped; marked orphan drops using exact tgname + func_schema_name
        const droppedPgBatches: string[] = [];
        const pgOrphanConn = {
            beginTransaction: vi.fn(async () => ({
                query: vi.fn(async (sql: string) => {
                    droppedPgBatches.push(sql);
                    return { recordset: [] };
                }),
                commit: vi.fn(async () => undefined),
                rollback: vi.fn(async () => undefined),
            })),
            query: vi.fn(async (sql: string) => {
                if (sql.includes('pg_catalog.pg_trigger')) {
                    return {
                        recordset: [
                            {
                                schema_name: 'sales',
                                table_name: 'CustomTbl',
                                func_schema_name: 'custom_fn_schema',
                                func_name: 'trgcustom_projectentityaccesspolicy_func',
                                func_args: '',
                                trigger_name: 'trgcustom_manual_unmarked',
                                base_name: 'trgcustom_projectentityaccesspolicy',
                                trigger_marker: '-- Hand-written trigger without MJ marker',
                            },
                            {
                                schema_name: 'sales',
                                table_name: 'LegacyTbl',
                                func_schema_name: 'helper_fns',
                                func_name: 'trglegacy_projectentityaccesspolicy_func',
                                func_args: '',
                                trigger_name: 'custom_legacy_tg_0',
                                base_name: 'trglegacy_projectentityaccesspolicy',
                                trigger_marker: `-- @mj-rls-policy-hash: ${'b'.repeat(64)}`,
                            },
                        ],
                    };
                }
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        const pgOrphanRes = await ReconcileDeclarativeRecordAccess({
            Entities: [deal],
            AccessPolicies: [],
            Platform: 'postgresql',
            Conn: pgOrphanConn,
            CoreSchema: '__mj',
        });
        expect(pgOrphanRes.Success).toBe(true);
        expect(pgOrphanRes.TriggersDropped).toEqual(['trglegacy_projectentityaccesspolicy']);
        expect(droppedPgBatches.some((b) => b.includes('trgcustom_manual_unmarked'))).toBe(false);
        expect(droppedPgBatches.some((b) => b.includes('DROP TRIGGER IF EXISTS "custom_legacy_tg_0" ON "sales"."LegacyTbl"') && b.includes('DROP FUNCTION IF EXISTS "helper_fns"."trglegacy_projectentityaccesspolicy_func"()'))).toBe(true);

        // B6 (Fail-closed HasContainmentClosure): when MaintainClosure trigger fails to apply, HasContainmentClosure MUST stay false!
        task.HasContainmentClosure = false;
        const failClosureConn = {
            beginTransaction: vi.fn(async () => ({
                query: vi.fn(async (sql: string) => {
                    if (sql.includes('trgTask_ParentID_HierarchyClosure')) {
                        throw new Error('simulated permission denied');
                    }
                    return { recordset: [] };
                }),
                commit: vi.fn(async () => undefined),
                rollback: vi.fn(async () => undefined),
            })),
            query: vi.fn(async () => ({ recordset: [] })),
        } as unknown as CodeGenConnection;
        const failRes = await ReconcileDeclarativeRecordAccess({
            Entities: [task],
            AccessPolicies: [],
            Platform: 'sqlserver',
            Conn: failClosureConn,
            CoreSchema: '__mj',
        });
        expect(failRes.Success).toBe(false);
        expect(failRes.ContainmentEntitiesSynced).toEqual([]);
        expect(task.HasContainmentClosure).toBe(false);
    });

    it('compiles and reconciles count-only SECURITY DEFINER / EXECUTE AS drift probe helper across PG and SQL Server with strict least-privilege grants and warm-twice idempotency', async () => {
        const ragEntity = new EntityInfo({
            ID: '33333333-3333-4333-8333-333333333301',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
        });
        const acrEntity = new EntityInfo({
            ID: 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826',
            Name: 'MJ: Access Control Rules',
            SchemaName: '__mj',
            BaseTable: 'AccessControlRule',
            BaseView: 'vwAccessControlRules',
        });
        const empEntity = new EntityInfo({
            ID: 'D5238F34-2837-EF11-86D4-6045BDEE16E6',
            Name: 'MJ: Employees',
            SchemaName: '__mj',
            BaseTable: 'Employee',
            BaseView: 'vwEmployees',
        });
        const ucaEntity = new EntityInfo({
            ID: '33333333-3333-4333-8333-333333333309',
            Name: 'MJ: User Connected Accounts',
            SchemaName: '__mj',
            BaseTable: 'UserConnectedAccount',
            BaseView: 'vwUserConnectedAccounts',
            EntityFields: [
                { ID: 'uca-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
                { ID: 'uca-2', Name: 'UserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
            ],
        });
        const ucaPolicy: EntityAccessPolicyInput = {
            EntityID: ucaEntity.ID,
            Name: 'User Connected Accounts - Owner User',
            PolicyKind: 'Owner',
            TargetRecordField: 'ID',
            PrincipalSourceType: 'User',
            PrincipalIDField: 'UserID',
            DefaultMaxVisibilityTier: 0,
            InheritUpHierarchy: false,
            PropagatesToLinked: true,
            CanRead: true,
            CanUpdate: true,
            CanDelete: true,
            CanShare: false,
            IsActive: true,
            Sequence: 1,
        };
        const entities = [ragEntity, acrEntity, empEntity, ucaEntity];

        // 1. PostgreSQL SECURITY DEFINER helper owned by mj_rls_bypass
        const pgPlan = CompileDeclarativeRecordAccessPlan({
            Entities: entities,
            AccessPolicies: [ucaPolicy],
            Platform: 'postgresql',
            CoreSchema: '__mj',
            BypassRoleName: 'mj_rls_bypass',
        });
        expect(pgPlan.ValidationErrors).toEqual([]);
        expect(pgPlan.DriftProbeHelper).toBeDefined();
        const pgHelper = pgPlan.DriftProbeHelper!;
        expect(pgHelper.ObjectName).toBe('fn_mj_rls_check_record_access_drift');
        expect(pgHelper.DDL).toContain('CREATE OR REPLACE FUNCTION "__mj"."fn_mj_rls_check_record_access_drift"()');
        expect(pgHelper.DDL).toContain('SECURITY DEFINER');
        expect(pgHelper.DDL).toContain('#variable_conflict use_column');
        expect(pgHelper.DDL).toContain('SET search_path = pg_catalog, "__mj", pg_temp');
        expect(pgHelper.DDL).toContain('@mj-rls-drift-probe-hash:');
        expect(pgHelper.DDL).toContain('OWNER TO "mj_rls_bypass"');
        expect(pgHelper.DDL).toContain('REVOKE ALL ON FUNCTION "__mj"."fn_mj_rls_check_record_access_drift"() FROM PUBLIC;');
        expect(pgHelper.DDL).toContain('GRANT SELECT ON "__mj"."RecordAccessGrant" TO "mj_rls_bypass"');
        expect(pgHelper.DDL).toContain('GRANT SELECT ON "__mj"."RecordHierarchyClosure" TO "mj_rls_bypass"');
        expect(pgHelper.DDL).toContain('GRANT SELECT ON "__mj"."UserConnectedAccount" TO "mj_rls_bypass"');
        expect(pgHelper.DDL).toContain("'cdp_UI', 'cdp_Developer', 'cdp_Integration'");
        // Never grant table SELECT directly to cdp_* or PUBLIC
        expect(pgHelper.DDL).not.toMatch(/GRANT SELECT ON .+ TO "?cdp_/i);
        expect(pgHelper.DDL).not.toMatch(/GRANT SELECT ON .+ TO PUBLIC/i);

        // 2. SQL Server WITH EXECUTE AS N'mj_rls_trigger_exec' helper
        const ssPlan = CompileDeclarativeRecordAccessPlan({
            Entities: entities,
            AccessPolicies: [ucaPolicy],
            Platform: 'sqlserver',
            CoreSchema: '__mj',
        });
        expect(ssPlan.ValidationErrors).toEqual([]);
        expect(ssPlan.DriftProbeHelper).toBeDefined();
        const ssHelper = ssPlan.DriftProbeHelper!;
        expect(ssHelper.ObjectName).toBe('sp_mj_rls_check_record_access_drift');
        expect(ssHelper.DDL).toContain('CREATE OR ALTER PROCEDURE [__mj].[sp_mj_rls_check_record_access_drift]');
        expect(ssHelper.DDL).toContain("WITH EXECUTE AS N'mj_rls_trigger_exec'");
        expect(ssHelper.DDL).toContain('@mj-rls-drift-probe-hash:');
        expect(ssHelper.DDL).toContain('REVOKE EXECUTE ON [__mj].[sp_mj_rls_check_record_access_drift] FROM [public];');
        expect(ssHelper.DDL).toContain('GRANT SELECT ON [__mj].[RecordAccessGrant] TO [mj_rls_trigger_exec];');
        expect(ssHelper.DDL).toContain('GRANT SELECT ON [__mj].[UserConnectedAccount] TO [mj_rls_trigger_exec];');
        expect(ssHelper.DDL).toContain('INSERT INTO @Results');
        // SQL Server forbids CTEs inside derived tables
        expect(ssHelper.DDL).not.toContain('FROM (WITH ');
        expect(ssHelper.DDL).not.toMatch(/GRANT SELECT ON .+ TO \[cdp_/i);

        // 3. Warm-twice idempotency in ReconcileDeclarativeRecordAccess (PostgreSQL)
        let liveHelperSrc: string | null = null;
        const appliedBatches: string[] = [];
        const mockPgConn = {
            beginTransaction: vi.fn(async () => ({
                query: vi.fn(async (sql: string) => {
                    appliedBatches.push(sql);
                    if (sql.includes('fn_mj_rls_check_record_access_drift')) {
                        liveHelperSrc = sql;
                    }
                    return { recordset: [] };
                }),
                commit: vi.fn(async () => undefined),
                rollback: vi.fn(async () => undefined),
            })),
            query: vi.fn(async (sql: string) => {
                if (sql.includes('fn_mj_rls_check_record_access_drift') && sql.includes('pg_proc')) {
                    return { recordset: liveHelperSrc ? [{ helper_src: liveHelperSrc }] : [] };
                }
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        const coldRes = await ReconcileDeclarativeRecordAccess({
            Entities: entities,
            AccessPolicies: [ucaPolicy],
            Platform: 'postgresql',
            Conn: mockPgConn,
            CoreSchema: '__mj',
        });
        expect(coldRes.Success).toBe(true);
        expect(coldRes.DriftProbeHelperApplied).toBe(true);
        expect(coldRes.DriftProbeHelperSkippedUnchanged).toBe(false);

        appliedBatches.length = 0;
        const warmRes = await ReconcileDeclarativeRecordAccess({
            Entities: entities,
            AccessPolicies: [ucaPolicy],
            Platform: 'postgresql',
            Conn: mockPgConn,
            CoreSchema: '__mj',
        });
        expect(warmRes.Success).toBe(true);
        expect(warmRes.DriftProbeHelperApplied).toBe(false);
        expect(warmRes.DriftProbeHelperSkippedUnchanged).toBe(true);
        expect(appliedBatches.some((b) => b.includes('fn_mj_rls_check_record_access_drift'))).toBe(false);
    });
});
