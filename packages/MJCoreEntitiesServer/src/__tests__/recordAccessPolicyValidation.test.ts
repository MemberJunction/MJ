import { describe, expect, it, beforeEach } from 'vitest';
import { DatabaseProviderBase, EntityInfo, UserInfo } from '@memberjunction/core';
import {
    CompileClosureInheritancePredicateSql,
    CompileConditionRuleSql,
    CompileEffectiveParentSql,
    CompileVisibilityTierSql,
    ValidateConditionRulesJSON,
    ValidateEntityAccessPolicyMetadata,
    ValidateEntityFieldHierarchyConfig,
    ValidateVisibilityTierMapJSON,
    type EntityAccessPolicyInput,
} from '../custom/recordAccessPolicyValidation';
import { MJEntityAccessPolicyEntityServer } from '../custom/MJEntityAccessPolicyEntityServer.server';
import { BuildCoreHierarchyDriftCheckQuery, BuildCoreHierarchyReconcileStatements, BuildDeclarativeHierarchySpec } from '../custom/RecordAccessCoreSql';
import { RecordAccessEngine, type RecordAccessSqlExecutor } from '../custom/RecordAccessEngine';

const DEAL_ID = '11111111-1111-4111-8111-111111111101';
const DEAL_TEAM_ID = '11111111-1111-4111-8111-111111111102';
const DEAL_PAY_ID = '11111111-1111-4111-8111-111111111103';
const TASK_ID = '11111111-1111-4111-8111-111111111104';
const SPACE_ID = '11111111-1111-4111-8111-111111111105';
const USERS_ID = '11111111-1111-4111-8111-111111111199';

function makeTestEntities(): EntityInfo[] {
    const deal = new EntityInfo({
        ID: DEAL_ID,
        Name: 'Deals',
        SchemaName: 'sales',
        BaseTable: 'Deal',
        BaseView: 'vwDeals',
        EntityFields: [
            { ID: 'df-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
            { ID: 'df-2', Name: 'OwnerEmployeeID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
            { ID: 'df-3', Name: 'CompanyID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
            { ID: 'df-4', Name: 'Visibility', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, Sequence: 4 },
            { ID: 'df-5', Name: 'OwnerName', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 5 },
        ],
    });

    const dealTeam = new EntityInfo({
        ID: DEAL_TEAM_ID,
        Name: 'Deal Team Members',
        SchemaName: 'sales',
        BaseTable: 'DealTeamMember',
        BaseView: 'vwDealTeamMembers',
        EntityFields: [
            { ID: 'dt-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
            { ID: 'dt-2', Name: 'DealID', Type: 'uniqueidentifier', RelatedEntityID: DEAL_ID, IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
            { ID: 'dt-3', Name: 'EmployeeID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
            { ID: 'dt-4', Name: 'IsActive', Type: 'bit', IsPrimaryKey: false, IsVirtual: false, Sequence: 4 },
            { ID: 'dt-5', Name: 'Role', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, Sequence: 5 },
        ],
    });

    const dealPay = new EntityInfo({
        ID: DEAL_PAY_ID,
        Name: 'Deal Payment Schedules',
        SchemaName: 'sales',
        BaseTable: 'DealPaymentSchedule',
        BaseView: 'vwDealPaymentSchedules',
        EntityFields: [
            { ID: 'dp-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
            { ID: 'dp-2', Name: 'DealID', Type: 'uniqueidentifier', RelatedEntityID: DEAL_ID, IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
            { ID: 'dp-3', Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
        ],
    });

    const task = new EntityInfo({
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
            { ID: 'tk-4', Name: 'OwnerUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, Sequence: 4 },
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
                        MaxClosureDepth: 16,
                    },
                }),
            },
            { ID: 'sp-3', Name: 'InheritsMembership', Type: 'bit', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
        ],
    });

    const users = new EntityInfo({
        ID: USERS_ID,
        Name: 'MJ: Users',
        SchemaName: '__mj',
        BaseTable: 'User',
        BaseView: 'vwUsers',
        EntityFields: [{ ID: 'u-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 }],
    });

    return [deal, dealTeam, dealPay, task, space, users];
}

beforeEach(() => {
    RecordAccessEngine.Instance.ResetForTesting();
});

describe('recordAccessPolicyValidation & MJEntityAccessPolicyEntityServer', () => {
    it('accepts valid scalar ConditionRulesJSON and compiles typed SQL Server and PostgreSQL predicates cleanly', () => {
        const entities = makeTestEntities();
        const dealTeam = entities.find((e) => e.ID === DEAL_TEAM_ID)!;

        const validRes = ValidateConditionRulesJSON(
            JSON.stringify([
                { Field: 'isactive', Op: '=', Values: [true] },
                { Field: 'Role', Op: 'IN', Values: ['Lead', "Admin's"] },
            ]),
            dealTeam,
            'DealTeam'
        );
        expect(validRes.valid).toBe(true);
        expect(validRes.rules).toHaveLength(2);
        expect(validRes.rules[0].Field).toBe('IsActive');

        expect(CompileConditionRuleSql(validRes.rules[0], dealTeam, 'sqlserver', 'src')).toBe('src.[IsActive] = 1');
        expect(CompileConditionRuleSql(validRes.rules[0], dealTeam, 'postgresql', 'src')).toBe('src."IsActive" = TRUE');
        expect(CompileConditionRuleSql(validRes.rules[1], dealTeam, 'sqlserver', 'src')).toBe(
            `src.[Role] IN (N'Lead', N'Admin''s')`
        );
        expect(CompileConditionRuleSql(validRes.rules[1], dealTeam, 'postgresql', 'src')).toBe(
            `src."Role" IN ('Lead', 'Admin''s')`
        );
    });

    it('rejects malformed ConditionRulesJSON, virtual/non-existent fields, invalid operators, SQL expressions, and extra keys', () => {
        const entities = makeTestEntities();
        const deal = entities.find((e) => e.ID === DEAL_ID)!;

        expect(ValidateConditionRulesJSON('{not json', deal, 'badJson').valid).toBe(false);
        expect(ValidateConditionRulesJSON(JSON.stringify({ Field: 'Visibility', Op: '=', Values: ['Team'] }), deal, 'notArray').valid).toBe(false);
        expect(ValidateConditionRulesJSON(JSON.stringify([{ Field: 'OwnerName', Op: '=', Values: ['Alice'] }]), deal, 'virtual').valid).toBe(false);
        expect(ValidateConditionRulesJSON(JSON.stringify([{ Field: 'NoSuchCol', Op: '=', Values: ['x'] }]), deal, 'missing').valid).toBe(false);
        expect(ValidateConditionRulesJSON(JSON.stringify([{ Field: 'Visibility', Op: 'LIKE', Values: ['%Team%'] }]), deal, 'badOp').valid).toBe(false);
        expect(ValidateConditionRulesJSON(JSON.stringify([{ Field: 'Visibility', Op: '=', Values: ['a', 'b'] }]), deal, 'multiValEq').valid).toBe(false);
        expect(ValidateConditionRulesJSON(JSON.stringify([{ Field: 'Visibility', Op: 'IS NULL', Values: ['x'] }]), deal, 'isNullWithVals').valid).toBe(false);
        expect(ValidateConditionRulesJSON(JSON.stringify([{ Field: 'Visibility', Op: '=', Values: ['Private'], ExtraSql: '1=1' }]), deal, 'extraKey').valid).toBe(false);
    });

    it('validates VisibilityTierMapJSON strictly (flat 0..3 map) and compiles deterministic CASE expressions', () => {
        const entities = makeTestEntities();
        const deal = entities.find((e) => e.ID === DEAL_ID)!;

        const validVis = ValidateVisibilityTierMapJSON(
            JSON.stringify({ Organization: 2, Team: 1, Private: 0 }),
            'Visibility',
            1,
            deal,
            'DealVis'
        );
        expect(validVis.valid).toBe(true);
        expect(CompileVisibilityTierSql(validVis.visibilityFieldInfo, validVis.tierMap, 1, 'sqlserver', 'src')).toBe(
            `CAST(CASE src.[Visibility] WHEN N'Organization' THEN 2 WHEN N'Private' THEN 0 WHEN N'Team' THEN 1 ELSE 1 END AS TINYINT)`
        );
        expect(CompileVisibilityTierSql(validVis.visibilityFieldInfo, validVis.tierMap, 1, 'postgresql', 'src')).toBe(
            `CAST(CASE src."Visibility" WHEN 'Organization' THEN 2 WHEN 'Private' THEN 0 WHEN 'Team' THEN 1 ELSE 1 END AS SMALLINT)`
        );

        // Out-of-range, string tier, array, missing field, or virtual column must reject fail-closed
        expect(ValidateVisibilityTierMapJSON(JSON.stringify({ Team: 4 }), 'Visibility', 1, deal, 'badTier').valid).toBe(false);
        expect(ValidateVisibilityTierMapJSON(JSON.stringify({ Team: '1' }), 'Visibility', 1, deal, 'stringTier').valid).toBe(false);
        expect(ValidateVisibilityTierMapJSON(JSON.stringify([0, 1]), 'Visibility', 1, deal, 'arrayMap').valid).toBe(false);
        expect(ValidateVisibilityTierMapJSON(JSON.stringify({ Team: 1 }), null, 1, deal, 'noCol').valid).toBe(false);
        expect(ValidateVisibilityTierMapJSON(null, 'Visibility', 1, deal, 'noMap').valid).toBe(false);
        expect(ValidateVisibilityTierMapJSON(JSON.stringify({ a: 1 }), 'OwnerName', 1, deal, 'virtualCol').valid).toBe(false);
    });

    it('validates EntityAccessPolicyMetadata across Owner, TeamJoin, ParentInherit (cross-entity & containment), Public, and protected entities', () => {
        const entities = makeTestEntities();

        const validTeamJoin: EntityAccessPolicyInput = {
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
        };
        expect(ValidateEntityAccessPolicyMetadata(validTeamJoin, entities).Valid).toBe(true);

        const validCrossParentInherit: EntityAccessPolicyInput = {
            EntityID: DEAL_PAY_ID,
            Name: 'Payment Schedule Inherits Deal',
            PolicyKind: 'ParentInherit',
            SourceEntityID: DEAL_ID,
            TargetRecordField: 'ID',
            ParentEntityField: 'DealID',
            DefaultMaxVisibilityTier: 1,
            InheritUpHierarchy: false,
            PropagatesToLinked: true,
            CanRead: true,
            CanUpdate: false,
            CanDelete: false,
            CanShare: false,
        };
        const crossOutcome = ValidateEntityAccessPolicyMetadata(validCrossParentInherit, entities);
        expect(crossOutcome.Valid).toBe(true);
        expect(crossOutcome.Resolved?.IsSameEntityContainment).toBe(false);

        const validContainmentInherit: EntityAccessPolicyInput = {
            EntityID: TASK_ID,
            Name: 'Task Containment Inheritance',
            PolicyKind: 'ParentInherit',
            SourceEntityID: TASK_ID,
            TargetRecordField: 'ID',
            ParentEntityField: 'ParentID',
            DefaultMaxVisibilityTier: 1,
            InheritUpHierarchy: false,
            PropagatesToLinked: true,
            CanRead: true,
            CanUpdate: false,
            CanDelete: false,
            CanShare: false,
        };
        const containmentOutcome = ValidateEntityAccessPolicyMetadata(validContainmentInherit, entities);
        expect(containmentOutcome.Valid).toBe(true);
        expect(containmentOutcome.Resolved?.IsSameEntityContainment).toBe(true);

        // Protected bootstrap/helper entity must reject
        const badProtected = ValidateEntityAccessPolicyMetadata(
            {
                EntityID: USERS_ID,
                Name: 'Illegal User Policy',
                PolicyKind: 'Owner',
                SourceEntityID: USERS_ID,
                TargetRecordField: 'ID',
                PrincipalSourceType: 'User',
                PrincipalIDField: 'ID',
                DefaultMaxVisibilityTier: 0,
                InheritUpHierarchy: false,
                PropagatesToLinked: false,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
            },
            entities
        );
        expect(badProtected.Valid).toBe(false);
        expect(badProtected.Errors[0].Message).toMatch(/protected infrastructure/i);

        // Public broadcast with non-null PrincipalIDField must reject
        const badPublic = ValidateEntityAccessPolicyMetadata(
            {
                ...validTeamJoin,
                PolicyKind: 'Owner',
                SourceEntityID: DEAL_ID,
                TargetRecordField: 'ID',
                PrincipalSourceType: 'Public',
                PrincipalIDField: 'OwnerEmployeeID',
                ConditionRulesJSON: null,
            },
            entities
        );
        expect(badPublic.Valid).toBe(false);
        expect(badPublic.Errors.some((e) => e.FieldName === 'PrincipalIDField')).toBe(true);
    });

    it('MJEntityAccessPolicyEntityServer.ValidateAsync fails closed when ConditionRulesJSON or VisibilityTierMapJSON is invalid', async () => {
        const policyEntityInfo = new EntityInfo({
            ID: '11111111-1111-4111-8111-111111111188',
            Name: 'MJ: Entity Access Policies',
            SchemaName: '__mj',
            BaseTable: 'EntityAccessPolicy',
            BaseView: 'vwEntityAccessPolicies',
            Status: 'Active',
            EntityFields: [
                { ID: 'ep-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, DefaultValue: 'newsequentialid()', AllowUpdateAPI: false, ReadOnly: false, Sequence: 1 },
                { ID: 'ep-2', Name: 'EntityID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 2 },
                { ID: 'ep-3', Name: 'Name', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 3 },
                { ID: 'ep-4', Name: 'Description', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false, Sequence: 4 },
                { ID: 'ep-5', Name: 'PolicyKind', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 5 },
                { ID: 'ep-6', Name: 'SourceEntityID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false, Sequence: 6 },
                { ID: 'ep-7', Name: 'TargetRecordField', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 7 },
                { ID: 'ep-8', Name: 'PrincipalSourceType', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false, Sequence: 8 },
                { ID: 'ep-9', Name: 'PrincipalIDField', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false, Sequence: 9 },
                { ID: 'ep-10', Name: 'VisibilityField', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false, Sequence: 10 },
                { ID: 'ep-11', Name: 'VisibilityTierMapJSON', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false, Sequence: 11 },
                { ID: 'ep-12', Name: 'DefaultMaxVisibilityTier', Type: 'tinyint', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 12 },
                { ID: 'ep-13', Name: 'InheritUpHierarchy', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 13 },
                { ID: 'ep-14', Name: 'PropagatesToLinked', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 14 },
                { ID: 'ep-15', Name: 'CanRead', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 15 },
                { ID: 'ep-16', Name: 'CanUpdate', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 16 },
                { ID: 'ep-17', Name: 'CanDelete', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 17 },
                { ID: 'ep-18', Name: 'CanShare', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 18 },
                { ID: 'ep-19', Name: 'ParentEntityField', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false, Sequence: 19 },
                { ID: 'ep-20', Name: 'ConditionRulesJSON', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false, Sequence: 20 },
                { ID: 'ep-21', Name: 'IsActive', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 21 },
                { ID: 'ep-22', Name: 'Sequence', Type: 'int', AllowsNull: false, AllowUpdateAPI: true, ReadOnly: false, Sequence: 22 },
            ],
        });
        const entities = [...makeTestEntities(), policyEntityInfo];
        const mockProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperties(mockProvider, {
            Entities: { value: entities, configurable: true },
            PlatformKey: { value: 'sqlserver', configurable: true },
        });

        const policy = new MJEntityAccessPolicyEntityServer(policyEntityInfo, mockProvider);
        policy.NewRecord();
        policy.ID = '11111111-1111-4111-8111-111111111189';
        policy.EntityID = DEAL_ID;
        policy.Name = 'Bad Policy Save';
        policy.PolicyKind = 'Owner';
        policy.SourceEntityID = DEAL_ID;
        policy.TargetRecordField = 'ID';
        policy.PrincipalSourceType = 'Employee';
        policy.PrincipalIDField = 'OwnerEmployeeID';
        policy.VisibilityField = 'Visibility';
        policy.VisibilityTierMapJSON = '{"Team": 99}';
        policy.DefaultMaxVisibilityTier = 0;
        policy.CanRead = true;
        policy.CanUpdate = false;
        policy.CanDelete = false;
        policy.CanShare = false;
        policy.InheritUpHierarchy = true;
        policy.PropagatesToLinked = true;
        policy.IsActive = true;
        policy.Sequence = 0;
        policy.ConditionRulesJSON = '[{"Field":"OwnerName","Op":"=","Values":["x"]}]';

        const validation = await policy.ValidateAsync();
        expect(validation.Success).toBe(false);
        expect(validation.Errors.some((e) => e.Source === 'VisibilityTierMapJSON')).toBe(true);
        expect(validation.Errors.some((e) => e.Source === 'ConditionRulesJSON')).toBe(true);

        // Correcting both fields flips ValidateAsync cleanly to Success = true
        policy.VisibilityTierMapJSON = '{"Team": 1}';
        policy.ConditionRulesJSON = '[{"Field":"Visibility","Op":"<>","Values":["Private"]}]';
        const validSaveCheck = await policy.ValidateAsync();
        expect(validSaveCheck.Errors).toEqual([]);
        expect(validSaveCheck.Success).toBe(true);
    });

    it('validates Hierarchy MaintainClosure configs and compiles EffectiveParent & subtree-cut walk CTEs cleanly', () => {
        const entities = makeTestEntities();
        const task = entities.find((e) => e.ID === TASK_ID)!;
        const space = entities.find((e) => e.ID === SPACE_ID)!;
        const taskParent = task.Fields.find((f) => f.Name === 'ParentID')!;
        const spaceParent = space.Fields.find((f) => f.Name === 'ParentID')!;

        const taskCheck = ValidateEntityFieldHierarchyConfig(task, taskParent);
        expect(taskCheck.Valid).toBe(true);
        expect(taskCheck.Resolved?.TrackedColumns).toEqual(['ParentID', 'Visibility']);
        expect(CompileClosureInheritancePredicateSql(taskCheck.Resolved!, 'sqlserver', 'c')).toBe(
            `c.[Visibility] <> N'Private'`
        );
        expect(CompileEffectiveParentSql(taskCheck.Resolved!, 'postgresql', 'n')).toBe(
            `CASE WHEN n."ParentID" IS NOT NULL AND (n."Visibility" <> 'Private') THEN n."ParentID" ELSE NULL::uuid END`
        );

        const taskWalkSpec = BuildDeclarativeHierarchySpec(taskCheck.Resolved!, 'sqlserver');
        expect(taskWalkSpec.EffectiveParentConditionSql).toBe(`c.[Visibility] <> N'Private'`);

        const spaceCheck = ValidateEntityFieldHierarchyConfig(space, spaceParent);
        expect(spaceCheck.Valid).toBe(true);
        expect(spaceCheck.Resolved?.TrackedColumns).toEqual(['ParentID', 'InheritsMembership']);
        expect(CompileClosureInheritancePredicateSql(spaceCheck.Resolved!, 'sqlserver', 'c')).toBe(
            `c.[InheritsMembership] = 1`
        );

        // MaxClosureDepth > 32 or invalid ClosureInheritanceColumn rejects fail-closed
        const badDepth = ValidateEntityFieldHierarchyConfig(task, taskParent, {
            IsHierarchy: true,
            MaintainClosure: true,
            MaxClosureDepth: 40,
        });
        expect(badDepth.Valid).toBe(false);

        const badCol = ValidateEntityFieldHierarchyConfig(task, taskParent, {
            IsHierarchy: true,
            MaintainClosure: true,
            ClosureInheritanceColumn: 'Visibility', // NVARCHAR is not boolean/BIT
        });
        expect(badCol.Valid).toBe(false);
    });

    it('RecordAccessEngine discovers declarative MaintainClosure + EntityAccessPolicy sources during CheckGrants & ReconcileAll', async () => {
        const entities = makeTestEntities();
        const adminUser = { ID: '99999999-9999-4999-8999-999999999999', Name: 'Admin', UserRoles: [] } as unknown as UserInfo;
        const executedQueries: string[] = [];

        const mockExec: RecordAccessSqlExecutor = {
            PlatformKey: 'sqlserver',
            Entities: entities,
            EntityByName: (name) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            ExecuteSQL: async <T>(sql: string): Promise<T[]> => {
                executedQueries.push(sql);
                if (sql.includes('ViolationCount')) {
                    return [{ ViolationCount: 0 }] as unknown as T[];
                }
                if (sql.includes('MissingCount')) {
                    return [
                        {
                            ExpectedCount: 1,
                            ActualCount: 1,
                            MissingCount: 0,
                            OrphanedCount: 0,
                            StaleCount: 0,
                            ExpectedChecksum: '1',
                            ActualChecksum: '1',
                            ViolationCount: 0,
                        },
                    ] as unknown as T[];
                }
                return [] as unknown as T[];
            },
            BeginTransaction: async () => undefined,
            CommitTransaction: async () => undefined,
            RollbackTransaction: async () => undefined,
        };

        const policy: EntityAccessPolicyInput = {
            EntityID: DEAL_ID,
            Name: 'Deal Owner',
            PolicyKind: 'Owner',
            SourceEntityID: DEAL_ID,
            TargetRecordField: 'ID',
            PrincipalSourceType: 'Employee',
            PrincipalIDField: 'OwnerEmployeeID',
            VisibilityField: 'Visibility',
            VisibilityTierMapJSON: JSON.stringify({ Private: 0, Team: 1 }),
            DefaultMaxVisibilityTier: 0,
            InheritUpHierarchy: true,
            PropagatesToLinked: true,
            CanRead: true,
            CanUpdate: true,
            CanDelete: true,
            CanShare: true,
        };

        const report = await RecordAccessEngine.Instance.CheckGrants(
            adminUser,
            { AccessPolicies: [policy] },
            mockExec
        );
        expect(report.Healthy).toBe(true);
        expect(report.Sources.some((s) => s.SourceName.includes('Work Tasks (ParentID)'))).toBe(true);
        expect(report.Sources.some((s) => s.SourceName.includes('Policy[Deals -> Deals:Owner]'))).toBe(true);

        // Verify Task subtree-cut CTE propagates ClosureInheritanceCondition into recursive step
        const taskWalkQuery = executedQueries.find((q) => q.includes('[tasks].[Task]'));
        expect(taskWalkQuery).toContain(`c.[ParentID] = w.[DescendantUUID] AND (c.[Visibility] <> N'Private')`);

        const rebuildRes = await RecordAccessEngine.Instance.ReconcileAll(
            adminUser,
            { EntityName: 'Work Tasks', CommitModel: true, AccessPolicies: [policy] },
            mockExec
        );
        // Work Tasks has only MaintainClosure (not an EntityAccessPolicy in [policy]), so --commit-model refuses safely
        expect(rebuildRes.Success).toBe(false);
        expect(rebuildRes.Errors[0]).toMatch(/Refusing --commit-model for 'Work Tasks'/);

        const dealRebuildRes = await RecordAccessEngine.Instance.ReconcileAll(
            adminUser,
            { EntityName: 'Deals', CommitModel: true, AccessPolicies: [policy] },
            mockExec
        );
        expect(dealRebuildRes.Success).toBe(true);
        expect(dealRebuildRes.ModelCommittedEntities).toEqual(['Deals']);
    });

    it('B2/B3/B4/B5: blocks protected sourceEntity, cross-entity Owner, non-string PrincipalID, bad ParentInherit/Hierarchy, alias injection, and checks unfiltered physical cycles', () => {
        const entities = makeTestEntities();
        const deal = entities.find((e) => e.ID === DEAL_ID)!;
        const task = entities.find((e) => e.ID === TASK_ID)!;

        // Protected sourceEntity on TeamJoin must reject
        const protectedSourceRes = ValidateEntityAccessPolicyMetadata(
            {
                EntityID: DEAL_ID,
                Name: 'Illegal User TeamJoin',
                PolicyKind: 'TeamJoin',
                SourceEntityID: USERS_ID,
                TargetRecordField: 'ID',
                PrincipalSourceType: 'User',
                PrincipalIDField: 'ID',
                DefaultMaxVisibilityTier: 0,
                InheritUpHierarchy: false,
                PropagatesToLinked: true,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
            },
            entities
        );
        expect(protectedSourceRes.Valid).toBe(false);
        expect(protectedSourceRes.Errors.some((e) => e.FieldName === 'SourceEntityID')).toBe(true);

        // Cross-entity Owner policy must reject
        const crossOwnerRes = ValidateEntityAccessPolicyMetadata(
            {
                EntityID: DEAL_ID,
                Name: 'Cross-Entity Owner',
                PolicyKind: 'Owner',
                SourceEntityID: DEAL_TEAM_ID,
                TargetRecordField: 'DealID',
                PrincipalSourceType: 'Employee',
                PrincipalIDField: 'EmployeeID',
                DefaultMaxVisibilityTier: 0,
                InheritUpHierarchy: false,
                PropagatesToLinked: true,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
            },
            entities
        );
        expect(crossOwnerRes.Valid).toBe(false);

        // Date/JSON PrincipalIDField must reject
        const dealWithDate = new EntityInfo({
            ID: DEAL_ID,
            Name: 'Deals',
            SchemaName: 'sales',
            BaseTable: 'Deal',
            BaseView: 'vwDeals',
            EntityFields: [
                { ID: 'df-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
                { ID: 'df-d', Name: 'ClosedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false, Sequence: 2 },
                { ID: 'df-t', Name: 'OwnerKeyText', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
            ],
        });
        expect(
            ValidateEntityAccessPolicyMetadata(
                {
                    EntityID: DEAL_ID,
                    Name: 'Date Principal',
                    PolicyKind: 'Owner',
                    SourceEntityID: DEAL_ID,
                    TargetRecordField: 'ID',
                    PrincipalSourceType: 'User',
                    PrincipalIDField: 'ClosedAt',
                    DefaultMaxVisibilityTier: 0,
                    InheritUpHierarchy: false,
                    PropagatesToLinked: true,
                    CanRead: true,
                    CanUpdate: false,
                    CanDelete: false,
                    CanShare: false,
                },
                [dealWithDate]
            ).Valid
        ).toBe(false);

        // ParentInherit with non-existent TargetRecordField on targetEntity or non-UUID ParentEntityField must reject
        expect(
            ValidateEntityAccessPolicyMetadata(
                {
                    EntityID: DEAL_PAY_ID,
                    Name: 'Bad TargetRecordField ParentInherit',
                    PolicyKind: 'ParentInherit',
                    SourceEntityID: DEAL_ID,
                    TargetRecordField: 'OwnerEmployeeID', // exists on Deal (source) but NOT on DealPaymentSchedule (target)!
                    ParentEntityField: 'DealID',
                    DefaultMaxVisibilityTier: 1,
                    InheritUpHierarchy: false,
                    PropagatesToLinked: true,
                    CanRead: true,
                    CanUpdate: false,
                    CanDelete: false,
                    CanShare: false,
                },
                entities
            ).Valid
        ).toBe(false);

        // ValidateEntityFieldHierarchyConfig rejects ParentField === PK and mismatched RelatedEntityID
        const pkField = task.Fields.find((f) => f.Name === 'ID')!;
        expect(
            ValidateEntityFieldHierarchyConfig(task, pkField, { IsHierarchy: true, MaintainClosure: true }).Valid
        ).toBe(false);
        const badRelParent = { ...task.Fields.find((f) => f.Name === 'ParentID')!, RelatedEntityID: DEAL_ID } as unknown as typeof pkField;
        expect(
            ValidateEntityFieldHierarchyConfig(task, badRelParent, { IsHierarchy: true, MaintainClosure: true }).Valid
        ).toBe(false);

        // B3: invalid alias must throw cleanly
        expect(() =>
            CompileConditionRuleSql({ Field: 'Visibility', Op: '=', Values: ['Team'] }, deal, 'sqlserver', 'src; DROP TABLE [User]')
        ).toThrow(/aliases must match/);

        // B2: BuildCoreHierarchyDriftCheckQuery / BuildCoreHierarchyReconcileStatements CheckViolations runs unfiltered physical walk
        const taskHier = ValidateEntityFieldHierarchyConfig(task, task.Fields.find((f) => f.Name === 'ParentID')!).Resolved!;
        const taskSpec = BuildDeclarativeHierarchySpec(taskHier, 'sqlserver');
        const driftCheck = BuildCoreHierarchyDriftCheckQuery('sqlserver', '__mj', taskSpec);
        expect(driftCheck.Sql).toContain('WITH phys_closure_walk AS');
        expect(driftCheck.Sql).toContain('closure_walk AS');
        expect(driftCheck.Sql).toContain('FROM phys_closure_walk WHERE [IsCycle] = 1');

        const recStmts = BuildCoreHierarchyReconcileStatements('postgresql', '__mj', taskSpec);
        expect(recStmts.CheckViolations.Sql).not.toContain('Private');
        expect(recStmts.DeleteOrphansAndStale.Sql).toContain('Private');
        expect(recStmts.InsertMissing.Sql).toContain('Private');
    });
});
