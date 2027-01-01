import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo, SHARED_ANONYMOUS_USER_ID } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    ClassifyRLSFilterRecord,
    GenerateEntityRLSEnforcementPlan,
} from '@memberjunction/generic-database-provider';
import { PostgreSQLRLSEnforcementDriver } from '@memberjunction/postgresql-dataprovider';
import { SQLServerRLSEnforcementDriver } from '@memberjunction/sqlserver-dataprovider';
import { ScreenRoleRowFilterText, type EntityAccessPolicyInput } from '@memberjunction/core-entities-server';
import {
    BuildLegacyRowFilterTargetsFromEntities,
    CheckLivePolymorphicAttachmentTemplates,
    CheckPolymorphicAttachmentTemplates,
    CompileRecordGrantAccessPredicate,
    GeneratePolymorphicAttachmentFilter,
    VerifyLiveAnchorCutover,
    VerifyPolymorphicAttachmentTemplate,
    type PolymorphicAttachmentFilterSpec,
    type PolymorphicLinkHop,
    type PolymorphicLinkPath,
} from '../Database/recordAccessTemplateCompiler';

const USER_ENTITY_ID = '99999999-0000-4000-8000-000000000001';
const GRANT_ENTITY_ID = '99999999-0000-4000-8000-000000000002';
const CLOSURE_ENTITY_ID = '99999999-0000-4000-8000-000000000003';
const ENTITY_PERM_ID = '99999999-0000-4000-8000-000000000004';
const USER_ROLE_ID = '99999999-0000-4000-8000-000000000005';
const ENTITY_TABLE_ID = '99999999-0000-4000-8000-000000000006';

const ACTIVITY_ID = 'aaaaaaaa-1111-4111-8111-111111111101';
const ACTIVITY_LINK_ID = 'aaaaaaaa-1111-4111-8111-111111111102';
const COMMENT_ID = 'aaaaaaaa-1111-4111-8111-111111111103';
const DEAL_ID = 'aaaaaaaa-1111-4111-8111-111111111104';
const DEAL_PAYMENT_ID = 'aaaaaaaa-1111-4111-8111-111111111105';
const TASK_ID = 'aaaaaaaa-1111-4111-8111-111111111106';
const EXT_LEGACY_ID = 'aaaaaaaa-1111-4111-8111-111111111107';
const TEST_ROLE_ID = 'bbbbbbbb-1111-4111-8111-111111111101';

function buildEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    HasContainmentClosure?: boolean;
    RecordAccessModel?: EntityInfo['RecordAccessModel'];
    Fields: Array<{
        Name: string;
        Type?: string;
        IsPrimaryKey?: boolean;
        IsVirtual?: boolean;
        RelatedEntityID?: string;
        Configuration?: string;
    }>;
    Permissions?: EntityPermissionInfo[];
}): EntityInfo {
    const ent = new EntityInfo({
        ID: init.ID,
        Name: init.Name,
        SchemaName: init.SchemaName,
        BaseTable: init.BaseTable,
        BaseView: init.BaseView,
        HasContainmentClosure: init.HasContainmentClosure ?? false,
        ...(init.RecordAccessModel !== undefined ? { RecordAccessModel: init.RecordAccessModel } : {}),
    });
    Object.defineProperty(ent, 'Fields', {
        value: init.Fields.map((f, idx) => ({
            ID: `${init.ID.slice(0, 8)}-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
            Name: f.Name,
            Type: f.Type ?? 'uniqueidentifier',
            IsPrimaryKey: Boolean(f.IsPrimaryKey),
            IsVirtual: Boolean(f.IsVirtual),
            RelatedEntityID: f.RelatedEntityID ?? null,
            ConfigurationObject: f.Configuration ? JSON.parse(f.Configuration) : null,
        })),
        configurable: true,
    });
    Object.defineProperty(ent, 'Permissions', {
        value: init.Permissions ?? [],
        configurable: true,
    });
    return ent;
}

function buildCatalogEntities(): EntityInfo[] {
    const users = buildEntity({
        ID: USER_ENTITY_ID,
        Name: 'MJ: Users',
        SchemaName: '__mj',
        BaseTable: 'User',
        BaseView: 'vwUsers',
        Fields: [{ Name: 'ID', IsPrimaryKey: true }],
    });
    const grants = buildEntity({
        ID: GRANT_ENTITY_ID,
        Name: 'MJ: Record Access Grants',
        SchemaName: '__mj',
        BaseTable: 'RecordAccessGrant',
        BaseView: 'vwRecordAccessGrants',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'EntityID' },
            { Name: 'RecordUUID' },
            { Name: 'RecordKey', Type: 'nvarchar' },
            { Name: 'PrincipalType', Type: 'nvarchar' },
            { Name: 'PrincipalID' },
            { Name: 'CanRead', Type: 'bit' },
            { Name: 'CanUpdate', Type: 'bit' },
            { Name: 'CanDelete', Type: 'bit' },
            { Name: 'CanShare', Type: 'bit' },
            { Name: 'MaxVisibilityTier', Type: 'tinyint' },
            { Name: 'SourceKind', Type: 'nvarchar' },
            { Name: 'InheritUpHierarchy', Type: 'bit' },
            { Name: 'PropagatesToLinked', Type: 'bit' },
            { Name: 'ExpiresAt', Type: 'datetimeoffset' },
        ],
    });
    const closures = buildEntity({
        ID: CLOSURE_ENTITY_ID,
        Name: 'MJ: Record Hierarchy Closures',
        SchemaName: '__mj',
        BaseTable: 'RecordHierarchyClosure',
        BaseView: 'vwRecordHierarchyClosures',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'EntityID' },
            { Name: 'AncestorUUID' },
            { Name: 'DescendantUUID' },
            { Name: 'AncestorKey', Type: 'nvarchar' },
            { Name: 'DescendantKey', Type: 'nvarchar' },
            { Name: 'Depth', Type: 'int' },
            { Name: 'InheritanceScope', Type: 'nvarchar' },
        ],
    });
    const entityPerms = buildEntity({
        ID: ENTITY_PERM_ID,
        Name: 'MJ: Entity Permissions',
        SchemaName: '__mj',
        BaseTable: 'EntityPermission',
        BaseView: 'vwEntityPermissions',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'EntityID' },
            { Name: 'RoleID' },
            { Name: 'CanRead', Type: 'bit' },
            { Name: 'Type', Type: 'nvarchar' },
            { Name: 'ReadRLSFilterID' },
        ],
    });
    const userRoles = buildEntity({
        ID: USER_ROLE_ID,
        Name: 'MJ: User Roles',
        SchemaName: '__mj',
        BaseTable: 'UserRole',
        BaseView: 'vwUserRoles',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'UserID' },
            { Name: 'RoleID' },
        ],
    });
    const entitiesTbl = buildEntity({
        ID: ENTITY_TABLE_ID,
        Name: 'MJ: Entities',
        SchemaName: '__mj',
        BaseTable: 'Entity',
        BaseView: 'vwEntities',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'RecordAccessModel', Type: 'nvarchar' },
            { Name: 'HasContainmentClosure', Type: 'bit' },
        ],
    });
    const activity = buildEntity({
        ID: ACTIVITY_ID,
        Name: 'Activities',
        SchemaName: '__mj_BizAppsCommon',
        BaseTable: 'Activity',
        BaseView: 'vwActivities',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'LoggedByUserID' },
            { Name: 'Visibility', Type: 'nvarchar' },
        ],
    });
    const activityLink = buildEntity({
        ID: ACTIVITY_LINK_ID,
        Name: 'Activity Links',
        SchemaName: '__mj_BizAppsCommon',
        BaseTable: 'ActivityLink',
        BaseView: 'vwActivityLinks',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'ActivityID' },
            { Name: 'EntityID' },
            { Name: 'RecordID', Type: 'nvarchar' },
            { Name: 'RecordUUID' },
        ],
    });
    const comment = buildEntity({
        ID: COMMENT_ID,
        Name: 'MJ: Comments',
        SchemaName: '__mj',
        BaseTable: 'Comment',
        BaseView: 'vwComments',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'AuthorUserID' },
            { Name: 'AnchorType', Type: 'nvarchar' },
            { Name: 'LinkedEntityID' },
            { Name: 'LinkedRecordID', Type: 'nvarchar' },
            { Name: 'LinkedRecordUUID' },
        ],
    });
    const deal = buildEntity({
        ID: DEAL_ID,
        Name: 'Deals',
        SchemaName: 'sales',
        BaseTable: 'Deal',
        BaseView: 'vwDeals',
        HasContainmentClosure: true,
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'OwnerUserID' },
        ],
    });
    const dealPayment = buildEntity({
        ID: DEAL_PAYMENT_ID,
        Name: 'Deal Payment Schedules',
        SchemaName: 'sales',
        BaseTable: 'DealPaymentSchedule',
        BaseView: 'vwDealPaymentSchedules',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'DealID', RelatedEntityID: DEAL_ID },
            { Name: 'Status', Type: 'nvarchar' },
        ],
    });
    const task = buildEntity({
        ID: TASK_ID,
        Name: 'Tasks',
        SchemaName: 'tasks',
        BaseTable: 'Task',
        BaseView: 'vwTasks',
        HasContainmentClosure: true,
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            {
                Name: 'ParentID',
                RelatedEntityID: TASK_ID,
                Configuration: JSON.stringify({
                    Hierarchy: {
                        IsHierarchy: true,
                        MaintainClosure: true,
                        ClosureInheritanceScope: 'Containment',
                        ClosureInheritanceCondition: { Field: 'Visibility', Op: '<>', Values: ['Private'] },
                    },
                }),
            },
            { Name: 'Visibility', Type: 'nvarchar' },
        ],
    });
    const extLegacy = buildEntity({
        ID: EXT_LEGACY_ID,
        Name: 'Legacy Invoices',
        SchemaName: 'billing',
        BaseTable: 'Invoice',
        BaseView: 'vwInvoices',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'CompanyID' },
        ],
    });

    return [
        users,
        grants,
        closures,
        entityPerms,
        userRoles,
        entitiesTbl,
        activity,
        activityLink,
        comment,
        deal,
        dealPayment,
        task,
        extLegacy,
    ];
}

describe('recordAccessTemplateCompiler', () => {
    it('generates synchronized dual-dialect polymorphic attachment predicates that classify Native/Native in SQLParser and detect single-char drift', async () => {
        const allEntities = buildCatalogEntities();
        const activity = allEntities.find((e) => e.ID === ACTIVITY_ID)!;
        const builtCatalog = BuildRLSFilterCatalogFromMetadata(allEntities);

        const spec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: ACTIVITY_ID,
            AnchorEntityName: 'Activities',
            DirectOwnerField: 'LoggedByUserID',
            VisibilityField: 'Visibility',
            InternalVisibilityValues: ['Internal'],
            LinkTableSchema: '__mj_BizAppsCommon',
            LinkTableName: 'ActivityLink',
            LinkFKColumn: 'ActivityID',
            TargetEntityIDColumn: 'EntityID',
            TargetRecordIDColumn: 'RecordID',
            TargetRecordUUIDColumn: 'RecordUUID',
            UseContainmentOnAnchor: false,
            CoreSchema: '__mj',
        };

        const generated = GeneratePolymorphicAttachmentFilter(spec);
        expect(generated.TemplateHash).toMatch(/^[a-f0-9]{64}$/);
        expect(generated.TemplateHashMarker).toBe(`-- @mj-rls-template-hash: ${generated.TemplateHash}`);
        expect(generated.SqlServerFilterText).toContain('[LoggedByUserID] = \'{{UserID}}\'');
        expect(generated.SqlServerFilterText).toContain('[rag_b].[PrincipalType] = N\'Public\'');
        expect(generated.SqlServerFilterText).toContain('\'{{IsAnonymous}}\' <> \'1\'');
        expect(generated.SqlServerFilterText).toContain('[te].[HasContainmentClosure] = 1');
        expect(generated.SqlServerFilterText).toContain('INNER JOIN [__mj].[RecordAccessGrant] AS [rag]');
        expect(generated.SqlServerFilterText).toContain('[__mj].[UserEffectivePrincipal] AS [uep]');
        expect(generated.SqlServerFilterText).toContain('[te_scoped].[RecordAccessModel] <> N\'Catalog\'');
        expect(generated.SqlServerFilterText).toContain('[ID] IN (');
        expect(generated.SqlServerFilterText).not.toContain('= [ID]');
        expect(generated.PostgresFilterText).toContain('"LoggedByUserID" = \'{{UserID}}\'');
        expect(generated.PostgresFilterText).toContain('te."HasContainmentClosure" = TRUE');
        expect(generated.PostgresFilterText).toContain('INNER JOIN "__mj"."RecordAccessGrant" AS rag');
        expect(generated.PostgresFilterText).toContain('"__mj"."UserEffectivePrincipal" AS uep');
        expect(generated.PostgresFilterText).toContain('"ID" IN (');
        expect(generated.PostgresFilterText).not.toContain('= "ID"');

        // Verify SQLParser / ClassifyRLSFilterRecord approves BOTH dialects as Native / Native
        const rlsFilter = new RowLevelSecurityFilterInfo({
            ID: 'ffffffff-1111-4111-8111-111111111101',
            Name: 'Activities Polymorphic Access',
            FilterText: generated.SqlServerFilterText,
            PlatformVariants: generated.PlatformVariantsJSON,
        });
        const analysis = ClassifyRLSFilterRecord(rlsFilter, [activity], builtCatalog);
        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');
        expect(analysis.Platforms.sqlserver.Reasons).toEqual([]);
        expect(analysis.Platforms.postgresql.Reasons).toEqual([]);

        // Verify hash & drift detection (healthy -> single-char drift fails loudly)
        const okVerify = VerifyPolymorphicAttachmentTemplate(spec, {
            FilterText: generated.SqlServerFilterText,
            PlatformVariants: generated.PlatformVariantsJSON,
        });
        expect(okVerify.Matches).toBe(true);
        expect(okVerify.Reasons).toEqual([]);

        const driftedSqlVerify = VerifyPolymorphicAttachmentTemplate(spec, {
            FilterText: generated.SqlServerFilterText.replace('Internal', 'External'),
            PlatformVariants: generated.PlatformVariantsJSON,
        });
        expect(driftedSqlVerify.Matches).toBe(false);
        expect(driftedSqlVerify.Reasons[0]).toMatch(/SQL Server FilterText differs/);

        const driftedPgVerify = VerifyPolymorphicAttachmentTemplate(spec, {
            FilterText: generated.SqlServerFilterText,
            PlatformVariants: generated.PlatformVariantsJSON.replace('Internal', 'External'),
        });
        expect(driftedPgVerify.Matches).toBe(false);
        expect(driftedPgVerify.Reasons.some((r) => r.includes('PostgreSQL'))).toBe(true);

        // Self-verifying live/provider check rejects tampered filters and missing templateSpec
        const checkReport = await CheckLivePolymorphicAttachmentTemplates({
            Platform: 'postgresql',
            Provider: {
                RowLevelSecurityFilters: [
                    {
                        ID: rlsFilter.ID,
                        Name: rlsFilter.Name,
                        FilterText: generated.SqlServerFilterText,
                        PlatformVariants: generated.PlatformVariantsJSON,
                    },
                    {
                        ID: 'ffffffff-1111-4111-8111-111111111102',
                        Name: 'Unmarked Legacy Filter',
                        FilterText: "[UserID] = '{{UserID}}'",
                        PlatformVariants: null,
                    },
                    {
                        ID: 'ffffffff-1111-4111-8111-111111111103',
                        Name: 'Corrupted Anchor Filter',
                        FilterText: '-- @mj-rls-template-hash: ' + '0'.repeat(64),
                        PlatformVariants: null,
                    },
                ],
            },
        });
        expect(checkReport.Healthy).toBe(false);
        expect(checkReport.CheckedCount).toBe(2);
        expect(checkReport.PassedCount).toBe(1);
        expect(checkReport.Drifted).toHaveLength(1);
        expect(checkReport.Drifted[0].FilterName).toBe('Corrupted Anchor Filter');
    });

    it('supports self-anchored links (Comments) and Option (b) LegacyRowFilter inline branches cleanly', () => {
        const allEntities = buildCatalogEntities();
        const comment = allEntities.find((e) => e.ID === COMMENT_ID)!;
        const builtCatalog = BuildRLSFilterCatalogFromMetadata(allEntities);

        const commentSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: COMMENT_ID,
            DirectOwnerField: 'AuthorUserID',
            DirectNonAnchoredGuardColumn: 'AnchorType',
            LinkTableSchema: '__mj',
            LinkTableName: 'Comment',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'AnchorType',
            TargetEntityIDColumn: 'LinkedEntityID',
            TargetRecordIDColumn: 'LinkedRecordID',
            TargetRecordUUIDColumn: 'LinkedRecordUUID',
            UseContainmentOnAnchor: false,
            LegacyRowFilterTargets: [
                {
                    EntityID: EXT_LEGACY_ID,
                    SchemaName: 'billing',
                    BaseTable: 'Invoice',
                    PrimaryKeyColumn: 'ID',
                    SqlServerReadFilterSQL: `[lt_0].[CompanyID] = '{{ActingOrganizationID}}'`,
                    PostgresReadFilterSQL: `lt_0."CompanyID" = '{{ActingOrganizationID}}'`,
                },
            ],
        };

        const generated = GeneratePolymorphicAttachmentFilter(commentSpec);
        expect(generated.SqlServerFilterText).toContain(
            `([AnchorType] IS NULL AND ([AuthorUserID] = '{{UserID}}' AND [AuthorUserID] <> '${SHARED_ANONYMOUS_USER_ID.toUpperCase()}' AND '{{IsAnonymous}}' <> '1'))`
        );
        expect(generated.SqlServerFilterText).toContain('[Comment].[LinkedRecordUUID]');
        expect(generated.PostgresFilterText).toContain('"Comment"."LinkedRecordUUID"');
        expect(generated.SqlServerFilterText).toContain('[te].[RecordAccessModel] = N\'LegacyRowFilter\'');
        expect(generated.SqlServerFilterText).toContain('[billing].[Invoice] AS [lt_0]');
        expect(generated.PostgresFilterText).toContain('"billing"."Invoice" AS lt_0');

        const filterInfo = new RowLevelSecurityFilterInfo({
            ID: 'ffffffff-1111-4111-8111-111111111109',
            Name: 'Comment Self-Anchored Filter',
            FilterText: generated.SqlServerFilterText,
            PlatformVariants: generated.PlatformVariantsJSON,
        });
        const analysis = ClassifyRLSFilterRecord(filterInfo, [comment], builtCatalog);
        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');
        expect(CheckPolymorphicAttachmentTemplates([filterInfo]).Healthy).toBe(true);
    });

    it('compiles downstream RecordGrant predicates with same-entity Containment and cross-entity ParentInherit (including broadcast containment) as Native/Native', () => {
        const allEntities = buildCatalogEntities();
        const builtCatalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const dealPayment = allEntities.find((e) => e.ID === DEAL_PAYMENT_ID)!;
        const task = allEntities.find((e) => e.ID === TASK_ID)!;

        const parentInheritPolicy: EntityAccessPolicyInput = {
            EntityID: DEAL_PAYMENT_ID,
            Name: 'DealPayment Inherits Approved Schedules from Deal',
            PolicyKind: 'ParentInherit',
            SourceEntityID: DEAL_ID,
            TargetRecordField: 'ID',
            ParentEntityField: 'DealID',
            DefaultMaxVisibilityTier: 1,
            InheritUpHierarchy: false,
            PropagatesToLinked: true,
            CanRead: true,
            CanUpdate: true,
            CanDelete: false,
            CanShare: false,
            ConditionRulesJSON: JSON.stringify([{ Field: 'Status', Op: '<>', Values: ['Draft'] }]),
            IsActive: true,
        };

        const paymentCompiled = CompileRecordGrantAccessPredicate({
            Entity: dealPayment,
            Policies: [parentInheritPolicy],
            AllEntities: allEntities,
            Operation: 'Read',
            CoreSchema: '__mj',
        });
        expect(paymentCompiled.ParentInheritPolicyCount).toBe(1);
        expect(paymentCompiled.SqlServerFilterText).toContain(`[Status] <> N'Draft'`);
        expect(paymentCompiled.SqlServerFilterText).toContain(`[rag].[EntityID] = '${DEAL_ID.toUpperCase()}'`);
        expect(paymentCompiled.SqlServerFilterText).toContain(`[rhc_p].[InheritanceScope] = N'Containment'`);
        expect(paymentCompiled.SqlServerFilterText).toContain(`INNER JOIN [__mj].[RecordAccessGrant] AS [rag_b]`);
        expect(paymentCompiled.PostgresFilterText).toContain(`"Status" <> 'Draft'`);
        expect(paymentCompiled.PostgresFilterText).toContain(`INNER JOIN "__mj"."RecordAccessGrant" AS rag_b`);
        expect(paymentCompiled.SqlServerFilterText).toContain('[DealID] IN (');
        expect(paymentCompiled.SqlServerFilterText).not.toContain('= [ID]');
        expect(paymentCompiled.PostgresFilterText).toContain('"DealID" IN (');
        expect(paymentCompiled.PostgresFilterText).not.toContain('= "ID"');

        const taskCompiled = CompileRecordGrantAccessPredicate({
            Entity: task,
            Policies: [],
            AllEntities: allEntities,
            Operation: 'Update',
            CoreSchema: '__mj',
        });
        expect(taskCompiled.HasContainmentClosure).toBe(true);
        expect(taskCompiled.SqlServerFilterText).toContain('[rag].[CanUpdate] = 1');
        expect(taskCompiled.SqlServerFilterText).toContain(`[rhc_p].[EntityID] = '${TASK_ID.toUpperCase()}'`);
        expect(taskCompiled.PostgresFilterText).toContain('rag."CanUpdate" = TRUE');

        const paymentAnalysis = ClassifyRLSFilterRecord(
            new RowLevelSecurityFilterInfo({
                ID: 'ffffffff-2222-4222-8222-222222222201',
                Name: 'DealPayment Native',
                FilterText: paymentCompiled.SqlServerFilterText,
                PlatformVariants: JSON.stringify({
                    FilterText: { postgresql: paymentCompiled.PostgresFilterText },
                }),
            }),
            [dealPayment],
            builtCatalog,
            undefined,
            [
                new EntityPermissionInfo({
                    EntityID: DEAL_PAYMENT_ID,
                    RoleID: TEST_ROLE_ID,
                    CanRead: true,
                }),
            ]
        );
        expect(paymentAnalysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(paymentAnalysis.Platforms.postgresql.Layer).toBe('Native');

        const taskAnalysis = ClassifyRLSFilterRecord(
            new RowLevelSecurityFilterInfo({
                ID: 'ffffffff-2222-4222-8222-222222222202',
                Name: 'Task Native',
                FilterText: taskCompiled.SqlServerFilterText,
                PlatformVariants: JSON.stringify({
                    FilterText: { postgresql: taskCompiled.PostgresFilterText },
                }),
            }),
            [task],
            builtCatalog
        );
        expect(taskAnalysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(taskAnalysis.Platforms.postgresql.Layer).toBe('Native');
    });

    it('B1: qualifies self-anchored columns named RecordUUID / RecordID to prevent rag.RecordUUID shadowing across TVFs, PG, and View wrappers', () => {
        const allEntities = buildCatalogEntities();
        const RECORD_ARTIFACT_ID = 'aaaaaaaa-1111-4111-8111-111111111199';
        const recordArtifact = buildEntity({
            ID: RECORD_ARTIFACT_ID,
            Name: 'MJ: Record Artifacts',
            SchemaName: '__mj',
            BaseTable: 'RecordArtifact',
            BaseView: 'vwRecordArtifacts',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'EntityID' },
                { Name: 'RecordID', Type: 'nvarchar' },
                { Name: 'RecordUUID' },
            ],
        });
        const entitiesWithArtifact = [...allEntities, recordArtifact];
        const builtCatalog = BuildRLSFilterCatalogFromMetadata(entitiesWithArtifact);

        const artifactSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: RECORD_ARTIFACT_ID,
            LinkTableSchema: '__mj',
            LinkTableName: 'RecordArtifact',
            IsSelfAnchoredLink: true,
            TargetEntityIDColumn: 'EntityID',
            TargetRecordIDColumn: 'RecordID',
            TargetRecordUUIDColumn: 'RecordUUID',
            UseContainmentOnAnchor: false,
        };
        const generated = GeneratePolymorphicAttachmentFilter(artifactSpec);

        // Critical B1 invariant: NEVER emit the tautology [rag].[RecordUUID] = [RecordUUID] or rag."RecordUUID" = "RecordUUID"!
        expect(generated.SqlServerFilterText).not.toMatch(/\[rag\]\.\[RecordUUID\]\s*=\s*\[RecordUUID\]/);
        expect(generated.PostgresFilterText).not.toMatch(/rag\."RecordUUID"\s*=\s*"RecordUUID"/);
        expect(generated.SqlServerFilterText).toContain('[rag].[RecordUUID] = [RecordArtifact].[RecordUUID]');
        expect(generated.PostgresFilterText).toContain('rag."RecordUUID" = "RecordArtifact"."RecordUUID"');
        expect(generated.SqlServerFilterText).toContain('[rhc_p].[DescendantUUID] = [RecordArtifact].[RecordUUID]');
        expect(generated.PostgresFilterText).toContain('rhc_p."DescendantUUID" = "RecordArtifact"."RecordUUID"');

        const filterInfo = new RowLevelSecurityFilterInfo({
            ID: 'ffffffff-3333-4333-8333-333333333301',
            Name: 'RecordArtifact Self-Anchored Native Filter',
            FilterText: generated.SqlServerFilterText,
            PlatformVariants: generated.PlatformVariantsJSON,
        });
        const analysis = ClassifyRLSFilterRecord(filterInfo, [recordArtifact], builtCatalog);
        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');

        // Verify SQL Server TVF rewrites [RecordArtifact].[RecordUUID] -> @RecordUUID cleanly
        const ssDriver = new SQLServerRLSEnforcementDriver();
        const ssPlan = GenerateEntityRLSEnforcementPlan(
            ssDriver,
            recordArtifact,
            [new EntityPermissionInfo({ EntityID: RECORD_ARTIFACT_ID, RoleID: TEST_ROLE_ID, CanRead: true, ReadRLSFilterID: filterInfo.ID })],
            new Map([[filterInfo.ID, filterInfo]]),
            builtCatalog,
            { Mode: 'all' }
        );
        expect(ssPlan.EnforcementDDL).toContain('[rag].[RecordUUID] = @RecordUUID');
        expect(ssPlan.EnforcementDDL).toContain('[rhc_p].[DescendantUUID] = @RecordUUID');

        // Verify View wrapper fallback rewrites [RecordArtifact].[RecordUUID] to [__mj_rls_outer__].[RecordUUID] on both dialects
        const ssViewDDL = ssDriver.GenerateViewWrapper(recordArtifact, ssPlan.Rules, { BaseViewSelectSQL: 'SELECT * FROM [__mj].[RecordArtifact]' });
        expect(ssViewDDL).toContain('[rag].[RecordUUID] = [__mj_rls_outer__].[RecordUUID]');

        const pgDriver = new PostgreSQLRLSEnforcementDriver();
        const pgPlan = GenerateEntityRLSEnforcementPlan(
            pgDriver,
            recordArtifact,
            [new EntityPermissionInfo({ EntityID: RECORD_ARTIFACT_ID, RoleID: TEST_ROLE_ID, CanRead: true, ReadRLSFilterID: filterInfo.ID })],
            new Map([[filterInfo.ID, filterInfo]]),
            builtCatalog,
            { Mode: 'all' }
        );
        const pgViewDDL = pgDriver.GenerateViewWrapper(recordArtifact, pgPlan.Rules, { BaseViewSelectSQL: 'SELECT * FROM "__mj"."RecordArtifact"' });
        expect(pgViewDDL).toContain('rag."RecordUUID" = "__mj_rls_outer__"."RecordUUID"');

        // Reserved inner alias collision must throw
        expect(() =>
            GeneratePolymorphicAttachmentFilter({
                ...artifactSpec,
                LinkTableName: 'rag',
            })
        ).toThrow(/collides with an internal predicate alias/i);
    });

    it('B3/B5: rejects invalid UUIDs, malicious LegacyRowFilterTargets / TableAliases, and preserves string PK normalization parity as Native/Native', () => {
        const allEntities = buildCatalogEntities();
        const builtCatalog = BuildRLSFilterCatalogFromMetadata(allEntities);

        expect(() =>
            GeneratePolymorphicAttachmentFilter({
                AnchorEntityID: 'not-a-uuid',
                LinkTableSchema: '__mj',
                LinkTableName: 'ActivityLink',
                LinkFKColumn: 'ActivityID',
                TargetEntityIDColumn: 'EntityID',
                TargetRecordIDColumn: 'RecordID',
                TargetRecordUUIDColumn: 'RecordUUID',
            })
        ).toThrow(/invalid AnchorEntityID/i);

        expect(() =>
            GeneratePolymorphicAttachmentFilter({
                AnchorEntityID: ACTIVITY_ID,
                LinkTableSchema: '__mj',
                LinkTableName: 'ActivityLink',
                LinkFKColumn: 'ActivityID',
                TargetEntityIDColumn: 'EntityID',
                TargetRecordIDColumn: 'RecordID',
                TargetRecordUUIDColumn: 'RecordUUID',
                LegacyRowFilterTargets: [
                    {
                        EntityID: EXT_LEGACY_ID,
                        SchemaName: 'billing',
                        BaseTable: 'Invoice',
                        PrimaryKeyColumn: 'ID',
                        SqlServerReadFilterSQL: `[lt_0].[ID] IS NOT NULL; DROP TABLE [__mj].[User]; --`,
                        PostgresReadFilterSQL: `lt_0."ID" IS NOT NULL`,
                    },
                ],
            })
        ).toThrow(/LegacyRowFilterTargets\[0\]/);

        // Tampered DB JSON in PlatformVariants._meta.templateSpec must be rejected by CheckPolymorphicAttachmentTemplates
        const cleanFilter = GeneratePolymorphicAttachmentFilter({
            AnchorEntityID: ACTIVITY_ID,
            LinkTableSchema: '__mj_BizAppsCommon',
            LinkTableName: 'ActivityLink',
            LinkFKColumn: 'ActivityID',
            TargetEntityIDColumn: 'EntityID',
            TargetRecordIDColumn: 'RecordID',
            TargetRecordUUIDColumn: 'RecordUUID',
        });
        const parsedVariants = JSON.parse(cleanFilter.PlatformVariantsJSON) as {
            FilterText: { postgresql: string };
            _meta: { templateSpec: Record<string, unknown> };
        };
        parsedVariants._meta.templateSpec.LegacyRowFilterTargets = [
            {
                EntityID: EXT_LEGACY_ID,
                SchemaName: 'billing',
                BaseTable: 'Invoice',
                PrimaryKeyColumn: 'ID',
                SqlServerReadFilterSQL: `1=1; DELETE FROM __mj.User`,
                PostgresReadFilterSQL: `1=1`,
            },
        ];
        const tamperedReport = CheckPolymorphicAttachmentTemplates([
            {
                ID: 'ffffffff-4444-4444-8444-444444444401',
                Name: 'Tampered Embedded Legacy SQL',
                FilterText: cleanFilter.SqlServerFilterText,
                PlatformVariants: JSON.stringify(parsedVariants),
            },
        ]);
        expect(tamperedReport.Healthy).toBe(false);
        expect(tamperedReport.Drifted).toHaveLength(1);

        // String-PK entity uses full trim / ID| strip / sha256 canonicalization and classifies Native/Native
        const stringPkEntity = buildEntity({
            ID: 'aaaaaaaa-1111-4111-8111-111111111188',
            Name: 'External Codes',
            SchemaName: 'ext',
            BaseTable: 'ExternalCode',
            BaseView: 'vwExternalCodes',
            Fields: [{ Name: 'Code', Type: 'nvarchar', IsPrimaryKey: true }],
        });
        expect(() =>
            CompileRecordGrantAccessPredicate({
                Entity: stringPkEntity,
                Policies: [],
                AllEntities: [...allEntities, stringPkEntity],
                TableAlias: 'x; DROP TABLE User',
            })
        ).toThrow(/aliases must match/);

        const strCompiled = CompileRecordGrantAccessPredicate({
            Entity: stringPkEntity,
            Policies: [],
            AllEntities: [...allEntities, stringPkEntity],
        });
        expect(strCompiled.SqlServerFilterText).toContain("N'ID|'");
        expect(strCompiled.SqlServerFilterText).toContain('HASHBYTES');
        expect(strCompiled.PostgresFilterText).toContain('sha256(');
        expect(strCompiled.PostgresFilterText).toContain('octet_length(convert_to(');

        const strAnalysis = ClassifyRLSFilterRecord(
            new RowLevelSecurityFilterInfo({
                ID: 'ffffffff-5555-4555-8555-555555555501',
                Name: 'String PK Native Filter',
                FilterText: strCompiled.SqlServerFilterText,
                PlatformVariants: JSON.stringify({ FilterText: { postgresql: strCompiled.PostgresFilterText } }),
            }),
            [stringPkEntity],
            BuildRLSFilterCatalogFromMetadata([...allEntities, stringPkEntity])
        );
        expect(strAnalysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(strAnalysis.Platforms.postgresql.Layer).toBe('Native');
        expect(builtCatalog.Entities.length).toBeGreaterThan(0);
    });

    it('VerifyLiveAnchorCutover blocks cutover when uncovered LegacyRowFilter entities exist and passes when migrated to RecordGrant or covered inline', async () => {
        const spec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: COMMENT_ID,
            LinkTableSchema: '__mj',
            LinkTableName: 'Conversation',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'LinkedEntityID',
            TargetEntityIDColumn: 'LinkedEntityID',
            TargetRecordIDColumn: 'LinkedRecordID',
            TargetRecordUUIDColumn: 'LinkedRecordUUID',
            DirectOwnerField: 'UserID',
        };
        const generated = GeneratePolymorphicAttachmentFilter(spec);
        const anchorEntityRecord = {
            ID: COMMENT_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            RecordAccessModel: 'RecordGrant' as const,
            Status: 'Active' as const,
            VirtualEntity: false,
        };
        const legacyTargetRecord = {
            ID: EXT_LEGACY_ID,
            Name: 'Legacy Invoices',
            SchemaName: 'billing',
            BaseTable: 'Invoice',
            RecordAccessModel: 'LegacyRowFilter' as const,
            Status: 'Active' as const,
            VirtualEntity: false,
        };
        const liveFilterRecord = {
            ID: 'ffffffff-6666-4666-8666-666666666601',
            Name: 'Conversations Attachment Filter',
            FilterText: generated.SqlServerFilterText,
            PlatformVariants: generated.PlatformVariantsJSON,
        };

        // 1. Uncovered LegacyRowFilter target entity MUST block cutover
        const blocked = await VerifyLiveAnchorCutover({
            Platform: 'sqlserver',
            Entities: [anchorEntityRecord, legacyTargetRecord],
            Filters: [liveFilterRecord],
        });
        expect(blocked.CanCutover).toBe(false);
        expect(blocked.LegacyRowFilterEntities).toHaveLength(1);
        expect(blocked.UncoveredTemplates).toHaveLength(1);
        expect(blocked.UncoveredTemplates[0].MissingLegacyEntityNames).toContain('Legacy Invoices');

        // 2. Option (b) inline LegacyRowFilterTargets covering the legacy entity allows cutover cleanly
        const optionB = GeneratePolymorphicAttachmentFilter({
            ...spec,
            LegacyRowFilterTargets: [
                {
                    EntityID: EXT_LEGACY_ID,
                    SchemaName: 'billing',
                    BaseTable: 'Invoice',
                    PrimaryKeyColumn: 'ID',
                    SqlServerReadFilterSQL: `[lt_0].[OwnerID] = '{{UserID}}'`,
                    PostgresReadFilterSQL: `lt_0."OwnerID" = '{{UserID}}'`,
                },
            ],
        });
        const covered = await VerifyLiveAnchorCutover({
            Platform: 'sqlserver',
            Entities: [anchorEntityRecord, legacyTargetRecord],
            Filters: [
                {
                    ...liveFilterRecord,
                    FilterText: optionB.SqlServerFilterText,
                    PlatformVariants: optionB.PlatformVariantsJSON,
                },
            ],
        });
        expect(covered.CanCutover).toBe(true);
        expect(covered.UncoveredTemplates).toHaveLength(0);

        // 3. Flipping target entity to RecordGrant leaves zero LegacyRowFilter entities -> clean without Option (b)
        const flipped = await VerifyLiveAnchorCutover({
            Platform: 'postgresql',
            Entities: [
                anchorEntityRecord,
                { ...legacyTargetRecord, RecordAccessModel: 'RecordGrant' },
            ],
            Filters: [liveFilterRecord],
        });
        expect(flipped.CanCutover).toBe(true);
        expect(flipped.LegacyRowFilterEntities).toHaveLength(0);

        // 4. Infrastructure entity MJ: User Roles with RecordAccessModel='LegacyRowFilter' is excluded by IsRLSHelperViewSourceEntity
        const withUserRolesLegacy = await VerifyLiveAnchorCutover({
            Platform: 'sqlserver',
            Entities: [
                anchorEntityRecord,
                {
                    ID: USER_ROLE_ID,
                    Name: 'MJ: User Roles',
                    SchemaName: '__mj',
                    BaseTable: 'UserRole',
                    RecordAccessModel: 'LegacyRowFilter',
                    Status: 'Active',
                    VirtualEntity: false,
                },
            ],
            Filters: [liveFilterRecord],
        });
        expect(withUserRolesLegacy.CanCutover).toBe(true);
        expect(withUserRolesLegacy.LegacyRowFilterEntities).toHaveLength(0);
    });

    it('supports FolderInheritSpec + DirectNonAnchoredGuardColumns and classifies Native/Native across Conversation and IS-A Comment', () => {
        const PROJECT_ENTITY_ID = 'b7e7dba2-c9c1-4536-b71c-d50cdfe7673a';
        const CONV_ENTITY_ID = '13248f34-2837-ef11-86d4-6045bdee16e6';
        const baseCatalog = buildCatalogEntities();
        const convEnt = new EntityInfo({
            ID: CONV_ENTITY_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
        });
        Object.defineProperty(convEnt, 'Fields', {
            value: [
                { ID: '1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false },
                { ID: '2', Name: 'UserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
                { ID: '3', Name: 'AnchorType', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false },
                { ID: '4', Name: 'LinkedEntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
                { ID: '5', Name: 'LinkedRecordID', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false },
                { ID: '6', Name: 'LinkedRecordUUID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: true, IsComputed: true },
                { ID: '7', Name: 'ProjectID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
                { ID: '8', Name: 'ParentID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
                { ID: '9', Name: 'TypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
                { ID: '10', Name: 'AdditionalData', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false },
            ],
            configurable: true,
        });
        const commentChildEnt = new EntityInfo({
            ID: COMMENT_ID,
            ParentID: CONV_ENTITY_ID,
            Name: 'MJ: Comments',
            SchemaName: '__mj',
            BaseTable: 'Comment',
            BaseView: 'vwComments',
        });
        Object.defineProperty(commentChildEnt, 'Fields', {
            value: [
                { ID: '11', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false },
                { ID: '12', Name: 'CommentTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
            ],
            configurable: true,
        });
        const entities = [...baseCatalog.filter((e) => e.ID !== COMMENT_ID), convEnt, commentChildEnt];
        const catalog = BuildRLSFilterCatalogFromMetadata(entities);

        const generated = GeneratePolymorphicAttachmentFilter({
            AnchorEntityID: CONV_ENTITY_ID,
            LinkTableSchema: '__mj',
            LinkTableName: 'Conversation',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'AnchorType',
            TargetEntityIDColumn: 'LinkedEntityID',
            TargetRecordIDColumn: 'LinkedRecordID',
            TargetRecordUUIDColumn: 'LinkedRecordUUID',
            FolderInheritSpec: {
                FolderEntityID: PROJECT_ENTITY_ID,
                FolderIDColumn: 'ProjectID',
                ParentExclusionColumn: 'ParentID',
                OptInJsonColumn: 'AdditionalData',
                OptInTrueSpellings: ['"inheritFolderAccess":true'],
                ExcludeTypeColumn: 'TypeID',
                ExcludeTypeValue: '09E7A069-DB29-4329-BB29-4DF8CB998D94',
                ExcludeAnchoredColumns: ['AnchorType', 'LinkedEntityID', 'LinkedRecordID'],
            },
        });
        expect(generated.SqlServerFilterText).toContain(`[rag_f].[EntityID] = '${PROJECT_ENTITY_ID.toUpperCase()}'`);
        expect(generated.SqlServerFilterText).toContain(`[rag_f].[PrincipalType] = N'Everyone'`);
        expect(generated.PostgresFilterText).toContain(`rag_f."EntityID" = '${PROJECT_ENTITY_ID.toUpperCase()}'`);

        const filterInfo = new RowLevelSecurityFilterInfo({
            ID: '3b30ec22-0e54-45f1-9f3a-a6b7100662a4',
            Name: 'UI: Accessible Conversations',
            FilterText: generated.SqlServerFilterText,
            PlatformVariants: generated.PlatformVariantsJSON,
        });
        expect(CheckPolymorphicAttachmentTemplates([filterInfo]).Healthy).toBe(true);

        const analysis = ClassifyRLSFilterRecord(filterInfo, [convEnt, commentChildEnt], catalog);
        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');
        expect(analysis.Platforms.sqlserver.RequiredParentJoins).toContain('__mj.Conversation');
    });

    it('supports CollectionMembershipSpec, ExcludeTargetEntityIDs, OuterTableAlias, and end-to-end Native/Native Artifact compilation', () => {
        const ARTIFACT_ENTITY_ID = 'f48d2341-8667-40bb-bca8-87d7f80e16cd';
        const COLLECTION_ENTITY_ID = 'fa0d11d1-4e8d-44d6-8c2b-55eeb3208e3e';
        const baseCatalog = buildCatalogEntities();

        const artifactEnt = new EntityInfo({
            ID: ARTIFACT_ENTITY_ID,
            Name: 'MJ: Artifacts',
            SchemaName: '__mj',
            BaseTable: 'Artifact',
            BaseView: 'vwArtifacts',
        });
        Object.defineProperty(artifactEnt, 'Fields', {
            value: [
                { ID: 'a1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, SQLFullType: 'UNIQUEIDENTIFIER' },
                { ID: 'a2', Name: 'UserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, SQLFullType: 'UNIQUEIDENTIFIER' },
                { ID: 'a3', Name: 'DelegateEntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, SQLFullType: 'UNIQUEIDENTIFIER' },
                { ID: 'a4', Name: 'DelegateRecordID', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, SQLFullType: 'NVARCHAR(450)' },
                { ID: 'a5', Name: 'DelegateRecordUUID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: true, IsComputed: true, SQLFullType: 'UNIQUEIDENTIFIER' },
            ],
            configurable: true,
        });
        const artifactVersionEnt = new EntityInfo({
            ID: '11111111-aaaa-4aaa-8aaa-111111111111',
            Name: 'MJ: Artifact Versions',
            SchemaName: '__mj',
            BaseTable: 'ArtifactVersion',
            BaseView: 'vwArtifactVersions',
        });
        Object.defineProperty(artifactVersionEnt, 'Fields', {
            value: [
                { ID: 'av1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false },
                { ID: 'av2', Name: 'ArtifactID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
            ],
            configurable: true,
        });
        const collectionArtifactEnt = new EntityInfo({
            ID: '11111111-bbbb-4bbb-8bbb-111111111111',
            Name: 'MJ: Collection Artifacts',
            SchemaName: '__mj',
            BaseTable: 'CollectionArtifact',
            BaseView: 'vwCollectionArtifacts',
        });
        Object.defineProperty(collectionArtifactEnt, 'Fields', {
            value: [
                { ID: 'ca1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false },
                { ID: 'ca2', Name: 'CollectionID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
                { ID: 'ca3', Name: 'ArtifactVersionID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
            ],
            configurable: true,
        });

        const allEnts = [...baseCatalog, artifactEnt, artifactVersionEnt, collectionArtifactEnt];
        const catalog = BuildRLSFilterCatalogFromMetadata(allEnts);

        const artifactSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: ARTIFACT_ENTITY_ID,
            DirectOwnerField: 'UserID',
            DirectNonAnchoredGuardColumns: ['DelegateEntityID', 'DelegateRecordID'],
            LinkTableSchema: '__mj',
            LinkTableName: 'Artifact',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'DelegateEntityID',
            TargetEntityIDColumn: 'DelegateEntityID',
            TargetRecordIDColumn: 'DelegateRecordID',
            TargetRecordUUIDColumn: 'DelegateRecordUUID',
            UseContainmentOnAnchor: true,
            ExcludeTargetEntityIDs: [ARTIFACT_ENTITY_ID],
            CollectionMembershipSpec: {
                CollectionEntityID: COLLECTION_ENTITY_ID,
                JunctionSchema: '__mj',
                JunctionTable: 'CollectionArtifact',
                JunctionCollectionIDColumn: 'CollectionID',
                JunctionVersionIDColumn: 'ArtifactVersionID',
                VersionSchema: '__mj',
                VersionTable: 'ArtifactVersion',
                VersionTargetIDColumn: 'ArtifactID',
                IncludeContainmentAncestors: true,
                GuardColumnsAnyNull: ['DelegateEntityID', 'DelegateRecordID'],
            },
        };

        const generated = GeneratePolymorphicAttachmentFilter(artifactSpec);
        expect(generated.SqlServerFilterText).toContain(`[Artifact].[DelegateEntityID] <> '${ARTIFACT_ENTITY_ID.toUpperCase()}'`);
        expect(generated.SqlServerFilterText).toContain(`[rhc_ca].[Depth] > 0`);
        expect(generated.SqlServerFilterText).toContain(`[rag_co].[SourceKind] = N'Owner'`);
        expect(generated.SqlServerFilterText).toContain(`[ca].[CollectionID]`);
        expect(generated.PostgresFilterText).toContain(`"Artifact"."DelegateEntityID" <> '${ARTIFACT_ENTITY_ID.toUpperCase()}'`);
        expect(generated.PostgresFilterText).toContain(`rag_co."SourceKind" = 'Owner'`);

        const filterInfo = new RowLevelSecurityFilterInfo({
            ID: '1b8d8a55-3e1a-4b4e-9a4a-94b1e8800001',
            Name: 'UI: Accessible Artifacts',
            FilterText: generated.SqlServerFilterText,
            PlatformVariants: generated.PlatformVariantsJSON,
        });
        expect(CheckPolymorphicAttachmentTemplates([filterInfo]).Healthy).toBe(true);

        const analysis = ClassifyRLSFilterRecord(filterInfo, [artifactEnt], catalog);
        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');

        const ssDriver = new SQLServerRLSEnforcementDriver();
        const pgDriver = new PostgreSQLRLSEnforcementDriver();
        const perms = [
            new EntityPermissionInfo({
                EntityID: ARTIFACT_ENTITY_ID,
                RoleID: TEST_ROLE_ID,
                Type: 'Allow',
                CanRead: true,
                ReadRLSFilterID: filterInfo.ID,
            }),
        ];
        const filterMap = new Map([[filterInfo.ID, filterInfo]]);
        const ssPlan = GenerateEntityRLSEnforcementPlan(ssDriver, artifactEnt, perms, filterMap, catalog, { Mode: 'all' });
        const pgPlan = GenerateEntityRLSEnforcementPlan(pgDriver, artifactEnt, perms, filterMap, catalog, { Mode: 'all' });
        expect(ssPlan.EffectiveLayer).toBe('Native');
        expect(pgPlan.EffectiveLayer).toBe('Native');
        expect(ssPlan.EnforcementDDL).toContain('@DelegateRecordUUID UNIQUEIDENTIFIER');
        expect(pgPlan.EnforcementDDL).toContain('SECURITY DEFINER');

        // Verify OuterTableAlias + direct junction CollectionMembershipSpec + quote escaping in FolderInheritSpec.ExcludeTypeValue
        const aliasedConv = GeneratePolymorphicAttachmentFilter({
            AnchorEntityID: '13248f34-2837-ef11-86d4-6045bdee16e6',
            DirectOwnerField: 'UserID',
            DirectNonAnchoredGuardColumns: ['AnchorType', 'LinkedEntityID', 'LinkedRecordID'],
            LinkTableSchema: '__mj',
            LinkTableName: 'Conversation',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'AnchorType',
            TargetEntityIDColumn: 'LinkedEntityID',
            TargetRecordIDColumn: 'LinkedRecordID',
            TargetRecordUUIDColumn: 'LinkedRecordUUID',
            OuterTableAlias: 'c',
            FolderInheritSpec: {
                FolderEntityID: 'b7e7dba2-c9c1-4536-b71c-d50cdfe7673a',
                FolderIDColumn: 'ProjectID',
                ParentExclusionColumn: 'ParentID',
                OptInJsonColumn: 'AdditionalData',
                OptInTrueSpellings: ['"inheritFolderAccess":true'],
                ExcludeTypeColumn: 'TypeID',
                ExcludeTypeValue: "type'quoted",
                ExcludeAnchoredColumns: ['AnchorType', 'LinkedEntityID', 'LinkedRecordID'],
            },
        });
        expect(aliasedConv.SqlServerFilterText).toContain('[rag].[RecordUUID] = [c].[ID]');
        expect(aliasedConv.SqlServerFilterText).toContain('[c].[UserID] = ');
        expect(aliasedConv.SqlServerFilterText).toContain('[c].[LinkedRecordUUID]');
        expect(aliasedConv.SqlServerFilterText).toContain(`N'type''quoted'`);
        expect(aliasedConv.PostgresFilterText).toContain(`rag."RecordUUID" = c."ID"`);
        expect(aliasedConv.PostgresFilterText).toContain(`'type''quoted'`);

        // Verify reserved alias collision throws on OuterTableAlias
        expect(() =>
            GeneratePolymorphicAttachmentFilter({
                AnchorEntityID: '13248f34-2837-ef11-86d4-6045bdee16e6',
                LinkTableSchema: '__mj',
                LinkTableName: 'Conversation',
                IsSelfAnchoredLink: true,
                TargetEntityIDColumn: 'LinkedEntityID',
                TargetRecordIDColumn: 'LinkedRecordID',
                TargetRecordUUIDColumn: 'LinkedRecordUUID',
                OuterTableAlias: 'rag_c',
            })
        ).toThrow(/collides with an internal predicate alias/i);
    });

    it('supports factored CheckEntityPermissions LegacyRowFilterTargets, DeferDelegate, RequiredReadableTargetSpec, ExtraAccessBranches, and IsJunctionLinkAnchor cutover', async () => {
        const ARTIFACT_ENTITY_ID = 'f48d2341-8667-40bb-bca8-87d7f80e16cd';
        const COLLECTION_ENTITY_ID = 'fa0d11d1-4e8d-44d6-8c2b-55eeb3208e3e';
        const RECORD_ARTIFACT_ENTITY_ID = 'aaaaaaaa-1111-4111-8111-111111111191';
        const FILE_ENTITY_ID = 'aaaaaaaa-1111-4111-8111-111111111192';
        const FERL_ENTITY_ID = 'aaaaaaaa-1111-4111-8111-111111111193';
        const NOTETAKER_ENTITY_ID = 'aaaaaaaa-1111-4111-8111-111111111194';
        const WORKSPACE_LEGACY_ID = 'aaaaaaaa-1111-4111-8111-111111111195';
        const GRAPH_LEGACY_ID = 'aaaaaaaa-1111-4111-8111-111111111196';
        const UI_GRAPH_FILTER_ID = '462d8750-ff1f-4fec-bf4b-074f1b451481';

        const baseCatalog = buildCatalogEntities();
        const extraEntities = [
            buildEntity({
                ID: ARTIFACT_ENTITY_ID,
                Name: 'MJ: Artifacts',
                SchemaName: '__mj',
                BaseTable: 'Artifact',
                BaseView: 'vwArtifacts',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'UserID' },
                    { Name: 'DelegateEntityID' },
                    { Name: 'DelegateRecordID', Type: 'nvarchar' },
                    { Name: 'DelegateRecordUUID' },
                ],
            }),
            buildEntity({
                ID: RECORD_ARTIFACT_ENTITY_ID,
                Name: 'MJ: Record Artifacts',
                SchemaName: '__mj',
                BaseTable: 'RecordArtifact',
                BaseView: 'vwRecordArtifacts',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'EntityID' },
                    { Name: 'RecordID', Type: 'nvarchar' },
                    { Name: 'RecordUUID' },
                    { Name: 'ArtifactID' },
                ],
            }),
            buildEntity({
                ID: FILE_ENTITY_ID,
                Name: 'MJ: Files',
                SchemaName: '__mj',
                BaseTable: 'File',
                BaseView: 'vwFiles',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            }),
            buildEntity({
                ID: FERL_ENTITY_ID,
                Name: 'MJ: File Entity Record Links',
                SchemaName: '__mj',
                BaseTable: 'FileEntityRecordLink',
                BaseView: 'vwFileEntityRecordLinks',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'FileID' },
                    { Name: 'EntityID' },
                    { Name: 'RecordID', Type: 'nvarchar' },
                    { Name: 'RecordUUID' },
                ],
            }),
            buildEntity({
                ID: GRAPH_LEGACY_ID,
                Name: 'MJ: Graphs',
                SchemaName: '__mj',
                BaseTable: 'Graph',
                BaseView: 'vwGraphs',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            }),
            buildEntity({
                ID: 'aaaaaaaa-1111-4111-8111-111111111197',
                Name: 'MJ: Notetaker Sessions',
                SchemaName: '__mj',
                BaseTable: 'NotetakerSession',
                BaseView: 'vwNotetakerSessions',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'AudioFileID' },
                    { Name: 'VisibilityScope', Type: 'nvarchar' },
                ],
            }),
            buildEntity({
                ID: 'aaaaaaaa-1111-4111-8111-111111111198',
                Name: 'MJ: Artifact Versions',
                SchemaName: '__mj',
                BaseTable: 'ArtifactVersion',
                BaseView: 'vwArtifactVersions',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'ArtifactID' }, { Name: 'FileID' }],
            }),
            buildEntity({
                ID: 'aaaaaaaa-1111-4111-8111-11111111119a',
                Name: 'MJ: Collection Artifacts',
                SchemaName: '__mj',
                BaseTable: 'CollectionArtifact',
                BaseView: 'vwCollectionArtifacts',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'CollectionID' }, { Name: 'ArtifactVersionID' }],
            }),
            buildEntity({
                ID: 'aaaaaaaa-1111-4111-8111-111111111199',
                Name: 'MJ: AI Agent Sessions',
                SchemaName: '__mj',
                BaseTable: 'AIAgentSession',
                BaseView: 'vwAIAgentSessions',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'RecordingFileID' }, { Name: 'UserID' }],
            }),
        ];
        const catalog = BuildRLSFilterCatalogFromMetadata([...baseCatalog, ...extraEntities]);

        const artifactSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: ARTIFACT_ENTITY_ID,
            DirectOwnerField: 'UserID',
            DirectNonAnchoredGuardColumns: ['DelegateEntityID', 'DelegateRecordID'],
            LinkTableSchema: '__mj',
            LinkTableName: 'Artifact',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'DelegateEntityID',
            TargetEntityIDColumn: 'DelegateEntityID',
            TargetRecordIDColumn: 'DelegateRecordID',
            TargetRecordUUIDColumn: 'DelegateRecordUUID',
            UseContainmentOnAnchor: true,
            ExcludeTargetEntityIDs: [ARTIFACT_ENTITY_ID, RECORD_ARTIFACT_ENTITY_ID, FERL_ENTITY_ID],
            CollectionMembershipSpec: {
                CollectionEntityID: COLLECTION_ENTITY_ID,
                JunctionSchema: '__mj',
                JunctionTable: 'CollectionArtifact',
                JunctionCollectionIDColumn: 'CollectionID',
                JunctionVersionIDColumn: 'ArtifactVersionID',
                VersionSchema: '__mj',
                VersionTable: 'ArtifactVersion',
                VersionTargetIDColumn: 'ArtifactID',
                IncludeContainmentAncestors: true,
                GuardColumnsAnyNull: ['DelegateEntityID', 'DelegateRecordID'],
                DeferDelegate: {
                    DelegateEntityIDColumn: 'DelegateEntityID',
                    DelegateRecordUUIDColumn: 'DelegateRecordUUID',
                    DelegateEntityID: NOTETAKER_ENTITY_ID,
                    TargetSchema: '__mj',
                    TargetTable: 'NotetakerSession',
                    TargetPKColumn: 'ID',
                    VisibilityField: 'VisibilityScope',
                    DeferValues: ['Shared'],
                },
            },
            LegacyRowFilterTargets: [
                {
                    EntityID: WORKSPACE_LEGACY_ID,
                    SchemaName: '__mj',
                    BaseTable: 'Workspace',
                    PrimaryKeyColumn: 'ID',
                    CheckEntityPermissions: true,
                    RoleFilters: [],
                },
                {
                    EntityID: GRAPH_LEGACY_ID,
                    SchemaName: '__mj',
                    BaseTable: 'Graph',
                    PrimaryKeyColumn: 'ID',
                    CheckEntityPermissions: true,
                    RoleFilters: [
                        {
                            FilterID: UI_GRAPH_FILTER_ID,
                            SqlServerReadFilterSQL: `[lt_1_0].[UserID] = '{{UserID}}'`,
                            PostgresReadFilterSQL: `lt_1_0."UserID" = '{{UserID}}'`,
                        },
                    ],
                },
            ],
        };

        const genArt = GeneratePolymorphicAttachmentFilter(artifactSpec);
        expect(genArt.SqlServerFilterText).toContain(`[ns_d].[VisibilityScope] = N'Shared'`);
        expect(genArt.SqlServerFilterText).toContain(`[ep_l].[ReadRLSFilterID] IS NULL`);
        expect(genArt.SqlServerFilterText).toContain(`[ep_l].[ReadRLSFilterID] = '${UI_GRAPH_FILTER_ID.toUpperCase()}'`);
        expect(genArt.SqlServerFilterText).toContain(`[epd_l].[Type] = N'Deny'`);

        const artFilterInfo = new RowLevelSecurityFilterInfo({
            ID: '4a10f2e1-6c11-4a10-9f11-111111110001',
            Name: 'UI: Accessible Artifacts',
            FilterText: genArt.SqlServerFilterText,
            PlatformVariants: genArt.PlatformVariantsJSON,
        });
        expect(CheckPolymorphicAttachmentTemplates([artFilterInfo]).Healthy).toBe(true);

        const recArtSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: RECORD_ARTIFACT_ENTITY_ID,
            LinkTableSchema: '__mj',
            LinkTableName: 'RecordArtifact',
            IsSelfAnchoredLink: true,
            IsJunctionLinkAnchor: true,
            TargetEntityIDColumn: 'EntityID',
            TargetRecordIDColumn: 'RecordID',
            TargetRecordUUIDColumn: 'RecordUUID',
            ExcludeTargetEntityIDs: [RECORD_ARTIFACT_ENTITY_ID, FERL_ENTITY_ID],
            LegacyRowFilterTargets: artifactSpec.LegacyRowFilterTargets,
            RequiredReadableTargetSpec: {
                FKColumn: 'ArtifactID',
                TargetSchema: '__mj',
                TargetTable: 'Artifact',
                TargetPKColumn: 'ID',
                TargetAlias: 'a_ra',
                TargetSpec: artifactSpec,
            },
        };
        const genRecArt = GeneratePolymorphicAttachmentFilter(recArtSpec);
        expect(genRecArt.SqlServerFilterText).not.toContain(`[rag].[EntityID] = '${RECORD_ARTIFACT_ENTITY_ID.toUpperCase()}'`);
        expect(genRecArt.SqlServerFilterText).toContain(`[a_ra].[ID] = [RecordArtifact].[ArtifactID]`);

        const recArtFilter = new RowLevelSecurityFilterInfo({
            ID: '4a10f2e1-6c11-4a10-9f11-111111110008',
            Name: 'UI: Accessible Record Artifacts',
            FilterText: genRecArt.SqlServerFilterText,
            PlatformVariants: genRecArt.PlatformVariantsJSON,
        });
        expect(CheckPolymorphicAttachmentTemplates([recArtFilter]).Healthy).toBe(true);

        const fileSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: FILE_ENTITY_ID,
            AnchorTableName: 'File',
            LinkTableSchema: '__mj',
            LinkTableName: 'FileEntityRecordLink',
            LinkFKColumn: 'FileID',
            IsSelfAnchoredLink: false,
            TargetEntityIDColumn: 'EntityID',
            TargetRecordIDColumn: 'RecordID',
            TargetRecordUUIDColumn: 'RecordUUID',
            ExcludeTargetEntityIDs: [RECORD_ARTIFACT_ENTITY_ID, FERL_ENTITY_ID],
            LegacyRowFilterTargets: artifactSpec.LegacyRowFilterTargets,
            ExtraAccessBranches: [
                {
                    Kind: 'NestedAttachmentTarget',
                    OuterMatchColumn: 'ID',
                    TargetSchema: '__mj',
                    TargetTable: 'Artifact',
                    TargetAlias: 'a_f',
                    TargetPKColumn: 'ID',
                    ViaSingleJoin: {
                        SchemaName: '__mj',
                        TableName: 'ArtifactVersion',
                        Alias: 'av_f',
                        OuterFKColumn: 'FileID',
                        TargetFKColumn: 'ArtifactID',
                    },
                    TargetSpec: artifactSpec,
                },
                {
                    Kind: 'RecordGrantTarget',
                    OuterMatchColumn: 'ID',
                    TargetSchema: '__mj',
                    TargetTable: 'NotetakerSession',
                    TargetAlias: 'ns_f',
                    TargetPKColumn: 'ID',
                    TargetFKColumn: 'AudioFileID',
                    TargetEntityID: NOTETAKER_ENTITY_ID,
                },
                {
                    Kind: 'OwnerChain',
                    OuterMatchColumn: 'ID',
                    OwnerColumn: 'UserID',
                    Hops: [
                        {
                            SchemaName: '__mj',
                            TableName: 'AIAgentSession',
                            Alias: 'aas_f',
                            MatchLeftColumn: 'RecordingFileID',
                        },
                    ],
                },
            ],
        };
        const genFile = GeneratePolymorphicAttachmentFilter(fileSpec);
        expect(genFile.SqlServerFilterText).toContain(`[av_f].[FileID]`);
        expect(genFile.SqlServerFilterText).toContain(`[ns_f].[AudioFileID]`);
        expect(genFile.SqlServerFilterText).toContain(`[aas_f].[RecordingFileID]`);

        const fileFilter = new RowLevelSecurityFilterInfo({
            ID: '4a10f2e1-6c11-4a10-9f11-11111111000a',
            Name: 'UI: Accessible Files',
            FilterText: genFile.SqlServerFilterText,
            PlatformVariants: genFile.PlatformVariantsJSON,
        });
        expect(CheckPolymorphicAttachmentTemplates([fileFilter]).Healthy).toBe(true);

        const recArtAnalysis = ClassifyRLSFilterRecord(
            recArtFilter,
            [extraEntities.find((e) => e.ID === RECORD_ARTIFACT_ENTITY_ID)!],
            catalog
        );
        expect(recArtAnalysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(recArtAnalysis.Platforms.postgresql.Layer).toBe('Native');

        const fileAnalysis = ClassifyRLSFilterRecord(
            fileFilter,
            [extraEntities.find((e) => e.ID === FILE_ENTITY_ID)!],
            catalog
        );
        expect(fileAnalysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(fileAnalysis.Platforms.postgresql.Layer).toBe('Native');

        // Verify VerifyLiveAnchorCutover: IsJunctionLinkAnchor keeps RecordArtifact valid in LegacyRowFilter,
        // ExcludeTargetEntityIDs exempts RecordArtifact & FileEntityRecordLink, while an uncovered external
        // LegacyRowFilter entity still fails cutover!
        const liveEntities = [
            { ID: ARTIFACT_ENTITY_ID, Name: 'MJ: Artifacts', SchemaName: '__mj', BaseTable: 'Artifact', RecordAccessModel: 'RecordGrant' as const, Status: 'Active' as const, VirtualEntity: false },
            { ID: RECORD_ARTIFACT_ENTITY_ID, Name: 'MJ: Record Artifacts', SchemaName: '__mj', BaseTable: 'RecordArtifact', RecordAccessModel: 'LegacyRowFilter' as const, Status: 'Active' as const, VirtualEntity: false },
            { ID: FERL_ENTITY_ID, Name: 'MJ: File Entity Record Links', SchemaName: '__mj', BaseTable: 'FileEntityRecordLink', RecordAccessModel: 'LegacyRowFilter' as const, Status: 'Active' as const, VirtualEntity: false },
            { ID: WORKSPACE_LEGACY_ID, Name: 'MJ: Workspaces', SchemaName: '__mj', BaseTable: 'Workspace', RecordAccessModel: 'LegacyRowFilter' as const, Status: 'Active' as const, VirtualEntity: false },
            { ID: GRAPH_LEGACY_ID, Name: 'MJ: Graphs', SchemaName: '__mj', BaseTable: 'Graph', RecordAccessModel: 'LegacyRowFilter' as const, Status: 'Active' as const, VirtualEntity: false },
        ];
        const cutoverOk = await VerifyLiveAnchorCutover({
            Platform: 'sqlserver',
            Entities: liveEntities,
            Filters: [artFilterInfo, recArtFilter],
        });
        expect(cutoverOk.CanCutover).toBe(true);

        const cutoverBlocked = await VerifyLiveAnchorCutover({
            Platform: 'sqlserver',
            Entities: [
                ...liveEntities,
                { ID: EXT_LEGACY_ID, Name: 'Caliber Deals', SchemaName: 'caliber', BaseTable: 'Deal', RecordAccessModel: 'LegacyRowFilter' as const, Status: 'Active' as const, VirtualEntity: false },
            ],
            Filters: [artFilterInfo, recArtFilter],
        });
        expect(cutoverBlocked.CanCutover).toBe(false);
        expect(cutoverBlocked.UncoveredTemplates[0].MissingLegacyEntityNames).toContain('Caliber Deals');
    });

    describe('LinkPaths', () => {
        const ARTIFACT_ENTITY_ID = 'eeeeeeee-1111-4111-8111-1111111111f1';
        const PG_ARTIFACT_ENTITY_ID = 'eeeeeeee-1111-4111-8111-1111111111f2';
        const RENDITION_ENTITY_ID = 'eeeeeeee-1111-4111-8111-1111111111f5';
        const PG_RENDITION_ENTITY_ID = 'eeeeeeee-1111-4111-8111-1111111111f6';
        const RENDITION_FILTER_ID = 'eeeeeeee-1111-4111-8111-1111111111f7';
        const versionPath: PolymorphicLinkPath = {
            Hops: [{ SchemaName: '__mj', TableName: 'ArtifactVersion', Alias: 'av_f', MatchColumn: 'FileID', NextColumns: ['ArtifactID'] }],
        };
        const linkHop: PolymorphicLinkHop = {
            SchemaName: '__mj',
            TableName: 'FileEntityRecordLink',
            Alias: 'ferl_f',
            MatchColumn: 'FileID',
            NextColumns: ['RecordUUID'],
            FilterColumn: 'EntityID',
            FilterUUID: ARTIFACT_ENTITY_ID,
            PostgresFilterUUID: PG_ARTIFACT_ENTITY_ID,
        };
        const gatedPath: PolymorphicLinkPath = {
            Hops: [
                { ...linkHop, Alias: 'ferl_r', FilterUUID: RENDITION_ENTITY_ID, PostgresFilterUUID: PG_RENDITION_ENTITY_ID },
                {
                    SchemaName: '__mj',
                    TableName: 'ArtifactRendition',
                    Alias: 'ar_r',
                    MatchColumn: 'ID',
                    NextColumns: ['SourceArtifactVersionID', 'OutputArtifactVersionID'],
                },
                { SchemaName: '__mj', TableName: 'ArtifactVersion', Alias: 'av_r', MatchColumn: 'ID', NextColumns: ['ArtifactID'] },
            ],
            RoleGate: { EntityID: RENDITION_ENTITY_ID, PostgresEntityID: PG_RENDITION_ENTITY_ID, ReadRLSFilterID: RENDITION_FILTER_ID },
        };
        const allPaths = [versionPath, { Hops: [linkHop] }, gatedPath];
        const linkTable = {
            LinkTableSchema: '__mj',
            LinkTableName: 'ArtifactLink',
            LinkFKColumn: 'ArtifactID',
            TargetEntityIDColumn: 'EntityID',
            TargetRecordIDColumn: 'RecordID',
            TargetRecordUUIDColumn: 'RecordUUID',
        };
        type NestedBranch = Extract<NonNullable<PolymorphicAttachmentFilterSpec['ExtraAccessBranches']>[number], { Kind: 'NestedAttachmentTarget' }>;
        const fileSpec = (overrides: Partial<NestedBranch>): PolymorphicAttachmentFilterSpec => ({
            ...linkTable,
            AnchorEntityID: 'eeeeeeee-1111-4111-8111-1111111111f3',
            AnchorTableName: 'File',
            LinkTableName: 'FileEntityRecordLink',
            LinkFKColumn: 'FileID',
            ExtraAccessBranches: [
                {
                    Kind: 'NestedAttachmentTarget',
                    OuterMatchColumn: 'ID',
                    TargetSchema: '__mj',
                    TargetTable: 'Artifact',
                    TargetAlias: 'a_f',
                    TargetPKColumn: 'ID',
                    LinkPaths: allPaths,
                    TargetSpec: { ...linkTable, AnchorEntityID: ARTIFACT_ENTITY_ID },
                    ...overrides,
                },
            ],
        });
        const storedFilter = (generated: ReturnType<typeof GeneratePolymorphicAttachmentFilter>, platformVariants: string): RowLevelSecurityFilterInfo =>
            new RowLevelSecurityFilterInfo({
                ID: '4a10f2e1-6c11-4a10-9f11-1111111100f4',
                Name: 'Link paths',
                FilterText: generated.SqlServerFilterText,
                PlatformVariants: platformVariants,
            });

        const grantReads = (sql: string): number => sql.split('RecordAccessGrant').length - 1;

        it('writes the target rule once on PostgreSQL, however many paths there are', () => {
            const combined = GeneratePolymorphicAttachmentFilter(fileSpec({})).PostgresFilterText;
            const single = GeneratePolymorphicAttachmentFilter(fileSpec({ LinkPaths: [versionPath] })).PostgresFilterText;

            expect(combined).toContain(
                `FROM (SELECT COALESCE(av_f_rows."OuterID", ferl_f_rows."OuterID", ferl_r_rows."OuterID") AS "OuterID",` +
                    ` COALESCE(av_f_rows."TargetID", ferl_f_rows."TargetID", ferl_r_rows."TargetID") AS "TargetID"` +
                    ` FROM (SELECT av_f."FileID" AS "OuterID", av_f."ArtifactID" AS "TargetID" FROM "__mj"."ArtifactVersion" AS av_f WHERE av_f."FileID" IS NOT NULL) AS av_f_rows` +
                    ` FULL JOIN (SELECT ferl_f."FileID" AS "OuterID", ferl_f."RecordUUID" AS "TargetID" FROM "__mj"."FileEntityRecordLink" AS ferl_f` +
                    ` WHERE ferl_f."FileID" IS NOT NULL AND ferl_f."EntityID" = '${PG_ARTIFACT_ENTITY_ID.toUpperCase()}') AS ferl_f_rows ON 1 = 0` +
                    ` FULL JOIN (SELECT ferl_r."FileID" AS "OuterID", av_r."ArtifactID" AS "TargetID" FROM "__mj"."FileEntityRecordLink" AS ferl_r` +
                    ` INNER JOIN "__mj"."ArtifactRendition" AS ar_r ON ar_r."ID" = ferl_r."RecordUUID"` +
                    ` INNER JOIN "__mj"."ArtifactVersion" AS av_r ON av_r."ID" IN (ar_r."SourceArtifactVersionID", ar_r."OutputArtifactVersionID")` +
                    ` WHERE ferl_r."FileID" IS NOT NULL AND ferl_r."EntityID" = '${PG_RENDITION_ENTITY_ID.toUpperCase()}'`
            );
            expect(combined).toContain(`AS ferl_r_rows ON 1 = 0) AS a_f_link INNER JOIN "__mj"."Artifact" AS a_f ON a_f."ID" = a_f_link."TargetID"`);
            expect(grantReads(combined)).toBe(grantReads(single));
        });

        it('writes one branch per path on SQL Server, the same as separate branches', () => {
            const combined = GeneratePolymorphicAttachmentFilter(fileSpec({})).SqlServerFilterText;
            const [branch] = fileSpec({}).ExtraAccessBranches as NestedBranch[];
            const separate = GeneratePolymorphicAttachmentFilter({
                ...fileSpec({}),
                ExtraAccessBranches: allPaths.map((path) => ({ ...branch, LinkPaths: [path] })),
            }).SqlServerFilterText;

            expect(combined).toBe(separate);
            expect(combined).not.toContain('FULL JOIN');
            expect(combined).toContain(`[ferl_f].[EntityID] = '${ARTIFACT_ENTITY_ID.toUpperCase()}'`);
        });

        it('applies the role gate with the same conditions as a LegacyRowFilterTargets entry', () => {
            const gated = GeneratePolymorphicAttachmentFilter(fileSpec({ LinkPaths: [gatedPath] }));
            const legacy = GeneratePolymorphicAttachmentFilter({
                ...fileSpec({ LinkPaths: [versionPath] }),
                LegacyRowFilterTargets: [
                    {
                        EntityID: RENDITION_ENTITY_ID,
                        PostgresEntityID: PG_RENDITION_ENTITY_ID,
                        SchemaName: '__mj',
                        BaseTable: 'ArtifactRendition',
                        PrimaryKeyColumn: 'ID',
                        CheckEntityPermissions: true,
                        RoleFilters: [{ FilterID: RENDITION_FILTER_ID, SqlServerReadFilterSQL: '1 = 1', PostgresReadFilterSQL: '1 = 1' }],
                    },
                ],
            });
            const pgEntity = `'${PG_RENDITION_ENTITY_ID.toUpperCase()}'`;
            // From the first "no role denies" test to the end of the "a role allows" test, minus names.
            const gateSql = gated.PostgresFilterText.slice(gated.PostgresFilterText.indexOf('NOT EXISTS (SELECT 1 FROM "__mj"."EntityPermission" AS epd_g'));
            const legacySql = legacy.PostgresFilterText.slice(legacy.PostgresFilterText.indexOf('NOT EXISTS (SELECT 1 FROM "__mj"."EntityPermission" AS epd_l'));
            const shared = legacySql.slice(0, legacySql.indexOf(`<> 'Deny')`) + `<> 'Deny')`.length);

            expect(shared.length).toBeGreaterThan(300);
            expect(gateSql.startsWith(shared.replaceAll('al."EntityID"', pgEntity).replaceAll('_l.', '_g.').replaceAll('_l ', '_g '))).toBe(true);
            expect(gated.PostgresFilterText).toContain(
                `EXISTS (SELECT 1 FROM "__mj"."Entity" AS te_g WHERE te_g."ID" = ${pgEntity} AND te_g."RecordAccessModel" = 'LegacyRowFilter')`
            );
            expect(gated.PostgresFilterText).toContain(`ep_g."ReadRLSFilterID" = '${RENDITION_FILTER_ID.toUpperCase()}'`);
            expect(gated.SqlServerFilterText).toContain(`[ep_g].[EntityID] = '${RENDITION_ENTITY_ID.toUpperCase()}'`);
        });

        it('generates filters that the save-time screen accepts', () => {
            const generated = GeneratePolymorphicAttachmentFilter(fileSpec({}));
            expect(ScreenRoleRowFilterText(generated.SqlServerFilterText)).toEqual([]);
            expect(ScreenRoleRowFilterText(generated.PostgresFilterText)).toEqual([]);
        });

        it('keeps the paths and their role gate when a stored template is read back', () => {
            const generated = GeneratePolymorphicAttachmentFilter(fileSpec({}));
            expect(CheckPolymorphicAttachmentTemplates([storedFilter(generated, generated.PlatformVariantsJSON)]).Healthy).toBe(true);
        });

        it('reports a stored template whose role gate was removed or damaged', () => {
            const generated = GeneratePolymorphicAttachmentFilter(fileSpec({}));
            const damaged = generated.PlatformVariantsJSON.replace(`"ReadRLSFilterID":"${RENDITION_FILTER_ID.toUpperCase()}"`, '"ReadRLSFilterID":7');
            expect(damaged).not.toBe(generated.PlatformVariantsJSON);
            expect(CheckPolymorphicAttachmentTemplates([storedFilter(generated, damaged)]).Healthy).toBe(false);
        });

        it('refuses paths it cannot combine or that are not safe', () => {
            const generate = (overrides: Partial<NestedBranch>) => () => GeneratePolymorphicAttachmentFilter(fileSpec(overrides));
            expect(generate({ DirectMatchColumns: ['FileID'] })).toThrow(/LinkPaths cannot be combined/);
            expect(generate({ LinkPaths: [] })).toThrow(/at least one match\/join path/);
            expect(generate({ LinkPaths: [{ Hops: [] }] })).toThrow(/LinkPaths\[0\]\.Hops must contain at least one hop/);
            expect(generate({ LinkPaths: [{ Hops: [{ ...linkHop, NextColumns: [] }] }] })).toThrow(/NextColumns must name exactly one column/);
            expect(generate({ LinkPaths: [{ Hops: [{ ...linkHop, NextColumns: ['RecordUUID', 'EntityID'] }] }] })).toThrow(/exactly one column/);
            expect(generate({ LinkPaths: [{ Hops: [{ ...linkHop, NextColumns: ['a; DROP'] }] }] })).toThrow();
            expect(generate({ LinkPaths: [{ Hops: [{ ...linkHop, FilterUUID: 'nope' }] }] })).toThrow(/LinkPaths\[0\]\.Hops\[0\]\.FilterUUID/);
            expect(generate({ LinkPaths: [{ Hops: [{ ...linkHop, FilterColumn: null }] }] })).toThrow(/must both be set/);
            expect(generate({ LinkPaths: [{ Hops: [{ ...linkHop, TableName: 'x]; DROP' }] }] })).toThrow();
            expect(generate({ LinkPaths: [{ ...gatedPath, RoleGate: { ...gatedPath.RoleGate!, ReadRLSFilterID: 'nope' } }] })).toThrow(
                /RoleGate\.ReadRLSFilterID/
            );
        });
    });

    it('supports Operation Update/Delete/Share (omitting DeferDelegate on non-Read), Mode=CreateOwnOrEditableDelegate, multi-FK CatalogReadCheck, and stable Read hashes', () => {
        const allEntities = buildCatalogEntities();
        const extraEntities: EntityInfo[] = [
            ...allEntities,
            buildEntity({
                ID: 'eeeeeeee-1111-4111-8111-111111111101',
                Name: 'MJ: Artifacts',
                SchemaName: '__mj',
                BaseTable: 'Artifact',
                BaseView: 'vwArtifacts',
                HasContainmentClosure: true,
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'UserID' },
                    { Name: 'DelegateEntityID' },
                    { Name: 'DelegateRecordID', Type: 'nvarchar' },
                    { Name: 'DelegateRecordUUID' },
                ],
            }),
            buildEntity({
                ID: 'eeeeeeee-2222-4222-8222-111111111102',
                Name: 'MJ: Collections',
                SchemaName: '__mj',
                BaseTable: 'Collection',
                BaseView: 'vwCollections',
                HasContainmentClosure: true,
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            }),
            buildEntity({
                ID: 'eeeeeeee-3333-4333-8333-111111111103',
                Name: 'MJ: Collection Artifacts',
                SchemaName: '__mj',
                BaseTable: 'CollectionArtifact',
                BaseView: 'vwCollectionArtifacts',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'CollectionID' }, { Name: 'ArtifactVersionID' }],
            }),
            buildEntity({
                ID: 'eeeeeeee-4444-4444-8444-111111111104',
                Name: 'MJ: Artifact Versions',
                SchemaName: '__mj',
                BaseTable: 'ArtifactVersion',
                BaseView: 'vwArtifactVersions',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'ArtifactID' }],
            }),
            buildEntity({
                ID: 'eeeeeeee-5555-4555-8555-111111111105',
                Name: 'MJ: Notetaker Sessions',
                SchemaName: '__mj',
                BaseTable: 'NotetakerSession',
                BaseView: 'vwNotetakerSessions',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'VisibilityScope', Type: 'nvarchar' }],
            }),
            buildEntity({
                ID: 'eeeeeeee-6666-4666-8666-111111111106',
                Name: 'MJ: Files',
                SchemaName: '__mj',
                BaseTable: 'File',
                BaseView: 'vwFiles',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            }),
            buildEntity({
                ID: 'eeeeeeee-7777-4777-8777-111111111107',
                Name: 'MJ: File Entity Record Links',
                SchemaName: '__mj',
                BaseTable: 'FileEntityRecordLink',
                BaseView: 'vwFileEntityRecordLinks',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'FileID' },
                    { Name: 'EntityID' },
                    { Name: 'RecordID', Type: 'nvarchar' },
                    { Name: 'RecordUUID' },
                ],
            }),
            buildEntity({
                ID: 'eeeeeeee-8888-4888-8888-111111111108',
                Name: 'MJ: ML Training Snapshots',
                SchemaName: '__mj',
                BaseTable: 'MLTrainingSnapshot',
                BaseView: 'vwMLTrainingSnapshots',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'MatrixFileID' },
                    { Name: 'ProvenanceFileID' },
                    { Name: 'RowManifestFileID' },
                ],
            }),
        ];
        const catalog = BuildRLSFilterCatalogFromMetadata(extraEntities);
        const ART_ID = 'eeeeeeee-1111-4111-8111-111111111101';
        const COL_ID = 'eeeeeeee-2222-4222-8222-111111111102';
        const NS_ID = 'eeeeeeee-5555-4555-8555-111111111105';
        const FILE_ID = 'eeeeeeee-6666-4666-8666-111111111106';
        const ML_ID = 'eeeeeeee-8888-4888-8888-111111111108';

        const baseArtSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: ART_ID,
            AnchorTableName: 'Artifact',
            LinkTableSchema: '__mj',
            LinkTableName: 'Artifact',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'DelegateEntityID',
            TargetEntityIDColumn: 'DelegateEntityID',
            TargetRecordIDColumn: 'DelegateRecordID',
            TargetRecordUUIDColumn: 'DelegateRecordUUID',
            UseContainmentOnAnchor: true,
            CoreSchema: '__mj',
            CollectionMembershipSpec: {
                CollectionEntityID: COL_ID,
                JunctionSchema: '__mj',
                JunctionTable: 'CollectionArtifact',
                JunctionCollectionIDColumn: 'CollectionID',
                JunctionVersionIDColumn: 'ArtifactVersionID',
                VersionSchema: '__mj',
                VersionTable: 'ArtifactVersion',
                VersionTargetIDColumn: 'ArtifactID',
                IncludeContainmentAncestors: true,
                GuardColumnsAnyNull: ['DelegateEntityID', 'DelegateRecordID'],
                DeferDelegate: {
                    DelegateEntityIDColumn: 'DelegateEntityID',
                    DelegateRecordUUIDColumn: 'DelegateRecordUUID',
                    DelegateEntityID: NS_ID,
                    TargetSchema: '__mj',
                    TargetTable: 'NotetakerSession',
                    TargetPKColumn: 'ID',
                    VisibilityField: 'VisibilityScope',
                    DeferValues: ['Shared'],
                },
            },
            LegacyRowFilterTargets: [
                {
                    EntityID: DEAL_ID,
                    SchemaName: 'sales',
                    BaseTable: 'Deal',
                    PrimaryKeyColumn: 'ID',
                    CheckEntityPermissions: true,
                    RoleFilters: [
                        {
                            FilterID: 'ffffffff-2222-4222-8222-222222222201',
                            SqlServerReadFilterSQL: `[OwnerUserID] = '{{UserID}}'`,
                            PostgresReadFilterSQL: `"OwnerUserID" = '{{UserID}}'`,
                        },
                    ],
                },
            ],
        };

        // Read operation matches omitted Operation hash & SQL identically
        const genReadOmitted = GeneratePolymorphicAttachmentFilter(baseArtSpec);
        const genReadExplicit = GeneratePolymorphicAttachmentFilter({ ...baseArtSpec, Operation: 'Read' });
        expect(genReadExplicit.TemplateHash).toBe(genReadOmitted.TemplateHash);
        expect(genReadExplicit.SqlServerFilterText).toBe(genReadOmitted.SqlServerFilterText);
        expect(genReadExplicit.PostgresFilterText).toBe(genReadOmitted.PostgresFilterText);
        expect(genReadOmitted.SqlServerFilterText).toContain('[ns_d]');

        // Update / Delete / Share strip DeferDelegate, use CanUpdate/CanDelete/CanShare, check Catalog/Legacy mutation EntityPermission, and pass Native classification + template check
        const artEntity = extraEntities.find((e) => e.ID === ART_ID)!;
        for (const op of ['Update', 'Delete', 'Share'] as const) {
            const opSpec: PolymorphicAttachmentFilterSpec = {
                ...baseArtSpec,
                Operation: op,
                ...(op === 'Share' ? { DefaultDelegateShareOwnerColumn: 'UserID' } : {}),
            };
            const gen = GeneratePolymorphicAttachmentFilter(opSpec);
            const expectedCap = op === 'Update' ? 'CanUpdate' : op === 'Delete' ? 'CanDelete' : 'CanShare';
            expect(gen.SqlServerFilterText).toContain(`[rag].[${expectedCap}] = 1`);
            expect(gen.PostgresFilterText).toContain(`rag."${expectedCap}" = TRUE`);
            expect(gen.SqlServerFilterText).not.toContain('[ns_d]');
            expect(gen.PostgresFilterText).not.toContain('ns_d');
            if (op === 'Share') {
                expect(gen.SqlServerFilterText).toContain(`[Artifact].[UserID] = '{{UserID}}'`);
                expect(gen.PostgresFilterText).toContain(`"Artifact"."UserID" = '{{UserID}}'`);
            }
            const fInfo = new RowLevelSecurityFilterInfo({
                ID: '4a10f2e1-6c11-4a10-9f11-111111119991',
                Name: `Artifact ${op}`,
                FilterText: gen.SqlServerFilterText,
                PlatformVariants: gen.PlatformVariantsJSON,
            });
            expect(CheckPolymorphicAttachmentTemplates([fInfo]).Healthy).toBe(true);
            const cls = ClassifyRLSFilterRecord(fInfo, [artEntity], catalog);
            expect(cls.Platforms.sqlserver.Layer).toBe('Native');
            expect(cls.Platforms.postgresql.Layer).toBe('Native');
        }

        // Mode = CreateOwnOrEditableDelegate enforces DirectOwnerField + self-delegation guard + Update link branch
        const createSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: ART_ID,
            AnchorTableName: 'Artifact',
            Operation: 'Update',
            SkipDirectGrants: true,
            Mode: 'CreateOwnOrEditableDelegate',
            DirectOwnerField: 'UserID',
            DirectNonAnchoredGuardColumns: ['DelegateEntityID', 'DelegateRecordID'],
            LinkTableSchema: '__mj',
            LinkTableName: 'Artifact',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'DelegateEntityID',
            TargetEntityIDColumn: 'DelegateEntityID',
            TargetRecordIDColumn: 'DelegateRecordID',
            TargetRecordUUIDColumn: 'DelegateRecordUUID',
            CoreSchema: '__mj',
        };
        const genCreate = GeneratePolymorphicAttachmentFilter(createSpec);
        expect(genCreate.SqlServerFilterText).toContain(`[DelegateEntityID] IS NULL AND [DelegateRecordID] IS NULL`);
        expect(genCreate.SqlServerFilterText).toContain(`[Artifact].[DelegateRecordUUID] <> [Artifact].[ID]`);
        expect(genCreate.PostgresFilterText).toContain(`"Artifact"."DelegateRecordUUID" <> "Artifact"."ID"`);
        const createInfo = new RowLevelSecurityFilterInfo({
            ID: '4a10f2e1-6c11-4a10-9f11-111111119992',
            Name: 'Artifact Create',
            FilterText: genCreate.SqlServerFilterText,
            PlatformVariants: genCreate.PlatformVariantsJSON,
        });
        expect(CheckPolymorphicAttachmentTemplates([createInfo]).Healthy).toBe(true);
        const createCls = ClassifyRLSFilterRecord(createInfo, [artEntity], catalog);
        expect(createCls.Platforms.sqlserver.Layer).toBe('Native');
        expect(createCls.Platforms.postgresql.Layer).toBe('Native');

        // Multi-FK CatalogReadCheck (MLTrainingSnapshot -> File via 3 FK columns in one subquery)
        const multiFkFileSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: FILE_ID,
            AnchorTableName: 'File',
            LinkTableSchema: '__mj',
            LinkTableName: 'FileEntityRecordLink',
            LinkFKColumn: 'FileID',
            TargetEntityIDColumn: 'EntityID',
            TargetRecordIDColumn: 'RecordID',
            TargetRecordUUIDColumn: 'RecordUUID',
            CoreSchema: '__mj',
            ExtraAccessBranches: [
                {
                    Kind: 'CatalogReadCheck',
                    OuterMatchColumn: 'ID',
                    TableSchema: '__mj',
                    TableName: 'MLTrainingSnapshot',
                    TableAlias: 'mlts_f',
                    TableFKColumns: ['MatrixFileID', 'ProvenanceFileID', 'RowManifestFileID'],
                    CatalogEntityID: ML_ID,
                },
            ],
        };
        const genMultiFk = GeneratePolymorphicAttachmentFilter(multiFkFileSpec);
        expect(genMultiFk.SqlServerFilterText).toContain('[mlts_f].[MatrixFileID] = [File].[ID]');
        expect(genMultiFk.SqlServerFilterText).toContain('[mlts_f].[ProvenanceFileID] = [File].[ID]');
        expect(genMultiFk.SqlServerFilterText).toContain('[mlts_f].[RowManifestFileID] = [File].[ID]');
        expect(genMultiFk.PostgresFilterText).toContain('mlts_f."MatrixFileID" = "File"."ID"');
        const multiFkInfo = new RowLevelSecurityFilterInfo({
            ID: '4a10f2e1-6c11-4a10-9f11-111111119993',
            Name: 'File MultiFK Catalog',
            FilterText: genMultiFk.SqlServerFilterText,
            PlatformVariants: genMultiFk.PlatformVariantsJSON,
        });
        expect(CheckPolymorphicAttachmentTemplates([multiFkInfo]).Healthy).toBe(true);
        const multiFkCls = ClassifyRLSFilterRecord(
            multiFkInfo,
            [extraEntities.find((e) => e.ID === FILE_ID)!],
            catalog
        );
        expect(multiFkCls.Platforms.sqlserver.Layer).toBe('Native');
        expect(multiFkCls.Platforms.postgresql.Layer).toBe('Native');
    });

    it('keeps checked-in Slice 4 RLS metadata files (.artifact-file, .sensitive-entity, .transcript-notetaker, .agent-instance) synchronized, hash-verified, and dual-DB cutover ready', async () => {
        const repoRoot = path.resolve(__dirname, '../../../..');
        const filterDir = path.join(repoRoot, 'metadata/row-level-security-filters');
        const genMod = (await import(pathToFileURL(path.join(filterDir, 'generate-core-record-access-filters.mjs')).href)) as {
            BuildSlice4CoreFilterOutputs: () => Promise<{
                conversationRlsTargetsContent: string;
                artifactFileContent: string;
                artifactRenditionsContent: string;
                corePgContent: string;
                itFilterContent: string;
                stats: { artifactFilterCount: number; artifactRenditionFilterCount: number; templateCount: number };
            }>;
        };
        const outputs = await genMod.BuildSlice4CoreFilterOutputs();
        expect(outputs.stats.artifactFilterCount).toBe(24);
        expect(outputs.stats.artifactRenditionFilterCount).toBe(1);
        expect(outputs.stats.templateCount).toBe(8);

        const convOutput = JSON.parse(outputs.artifactFileContent) as Array<{ fields: Record<string, string> }>;
        expect(convOutput.length).toBeGreaterThan(0);
        expect(outputs.conversationRlsTargetsContent).not.toContain('FROM 4 FOR 36');
        expect(outputs.conversationRlsTargetsContent).not.toContain('vwUserEffectivePrincipals');
        expect(outputs.conversationRlsTargetsContent).toContain('UserEffectivePrincipal');

        const { SQLExpressionValidator } = await import('@memberjunction/global');
        const convPgFilter = await import(pathToFileURL(path.join(filterDir, 'conversation-rls-targets.mjs')).href) as {
            CONVERSATION_READ_FILTER_PG: string;
        };
        const convCalledFns = [...convPgFilter.CONVERSATION_READ_FILTER_PG.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)].map(
            (m) => m[1]
        );
        expect(
            SQLExpressionValidator.Instance.validate(convPgFilter.CONVERSATION_READ_FILTER_PG, {
                context: 'where_clause',
                allowSubqueries: true,
                additionalAllowed: convCalledFns,
            })
        ).toEqual({ valid: true });

        expect(fs.readFileSync(path.join(filterDir, 'conversation-rls-targets.mjs'), 'utf8')).toBe(
            outputs.conversationRlsTargetsContent
        );

        const normJson = (raw: string): string =>
            `${JSON.stringify(
                (JSON.parse(raw) as Array<{ fields: Record<string, unknown>; primaryKey: { ID: string } }>).map(
                    ({ fields, primaryKey }) => ({
                        fields,
                        primaryKey: { ID: String(primaryKey.ID).toUpperCase() },
                    })
                ),
                null,
                2
            )}\n`;

        expect(normJson(fs.readFileSync(path.join(filterDir, '.artifact-file-rls-filters.json'), 'utf8'))).toBe(
            normJson(outputs.artifactFileContent)
        );
        expect(normJson(fs.readFileSync(path.join(filterDir, '.artifact-renditions-rls-filters.json'), 'utf8'))).toBe(
            normJson(outputs.artifactRenditionsContent)
        );
        expect(normJson(fs.readFileSync(path.join(filterDir, '.core-pg-rls-variants.json'), 'utf8'))).toBe(
            normJson(outputs.corePgContent)
        );

        const itFilterFile = path.join(
            repoRoot,
            'metadata-optional/integration-test/row-level-security-filters/.integration-test-rls-filters.json'
        );
        expect(normJson(fs.readFileSync(itFilterFile, 'utf8'))).toBe(normJson(outputs.itFilterContent));

        const tnMod = (await import(
            pathToFileURL(path.join(filterDir, 'generate-transcript-notetaker-rls-filters.mjs')).href
        )) as {
            GenerateTranscriptNotetakerRlsFilters: () => Array<{
                fields: { Name: string; FilterText: string; PlatformVariants: string };
                primaryKey: { ID: string };
            }>;
        };
        const tnRecords = tnMod.GenerateTranscriptNotetakerRlsFilters();
        expect(normJson(fs.readFileSync(path.join(filterDir, '.transcript-notetaker-rls-filters.json'), 'utf8'))).toBe(
            `${JSON.stringify(tnRecords, null, 2)}\n`
        );
        const participantRead = tnRecords.find((r) => r.primaryKey.ID === 'AA62E0B0-43A4-47A6-B596-567B60B0EC03')!;
        expect(participantRead.fields.FilterText).toContain('RecordAccessGrant');
        expect(participantRead.fields.FilterText).not.toContain('FROM [__mj].[NotetakerSessionParticipant]');

        const snapMod = (await import(pathToFileURL(path.join(filterDir, 'core-rls-snapshot.mjs')).href)) as {
            CORE_ENTITY_SNAPSHOT: ReadonlyArray<{
                ID: string;
                Name: string;
                SchemaName: string;
                BaseTable: string;
                BaseView?: string;
                Fields: ReadonlyArray<readonly [string, string, number, number, number]>;
                Perms: ReadonlyArray<readonly [string, string, string]>;
            }>;
        };
        const extraCols = new Map<string, string[]>([
            ['conversation', ['LinkedRecordUUID']],
            ['artifact', ['DelegateRecordUUID']],
            ['recordartifact', ['RecordUUID']],
            ['fileentityrecordlink', ['RecordUUID']],
            ['collectionartifact', ['ArtifactID']],
        ]);
        const snapEntities = snapMod.CORE_ENTITY_SNAPSHOT.map((s) => {
            const fields = s.Fields.map(([Name, Type, IsPrimaryKey, IsVirtual]) => ({
                Name,
                Type,
                IsPrimaryKey: IsPrimaryKey === 1,
                IsVirtual: IsVirtual === 1,
            }));
            for (const col of extraCols.get(s.BaseTable.toLowerCase()) ?? []) {
                if (!fields.some((f) => f.Name === col)) {
                    fields.push({ Name: col, Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false });
                }
            }
            return buildEntity({
                ID: s.ID,
                Name: s.Name,
                SchemaName: s.SchemaName,
                BaseTable: s.BaseTable,
                BaseView: s.BaseView ?? `vw${s.BaseTable}s`,
                Fields: fields,
            });
        });
        const snapBaseTables = new Set(snapEntities.map((e) => e.BaseTable.toLowerCase()));
        const baseCatEntities = buildCatalogEntities().filter((e) => !snapBaseTables.has(e.BaseTable.toLowerCase()));
        if (!snapBaseTables.has('mlmodelscoringbinding')) {
            baseCatEntities.push(
                buildEntity({
                    ID: '00000000-0000-4000-8000-000000000009',
                    Name: 'MJ: ML Model Scoring Bindings',
                    SchemaName: '__mj',
                    BaseTable: 'MLModelScoringBinding',
                    BaseView: 'vwMLModelScoringBindings',
                    Fields: [
                        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false },
                        { Name: 'ViewAuthorizationID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
                    ],
                })
            );
        }
        const snapCatalog = BuildRLSFilterCatalogFromMetadata([...snapEntities, ...baseCatEntities]);
        const tnByFilterId = new Map<string, EntityInfo[]>();
        for (const s of snapMod.CORE_ENTITY_SNAPSHOT) {
            const ent = snapEntities.find((e) => e.ID === s.ID)!;
            for (const [, , fId] of s.Perms) {
                const list = tnByFilterId.get(fId.toUpperCase()) ?? [];
                list.push(ent);
                tnByFilterId.set(fId.toUpperCase(), list);
            }
        }
        for (const tnRec of tnRecords) {
            const boundEnts = tnByFilterId.get(tnRec.primaryKey.ID.toUpperCase()) ?? [];
            if (boundEnts.length === 0) continue;
            const info = new RowLevelSecurityFilterInfo({
                ID: tnRec.primaryKey.ID,
                Name: tnRec.fields.Name,
                FilterText: tnRec.fields.FilterText,
                PlatformVariants: tnRec.fields.PlatformVariants,
            });
            const cls = ClassifyRLSFilterRecord(info, boundEnts, snapCatalog);
            expect(cls.Platforms.sqlserver.Layer, `${tnRec.fields.Name} (sqlserver)`).toBe('Native');
            expect(cls.Platforms.postgresql.Layer, `${tnRec.fields.Name} (postgresql)`).toBe('Native');
        }

        const agentRls = JSON.parse(
            fs.readFileSync(path.join(filterDir, '.agent-instance-rls-filters.json'), 'utf8')
        ) as Array<{ fields: { FilterText: string; PlatformVariants: string }; primaryKey: { ID: string } }>;
        const accessibleAgents = agentRls.find((r) => r.primaryKey.ID.toUpperCase() === '6FCE5955-49D9-4AD8-98E1-595EFEC85133')!;
        // An agent with no grant rows is not open to everyone, and the Everyone branch compares the
        // user through a User row (a token compared with a literal would make the filter Application-only).
        expect(accessibleAgents.fields.FilterText).not.toContain('[ID] NOT IN');
        expect(accessibleAgents.fields.FilterText).not.toContain('[ap].[AgentID] = [ID]');
        expect(accessibleAgents.fields.FilterText).toContain(
            "[ap].[Type] = N'Everyone' AND EXISTS (SELECT 1 FROM [__mj].[User] [eu] WHERE [eu].[ID] = '{{UserID}}'"
        );
        expect(accessibleAgents.fields.FilterText).not.toContain("'{{UserID}}' <> '");
        expect(accessibleAgents.fields.PlatformVariants).not.toContain('\\"ID\\" NOT IN');
        expect(accessibleAgents.fields.PlatformVariants).not.toContain('ap.\\"AgentID\\" = \\"ID\\"');
        expect(accessibleAgents.fields.PlatformVariants).toContain(
            `ap.\\"Type\\" = 'Everyone' AND EXISTS (SELECT 1 FROM \\"__mj\\".\\"User\\" eu WHERE eu.\\"ID\\" = '{{UserID}}'`
        );
        expect(accessibleAgents.fields.PlatformVariants).not.toContain("LOWER('{{UserID}}')");
    }, 90_000);

    it('BuildLegacyRowFilterTargetsFromEntities respects ExcludeFilterIds without dropping sibling filters on the same entity', () => {
        const AGENT_RUN_ID = '5190af93-4c39-4429-bdaa-0aeb492a0256';
        const ROLE_GUEST_ID = 'dddddddd-1111-4111-8111-111111111101';
        const UI_FILTER_ID = 'eeeeeeee-1111-4111-8111-111111111101';
        const GUEST_SELF_REF_FILTER_ID = '48078109-e006-456d-a877-f254ea447b34';
        const agentRunEnt = buildEntity({
            ID: AGENT_RUN_ID,
            Name: 'MJ: AI Agent Runs',
            SchemaName: '__mj',
            BaseTable: 'AIAgentRun',
            BaseView: 'vwAIAgentRuns',
            RecordAccessModel: 'LegacyRowFilter',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
                { Name: 'ConversationID' },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: AGENT_RUN_ID,
                    RoleID: TEST_ROLE_ID,
                    Type: 'Allow',
                    CanRead: true,
                    ReadRLSFilterID: UI_FILTER_ID,
                }),
                new EntityPermissionInfo({
                    EntityID: AGENT_RUN_ID,
                    RoleID: ROLE_GUEST_ID,
                    Type: 'Allow',
                    CanRead: true,
                    ReadRLSFilterID: GUEST_SELF_REF_FILTER_ID,
                }),
            ],
        });
        const uiFilter = new RowLevelSecurityFilterInfo({
            ID: UI_FILTER_ID,
            Name: 'UI: Own Agent Runs',
            FilterText: `[UserID] = '{{UserID}}'`,
        });
        const guestFilter = new RowLevelSecurityFilterInfo({
            ID: GUEST_SELF_REF_FILTER_ID,
            Name: 'Widget Guest: Agent Runs on Conversation',
            FilterText: `[ConversationID] IN (SELECT [ID] FROM [__mj].[vwConversations] WHERE [ExternalID] = '{{ScopeResourceID}}')`,
        });

        const targets = BuildLegacyRowFilterTargetsFromEntities({
            Entities: [...buildCatalogEntities(), agentRunEnt],
            FiltersById: new Map([
                [UI_FILTER_ID, uiFilter],
                [GUEST_SELF_REF_FILTER_ID, guestFilter],
            ]),
            ExcludeFilterIds: new Set([GUEST_SELF_REF_FILTER_ID]),
        });

        const agentRunTarget = targets.find((t) => t.EntityID.toLowerCase() === AGENT_RUN_ID.toLowerCase());
        expect(agentRunTarget).toBeDefined();
        expect(agentRunTarget!.RoleFilters.map((rf) => rf.FilterID.toLowerCase())).toEqual([UI_FILTER_ID.toLowerCase()]);
        expect(agentRunTarget!.RoleFilters.some((rf) => /\[?Conversation\]?/i.test(rf.SqlServerReadFilterSQL))).toBe(false);
        expect(agentRunTarget!.RoleFilters[0].SqlServerReadFilterSQL).toContain('[lt_0_0].[UserID]');
        expect(agentRunTarget!.RoleFilters[0].PostgresReadFilterSQL).toContain('lt_0_0."UserID"');
        expect(agentRunTarget!.RoleFilters[0].SqlServerReadFilterSQL).not.toContain('lt_0_1');
        expect(agentRunTarget!.RoleFilters[0].PostgresReadFilterSQL).not.toContain('lt_0_1');
    });

    it('GeneratePolymorphicAttachmentFilter supports LinkOperation override (Operation=Update + LinkOperation=Read) for anchored Comments/Conversations', () => {
        const CONV_ENTITY_ID = '13248f34-2837-ef11-86d4-6045bdee16e6';
        const compiled = GeneratePolymorphicAttachmentFilter({
            AnchorEntityID: CONV_ENTITY_ID,
            DirectOwnerField: 'UserID',
            DirectNonAnchoredGuardColumns: ['AnchorType', 'LinkedEntityID', 'LinkedRecordID'],
            LinkTableSchema: '__mj',
            LinkTableName: 'Conversation',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'AnchorType',
            TargetEntityIDColumn: 'LinkedEntityID',
            TargetRecordIDColumn: 'LinkedRecordID',
            TargetRecordUUIDColumn: 'LinkedRecordUUID',
            Operation: 'Update',
            LinkOperation: 'Read',
            OuterTableAlias: 'c',
        });

        // Direct Conversation RecordAccessGrant MUST still require CanUpdate = 1 (blocking View-only shares)
        expect(compiled.SqlServerFilterText).toContain('[rag].[CanUpdate] = 1');
        expect(compiled.PostgresFilterText).toContain('rag."CanUpdate" = TRUE');

        // Anchored target Catalog / RecordGrant link propagation MUST check Read (CanRead), NOT CanUpdate (ep_op)
        expect(compiled.SqlServerFilterText).not.toContain('[ep_op]');
        expect(compiled.SqlServerFilterText).not.toContain('[ep_lop]');
        expect(compiled.PostgresFilterText).not.toContain('ep_op');
        expect(compiled.PostgresFilterText).not.toContain('ep_lop');
        expect(compiled.SqlServerFilterText).toContain('[ep].[CanRead] = 1');
        expect(compiled.PostgresFilterText).toContain('ep."CanRead" = TRUE');
        expect(compiled.SqlServerFilterText).toContain('[rag].[CanRead] = 1');
        expect(compiled.PostgresFilterText).toContain('rag."CanRead" = TRUE');

        // Contrast: without LinkOperation override, Operation='Update' propagates CanUpdate to anchored targets
        const strictWrite = GeneratePolymorphicAttachmentFilter({
            AnchorEntityID: CONV_ENTITY_ID,
            DirectOwnerField: 'UserID',
            DirectNonAnchoredGuardColumns: ['AnchorType', 'LinkedEntityID', 'LinkedRecordID'],
            LinkTableSchema: '__mj',
            LinkTableName: 'Conversation',
            IsSelfAnchoredLink: true,
            SelfAnchorConditionColumn: 'AnchorType',
            TargetEntityIDColumn: 'LinkedEntityID',
            TargetRecordIDColumn: 'LinkedRecordID',
            TargetRecordUUIDColumn: 'LinkedRecordUUID',
            Operation: 'Update',
            OuterTableAlias: 'c',
        });
        expect(strictWrite.SqlServerFilterText).toContain('[ep_op].[CanUpdate] = 1');
        expect(strictWrite.PostgresFilterText).toContain('ep_op."CanUpdate" = TRUE');
    });

    it('keeps UI: Accessible Artifact Renditions in exact collection, containment, and delegate parity with UI: Accessible Artifact Versions across SQL Server and PostgreSQL (F-3)', async () => {
        const repoRoot = path.resolve(__dirname, '../../../..');
        const filterDir = path.join(repoRoot, 'metadata/row-level-security-filters');

        const artifactFileFilters = JSON.parse(
            fs.readFileSync(path.join(filterDir, '.artifact-file-rls-filters.json'), 'utf8')
        ) as Array<{ fields: { Name: string; FilterText: string; PlatformVariants: string }; primaryKey: { ID: string } }>;
        const renditionFilters = JSON.parse(
            fs.readFileSync(path.join(filterDir, '.artifact-renditions-rls-filters.json'), 'utf8')
        ) as Array<{ fields: { Name: string; FilterText: string; PlatformVariants: string }; primaryKey: { ID: string } }>;

        const versionsRec = artifactFileFilters.find((r) => r.primaryKey.ID.toUpperCase() === '4A10F2E1-6C11-4A10-9F11-111111110003')!;
        const filesRec = artifactFileFilters.find((r) => r.primaryKey.ID.toUpperCase() === '4A10F2E1-6C11-4A10-9F11-111111110009')!;
        const renditionsRec = renditionFilters.find((r) => r.primaryKey.ID.toUpperCase() === 'FDD55674-8311-45E9-8826-08E6C6214249')!;
        expect(versionsRec).toBeDefined();
        expect(filesRec).toBeDefined();
        expect(renditionsRec).toBeDefined();

        const versionsPg = (JSON.parse(versionsRec.fields.PlatformVariants) as { FilterText: { postgresql: string } }).FilterText.postgresql;
        const renditionsPg = (JSON.parse(renditionsRec.fields.PlatformVariants) as { FilterText: { postgresql: string } }).FilterText.postgresql;
        const filesPg = (JSON.parse(filesRec.fields.PlatformVariants) as { FilterText: { postgresql: string } }).FilterText.postgresql;

        // Extract the exact canonical `artAliasRead` predicate embedded in UI: Accessible Artifact Versions
        const ssPrefix = '[ArtifactID] IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE ';
        expect(versionsRec.fields.FilterText.startsWith(ssPrefix)).toBe(true);
        const canonicalArtifactPredSs = versionsRec.fields.FilterText.slice(ssPrefix.length, -1);

        const pgPrefix = '"ArtifactID" IN (SELECT a."ID" FROM "__mj"."Artifact" a WHERE ';
        expect(versionsPg.startsWith(pgPrefix)).toBe(true);
        const canonicalArtifactPredPg = versionsPg.slice(pgPrefix.length, -1);

        // 1. UI: Accessible Artifact Renditions MUST embed the EXACT SAME canonical artifact access predicate
        //    as UI: Accessible Artifact Versions for both SourceArtifactVersionID and OutputArtifactVersionID,
        //    plus the non-anonymous RequestedByUserID branch.
        expect(renditionsRec.fields.FilterText).toContain("[RequestedByUserID] = '{{UserID}}'");
        expect(renditionsRec.fields.FilterText).toContain('[av].[ID] = [SourceArtifactVersionID] OR [av].[ID] = [OutputArtifactVersionID]');
        expect(renditionsRec.fields.FilterText).toContain(canonicalArtifactPredSs);

        expect(renditionsPg).toContain('"RequestedByUserID" = \'{{UserID}}\'');
        expect(renditionsPg).toContain('av."ID" = "SourceArtifactVersionID" OR av."ID" = "OutputArtifactVersionID"');
        expect(renditionsPg).toContain(canonicalArtifactPredPg);

        // 2. Explicitly assert all three parity paths on BOTH SQL Server and PostgreSQL:
        //    (a) Collection membership (CollectionArtifact + Collection grants + Collection containment + Notetaker Shared)
        for (const [label, sql] of [
            ['SQL Server', renditionsRec.fields.FilterText],
            ['PostgreSQL', renditionsPg],
        ] as const) {
            expect(sql, `${label}: collection membership (CollectionArtifact)`).toContain('CollectionArtifact');
            expect(sql, `${label}: collection entity grants`).toContain('FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E');
            expect(sql, `${label}: Notetaker Shared defer-delegate`).toContain('NotetakerSession');
            // (b) Containment hierarchy (RecordHierarchyClosure)
            expect(sql, `${label}: containment hierarchy (RecordHierarchyClosure)`).toContain('RecordHierarchyClosure');
            expect(sql, `${label}: containment scope`).toContain("Containment");
            // (c) Polymorphic delegate record access (RecordGrant, Catalog, LegacyRowFilter)
            expect(sql, `${label}: delegate entity column`).toContain('DelegateEntityID');
            expect(sql, `${label}: delegate record UUID`).toContain('DelegateRecordUUID');
            expect(sql, `${label}: delegate RecordGrant model`).toContain('RecordGrant');
            expect(sql, `${label}: delegate Catalog model`).toContain('Catalog');
            expect(sql, `${label}: delegate LegacyRowFilter model`).toContain('LegacyRowFilter');
        }

        // 3. UI: Accessible Files also retains rendition access via ArtifactRendition.FileID (both source & output)
        //    and via FileEntityRecordLink targeting MJ: Artifact Renditions (81E9FF8B-4569-43C5-ADC9-55C24988FEB5)
        //    with collection, containment, and delegate parity.
        expect(filesRec.fields.FilterText).toContain('81E9FF8B-4569-43C5-ADC9-55C24988FEB5');
        expect(filesRec.fields.FilterText).toContain('ON [av_rn_f].[ID] IN ([rn_f].[SourceArtifactVersionID], [rn_f].[OutputArtifactVersionID])');
        expect(filesRec.fields.FilterText).toContain('ON [av_ferl_f].[ID] IN ([rn_ferl_f].[SourceArtifactVersionID], [rn_ferl_f].[OutputArtifactVersionID])');
        expect(filesPg).toContain('81E9FF8B-4569-43C5-ADC9-55C24988FEB5');
        expect(filesPg).toContain('ON av_rn_f."ID" IN (rn_f."SourceArtifactVersionID", rn_f."OutputArtifactVersionID")');
        expect(filesPg).toContain('ON av_ferl_f."ID" IN (rn_ferl_f."SourceArtifactVersionID", rn_ferl_f."OutputArtifactVersionID")');
        // PostgreSQL compiles the whole filter into one function with a size limit, so the artifact rule must appear once.
        expect(filesPg.match(/"__mj"\."Artifact" (AS )?\w+/g)).toEqual(['"__mj"."Artifact" AS a_f']);

        // 4. Validate SQL safety and Native/Native RLS classification against the production entity snapshot
        const { SQLExpressionValidator } = await import('@memberjunction/global');
        for (const sql of [renditionsRec.fields.FilterText, renditionsPg]) {
            const calledFns = [...sql.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)].map((m) => m[1]);
            expect(
                SQLExpressionValidator.Instance.validate(sql, {
                    context: 'where_clause',
                    allowSubqueries: true,
                    additionalAllowed: calledFns,
                })
            ).toEqual({ valid: true });
        }

        const snapMod = (await import(pathToFileURL(path.join(filterDir, 'core-rls-snapshot.mjs')).href)) as {
            CORE_ENTITY_SNAPSHOT: ReadonlyArray<{
                ID: string;
                Name: string;
                SchemaName: string;
                BaseTable: string;
                BaseView?: string;
                Fields: ReadonlyArray<readonly [string, string, number, number, number]>;
            }>;
        };
        const extraCols = new Map<string, string[]>([
            ['conversation', ['LinkedRecordUUID']],
            ['artifact', ['DelegateRecordUUID']],
            ['recordartifact', ['RecordUUID']],
            ['fileentityrecordlink', ['RecordUUID']],
            ['collectionartifact', ['ArtifactID']],
        ]);
        const snapEntities = snapMod.CORE_ENTITY_SNAPSHOT.map((s) => {
            const fields = s.Fields.map(([Name, Type, IsPrimaryKey, IsVirtual]) => ({
                Name,
                Type,
                IsPrimaryKey: IsPrimaryKey === 1,
                IsVirtual: IsVirtual === 1,
            }));
            for (const col of extraCols.get(s.BaseTable.toLowerCase()) ?? []) {
                if (!fields.some((f) => f.Name === col)) {
                    fields.push({ Name: col, Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false });
                }
            }
            return buildEntity({
                ID: s.ID,
                Name: s.Name,
                SchemaName: s.SchemaName,
                BaseTable: s.BaseTable,
                BaseView: s.BaseView ?? `vw${s.BaseTable}s`,
                Fields: fields,
            });
        });
        const snapBaseTables = new Set(snapEntities.map((e) => e.BaseTable.toLowerCase()));
        const baseCatEntities = buildCatalogEntities().filter((e) => !snapBaseTables.has(e.BaseTable.toLowerCase()));
        if (!snapBaseTables.has('mlmodelscoringbinding')) {
            baseCatEntities.push(
                buildEntity({
                    ID: '00000000-0000-4000-8000-000000000009',
                    Name: 'MJ: ML Model Scoring Bindings',
                    SchemaName: '__mj',
                    BaseTable: 'MLModelScoringBinding',
                    BaseView: 'vwMLModelScoringBindings',
                    Fields: [
                        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false },
                        { Name: 'ViewAuthorizationID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false },
                    ],
                })
            );
        }
        const snapCatalog = BuildRLSFilterCatalogFromMetadata([...snapEntities, ...baseCatEntities]);
        const renditionEnt = snapEntities.find((e) => e.Name === 'MJ: Artifact Renditions')!;
        expect(renditionEnt).toBeDefined();

        const renditionFilterInfo = new RowLevelSecurityFilterInfo({
            ID: renditionsRec.primaryKey.ID,
            Name: renditionsRec.fields.Name,
            FilterText: renditionsRec.fields.FilterText,
            PlatformVariants: renditionsRec.fields.PlatformVariants,
        });
        const cls = ClassifyRLSFilterRecord(renditionFilterInfo, [renditionEnt], snapCatalog);
        expect(cls.Platforms.sqlserver.Layer).toBe('Native');
        expect(cls.Platforms.postgresql.Layer).toBe('Native');
    }, 60_000);
});
