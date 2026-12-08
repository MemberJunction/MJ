import { describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo, SHARED_ANONYMOUS_USER_ID } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    ClassifyRLSFilterRecord,
    GenerateEntityRLSEnforcementPlan,
} from '@memberjunction/generic-database-provider';
import { PostgreSQLRLSEnforcementDriver } from '@memberjunction/postgresql-dataprovider';
import { SQLServerRLSEnforcementDriver } from '@memberjunction/sqlserver-dataprovider';
import type { EntityAccessPolicyInput } from '@memberjunction/core-entities-server';
import {
    CheckLivePolymorphicAttachmentTemplates,
    CheckPolymorphicAttachmentTemplates,
    CompileRecordGrantAccessPredicate,
    GeneratePolymorphicAttachmentFilter,
    VerifyPolymorphicAttachmentTemplate,
    type PolymorphicAttachmentFilterSpec,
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
        expect(generated.SqlServerFilterText).toContain('INNER JOIN [__mj].[RecordAccessGrant] AS [rag_b]');
        expect(generated.SqlServerFilterText).toContain('[te_scoped].[RecordAccessModel] <> N\'Catalog\'');
        expect(generated.SqlServerFilterText).toContain('[ID] IN (');
        expect(generated.SqlServerFilterText).not.toContain('= [ID]');
        expect(generated.PostgresFilterText).toContain('"LoggedByUserID" = \'{{UserID}}\'');
        expect(generated.PostgresFilterText).toContain('te."HasContainmentClosure" = TRUE');
        expect(generated.PostgresFilterText).toContain('INNER JOIN "__mj"."RecordAccessGrant" AS rag_b');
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
});
