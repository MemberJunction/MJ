import { describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    EntityPermissionInfo,
    RowLevelSecurityFilterInfo,
    type RLSSessionStamp,
    type RLSStampSQLParts,
} from '@memberjunction/core';
import { ClassifyRowLevelSecurityFilterForPlatform, type RLSFilterCatalog } from '@memberjunction/sql-parser';
import {
    BuildRLSFilterCatalogFromMetadata,
    ClassifyRLSFilterRecord,
    CompileRLSEntityEnforcementRules,
    EvaluateRLSEntityRollout,
    GenerateEntityRLSEnforcementPlan,
    type IRowLevelSecurityEnforcementDriver,
    type RLSEntityEnforcementRules,
} from '../rlsEnforcementDriver.js';

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    ParentID?: string | null;
    Fields: Array<{ Name: string; IsVirtual?: boolean; IsPrimaryKey?: boolean; Type?: string }>;
}): EntityInfo {
    const entity = new EntityInfo({
        ID: init.ID,
        Name: init.Name,
        SchemaName: init.SchemaName,
        BaseTable: init.BaseTable,
        BaseView: init.BaseView,
        ParentID: init.ParentID ?? null,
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
const USERS_ID = '22222222-2222-2222-2222-222222222222';
const ROLE_ADMIN = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ROLE_UI = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const ROLE_GUEST = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const FILTER_OWN_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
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
        { Name: 'ExternalID' },
        { Name: 'User', IsVirtual: true },
    ],
});

const usersEntity = makeEntity({
    ID: USERS_ID,
    Name: 'MJ: Users',
    SchemaName: '__mj',
    BaseTable: 'User',
    BaseView: 'vwUsers',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'Email' },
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

const catalog: RLSFilterCatalog = BuildRLSFilterCatalogFromMetadata([convEntity, usersEntity]);

function makeFakeDriver(platform: 'sqlserver' | 'postgresql'): IRowLevelSecurityEnforcementDriver {
    return {
        Platform: platform,
        Capabilities: {
            SupportsNativeBaseTableRLS: true,
            SupportsSelfReferenceInNativePolicy: platform === 'postgresql',
            SupportsSchemaBoundViews: platform === 'sqlserver',
            SupportsBypassRole: true,
            SupportsSecurityInvokerViews: platform === 'postgresql',
        },
        Classify(filter, entity, cat) {
            return ClassifyRowLevelSecurityFilterForPlatform(filter.FilterText, platform, entity ? cat.Entities.find(e => e.EntityName === entity.Name) ?? null : null, cat);
        },
        GenerateNativeEnforcement: vi.fn((_e: EntityInfo, rules: RLSEntityEnforcementRules) => `-- NATIVE ${platform} ${rules.BaseTable}`),
        GenerateViewWrapper: vi.fn((_e: EntityInfo, rules: RLSEntityEnforcementRules) => `-- VIEW ${platform} ${rules.BaseView}`),
        GenerateRequiredIndexes: vi.fn((_e: EntityInfo, rules: RLSEntityEnforcementRules) => `-- IDX ${rules.RequiredIndexes.length}`),
        BuildIdentityStamp(_identity: RLSSessionStamp): RLSStampSQLParts {
            return { PrefixSQL: '-- stamp' };
        },
    };
}

describe('Generic RLS Enforcement Orchestrator', () => {
    it('evaluates rollout switch off / sensitive / all + per-entity overrides', () => {
        expect(EvaluateRLSEntityRollout(convEntity, { Mode: 'off' }).Enabled).toBe(false);
        expect(EvaluateRLSEntityRollout(convEntity, { Mode: 'sensitive' }).Enabled).toBe(true);
        expect(EvaluateRLSEntityRollout(convEntity, { Mode: 'sensitive', EntityOverrides: { 'MJ: Conversations': 'off' } }).Enabled).toBe(false);
        expect(EvaluateRLSEntityRollout(convEntity, { Mode: 'off', EntityOverrides: { 'MJ: Conversations': 'on' } }).Enabled).toBe(true);
    });

    it('blocks enabling bootstrap entities MJ: Users and MJ: User Roles without AllowBootstrapEntities: true', () => {
        expect(() => EvaluateRLSEntityRollout(usersEntity, { Mode: 'all' })).toThrow(/bootstrap entity 'MJ: Users'/);
        expect(EvaluateRLSEntityRollout(usersEntity, { Mode: 'all', AllowBootstrapEntities: true }).Enabled).toBe(true);
        expect(EvaluateRLSEntityRollout(usersEntity, { Mode: 'off' }).Enabled).toBe(false);
    });

    it('compiles exempt roles and OR-across-filtered-roles per operation', () => {
        const perms = [
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_ADMIN,
                Role: 'Administrator',
                CanRead: true,
                CanCreate: true,
                CanUpdate: true,
                CanDelete: true,
            }),
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_UI,
                Role: 'UI',
                CanRead: true,
                ReadRLSFilterID: FILTER_OWN_ID,
                CanUpdate: true,
                UpdateRLSFilterID: FILTER_OWN_ID,
            }),
        ];
        const filters = new Map([[FILTER_OWN_ID, ownFilter]]);
        const rules = CompileRLSEntityEnforcementRules(convEntity, perms, filters, catalog, 'sqlserver');

        expect(rules.HasAnyRLSFilter).toBe(true);
        expect(rules.EffectiveLayer).toBe('Native');
        expect(rules.Operations.Read.ExemptRoleIDs).toEqual([ROLE_ADMIN]);
        expect(rules.Operations.Read.FilteredRoles).toHaveLength(1);
        expect(rules.Operations.Read.FilteredRoles[0].RoleID).toBe(ROLE_UI);
        expect(rules.Operations.Create.HasAnyFilter).toBe(false);
        expect(rules.Operations.Update.HasAnyFilter).toBe(true);
        expect(rules.BaseTableColumnsUsed).toEqual(['UserID']);
    });

    it('orchestrator routes off -> empty DDL, Native -> GenerateNativeEnforcement, View -> GenerateViewWrapper', () => {
        const driver = makeFakeDriver('postgresql');
        const filters = new Map([
            [FILTER_OWN_ID, ownFilter],
            [FILTER_VIEW_ID, viewFilter],
        ]);
        const nativePerms = [
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: FILTER_OWN_ID }),
        ];

        const offPlan = GenerateEntityRLSEnforcementPlan(driver, convEntity, nativePerms, filters, catalog, { Mode: 'off' });
        expect(offPlan.Enabled).toBe(false);
        expect(offPlan.EnforcementDDL).toBe('');
        expect(driver.GenerateNativeEnforcement).not.toHaveBeenCalled();

        const nativePlan = GenerateEntityRLSEnforcementPlan(driver, convEntity, nativePerms, filters, catalog, { Mode: 'sensitive' });
        expect(nativePlan.Enabled).toBe(true);
        expect(nativePlan.EffectiveLayer).toBe('Native');
        expect(nativePlan.EnforcementDDL).toContain('-- NATIVE postgresql Conversation');
        expect(nativePlan.IndexDDL).toContain('-- IDX 1');

        const viewPerms = [
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_GUEST, CanRead: true, ReadRLSFilterID: FILTER_VIEW_ID }),
        ];
        const viewPlan = GenerateEntityRLSEnforcementPlan(driver, convEntity, viewPerms, filters, catalog, { Mode: 'sensitive' });
        expect(viewPlan.Enabled).toBe(true);
        expect(viewPlan.EffectiveLayer).toBe('View');
        expect(viewPlan.EnforcementDDL).toContain('-- VIEW postgresql vwConversations');
    });

    it('ClassifyRLSFilterRecord merges across multiple bound entities using most-restrictive layer', () => {
        const analysis = ClassifyRLSFilterRecord(viewFilter, [convEntity], catalog, '2026-12-03T00:00:00.000Z');
        expect(analysis.Platforms.sqlserver.Layer).toBe('View');
        expect(analysis.Platforms.postgresql.Layer).toBe('View');
        expect(analysis.BoundEntities).toEqual(['MJ: Conversations']);
    });
});
