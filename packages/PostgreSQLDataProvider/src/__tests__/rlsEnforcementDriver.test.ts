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
});
