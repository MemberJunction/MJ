import { describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    GenerateEntityRLSEnforcementPlan,
} from '@memberjunction/generic-database-provider';
import { PostgreSQLRLSEnforcementDriver } from '../rlsEnforcementDriver.js';

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    Fields: Array<{ Name: string; IsVirtual?: boolean; IsPrimaryKey?: boolean; Type?: string }>;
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
        expect(plan.EnforcementDDL).toContain('FOR SELECT USING');
        expect(plan.EnforcementDDL).toContain('FOR INSERT WITH CHECK');
        expect(plan.EnforcementDDL).toContain('FOR UPDATE USING');
        expect(plan.EnforcementDDL).toContain('FOR DELETE USING');
        expect(plan.EnforcementDDL).toContain('ALTER VIEW "__mj"."vwConversations" SET (security_invoker = true, security_barrier = true);');
        expect(plan.IndexDDL).toContain('CREATE INDEX IF NOT EXISTS "idx_rls_conversation_userid"');
    });

    it('emits SECURITY DEFINER helper function when a Native PostgreSQL filter self-references its table', () => {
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
        expect(plan.EnforcementDDL).toContain('SET search_path = "__mj", pg_temp');
        expect(plan.EnforcementDDL).toContain('fn_rls_graphpermission_select_check');
    });

    it('emits vwX_Unfiltered + security_barrier filtered vwX wrapper for View-layer filters', () => {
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
        expect(plan.EnforcementDDL).toContain('CREATE OR REPLACE VIEW "__mj"."vwConversations_Unfiltered"');
        expect(plan.EnforcementDDL).toContain('CREATE OR REPLACE VIEW "__mj"."vwConversations" WITH (security_barrier = true)');
        expect(plan.EnforcementDDL).toContain('NO FORCE ROW LEVEL SECURITY');
        expect(plan.EnforcementDDL).toContain("pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')");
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
});
