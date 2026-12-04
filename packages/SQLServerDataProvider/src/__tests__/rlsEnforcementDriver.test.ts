import { describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    GenerateEntityRLSEnforcementPlan,
} from '@memberjunction/generic-database-provider';
import { SQLServerRLSEnforcementDriver } from '../rlsEnforcementDriver';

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
});
