import { describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    EntityPermissionInfo,
    RowLevelSecurityFilterInfo,
} from '@memberjunction/core';
import type { RLSFilterCatalog } from '@memberjunction/sql-parser';
import {
    BuildProtectedRLSBaseTableSet,
    BuildRLSFilterCatalogFromMetadata,
    ClassifyRLSFilterRecord,
    CompileRLSEntityEnforcementRules,
    EvaluateRLSEntityRollout,
    FindDependentViewsForEntity,
    GenerateEntityRLSEnforcementPlan,
    ValidateRLSRolloutAtStartup,
    type IRowLevelSecurityEnforcementDriver,
    type RLSEntityEnforcementRules,
} from '../rlsEnforcementDriver.js';
import { SafetyGate } from '../composition/safetyGate.js';
import { GetDialect } from '@memberjunction/sql-dialect';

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
        { Name: 'ExternalID', Type: 'nvarchar' },
        { Name: 'User', IsVirtual: true, Type: 'nvarchar' },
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
        GenerateNativeEnforcement: vi.fn((_e: EntityInfo, rules: RLSEntityEnforcementRules, opts) =>
            `-- NATIVE ${platform} ${rules.BaseTable} [${(opts?.NativeOperations ?? []).join(',')}]`
        ),
        GenerateViewWrapper: vi.fn((_e: EntityInfo, rules: RLSEntityEnforcementRules, opts) =>
            `-- VIEW ${platform} ${rules.BaseView} [keepWrite=${Boolean(opts?.KeepNativeWritePolicies)}]`
        ),
        GenerateRequiredIndexes: vi.fn((_e: EntityInfo, rules: RLSEntityEnforcementRules) => `-- IDX ${rules.RequiredIndexes.length}`),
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

    it('B1: treats Deny permission rows (with or without a filter) as denials, NEVER grants or exemptions', () => {
        const ROLE_DENY_NO_FILTER = '99999999-1111-1111-1111-111111111111';
        const ROLE_DENY_WITH_FILTER = '99999999-2222-2222-2222-222222222222';
        const perms = [
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_ADMIN, Type: 'Allow', CanRead: true }),
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_UI, Type: 'Allow', CanRead: true, ReadRLSFilterID: FILTER_OWN_ID }),
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_DENY_NO_FILTER, Type: 'Deny', CanRead: true }),
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_DENY_WITH_FILTER, Type: 'Deny', CanRead: true, ReadRLSFilterID: FILTER_OWN_ID }),
        ];
        const rules = CompileRLSEntityEnforcementRules(convEntity, perms, new Map([[FILTER_OWN_ID, ownFilter]]), catalog, 'sqlserver');
        expect(rules.Operations.Read.ExemptRoleIDs).toEqual([ROLE_ADMIN]);
        expect(rules.Operations.Read.FilteredRoles.map(r => r.RoleID)).toEqual([ROLE_UI]);
        expect(rules.Operations.Read.DeniedRoleIDs).toEqual([ROLE_DENY_NO_FILTER, ROLE_DENY_WITH_FILTER]);
    });

    it('B2: keeps native write policies alongside a Read View wrapper when Read is View and writes are Native', () => {
        const driver = makeFakeDriver('sqlserver');
        const filters = new Map([
            [FILTER_OWN_ID, ownFilter],
            [FILTER_VIEW_ID, viewFilter],
        ]);
        const hybridPerms = [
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
        const plan = GenerateEntityRLSEnforcementPlan(driver, convEntity, hybridPerms, filters, catalog, { Mode: 'sensitive' });
        expect(plan.EffectiveLayer).toBe('View');
        expect(plan.NativeOperations).toEqual(['Create', 'Update', 'Delete']);
        expect(plan.EnforcementDDL).toContain('-- NATIVE sqlserver Conversation [Create,Update,Delete]');
        expect(plan.EnforcementDDL).toContain('-- VIEW sqlserver vwConversations [keepWrite=true]');
    });

    it('B2/S1: SafetyGate refuses *_Unfiltered, enforced base tables, and fn_rls_* on both SQL Server and PostgreSQL', () => {
        const protectedSet = BuildProtectedRLSBaseTableSet([convEntity], { Mode: 'sensitive' });
        expect(protectedSet.has('__mj.conversation')).toBe(true);

        for (const plat of ['sqlserver', 'postgresql'] as const) {
            const dialect = GetDialect(plat);
            expect(() => SafetyGate.AssertSafeToExecute('SELECT * FROM __mj.vwConversations_Unfiltered', dialect, true)).toThrow(/_Unfiltered/);
            expect(() => SafetyGate.AssertSafeToExecute('SELECT * FROM __mj.Conversation', dialect, true, { ProtectedBaseTables: protectedSet })).toThrow(/Conversation/);
            expect(() => SafetyGate.AssertSafeToExecute('SELECT __mj.fn_rls_conversation_read(1)', dialect, true)).toThrow(/fn_rls_conversation_read/);
            expect(() => SafetyGate.AssertSafeToExecute('SELECT ID FROM __mj.vwConversations', dialect, true, { ProtectedBaseTables: protectedSet })).not.toThrow();
        }
    });

    it('B3: FindDependentViewsForEntity discovers own BaseView plus other entities with FK/IS-A joins', () => {
        const detailEntity = makeEntity({
            ID: '33333333-3333-3333-3333-333333333333',
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'ConversationID' }],
        });
        Object.defineProperty(detailEntity.Fields[1], 'RelatedEntityID', { value: CONV_ID });
        const deps = FindDependentViewsForEntity(convEntity, [convEntity, detailEntity, usersEntity]);
        expect(deps.map(d => `${d.SchemaName}.${d.ViewName}`)).toEqual([
            '__mj.vwConversationDetails',
            '__mj.vwConversations',
        ]);
    });

    it('S5: warns at startup when EntityOverrides = on enables an Application-layer entity', () => {
        const badFilter = new RowLevelSecurityFilterInfo({
            ID: '12341234-1234-4234-8234-123412341234',
            Name: 'Unmapped Token Filter',
            FilterText: 'ID IN ({{ActingCompanyIDs}})',
        });
        Object.defineProperty(convEntity, 'Permissions', {
            value: [new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: badFilter.ID })],
            configurable: true,
        });
        const logged: string[] = [];
        const warnings = ValidateRLSRolloutAtStartup(
            [convEntity],
            [badFilter],
            { Mode: 'off', EntityOverrides: { 'MJ: Conversations': 'on' } },
            'sqlserver',
            msg => logged.push(msg)
        );
        expect(warnings).toHaveLength(1);
        expect(logged[0]).toContain("effective enforcement layer is 'Application'");
    });

    it('B2 VirtualEntity: skips virtual entities in BuildProtectedRLSBaseTableSet so BaseView is not refused', () => {
        const virtualEntity = makeEntity({
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'MJ: Latest Feature Values',
            SchemaName: '__mj',
            BaseTable: 'vwLatestFeatureValues',
            BaseView: 'vwLatestFeatureValues',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
        });
        Object.defineProperty(virtualEntity, 'VirtualEntity', { value: true, configurable: true });
        const protectedSet = BuildProtectedRLSBaseTableSet([convEntity, virtualEntity], { Mode: 'all' });
        expect(protectedSet.has('conversation')).toBe(true);
        expect(protectedSet.has('vwlatestfeaturevalues')).toBe(false);
        expect(protectedSet.has('__mj.vwlatestfeaturevalues')).toBe(false);
    });

    it('B2 allow-list parser screen & dynamic SQL refusal: refuses base tables, unknown/unparsed relations, (NOLOCK), trailing-space names, EXEC/sp_executesql/PG EXECUTE, while allowing registered BaseViews & CTEs', () => {
        const tsql = GetDialect('sqlserver');
        const pg = GetDialect('postgresql');
        const protectedSet = new Set(['__mj.conversation', 'conversation']);
        const entities = [convEntity, usersEntity];
        const opts = { ProtectedBaseTables: protectedSet, Entities: entities };

        // Registered BaseView + CTE passes on both dialects:
        expect(() =>
            SafetyGate.AssertSafeToExecute(`WITH c AS (SELECT ID FROM __mj.vwConversations) SELECT ID FROM c`, tsql, true, opts)
        ).not.toThrow();
        expect(() =>
            SafetyGate.AssertSafeToExecute(`WITH c AS (SELECT "ID" FROM "__mj"."vwConversations") SELECT "ID" FROM c`, pg, true, opts)
        ).not.toThrow();

        // Explicit allow-list entry (e.g. verified helper view) passes when listed, refused when omitted:
        expect(() =>
            SafetyGate.AssertSafeToExecute(`SELECT UserID FROM __mj.vwUserHeldAuthorizations`, tsql, true, opts)
        ).toThrow();
        expect(() =>
            SafetyGate.AssertSafeToExecute(`SELECT UserID FROM __mj.vwUserHeldAuthorizations`, tsql, true, {
                ...opts,
                AllowedRelations: new Set(['__mj.vwuserheldauthorizations']),
            })
        ).not.toThrow();

        // Base table bypass attempts (all Fable B2 vectors) MUST throw:
        const tsqlRefusals = [
            `SELECT * FROM __mj.Conversation (NOLOCK)`,
            `SELECT * FROM __mj.vwUsers a JOIN __mj.vwConversations b ON a.ID = b.ID, Conversation c`,
            `SELECT * FROM __mj.vwUsers WITH (NOLOCK), Conversation`,
            `SELECT * FROM [__mj].[Conversation ]`,
            `SELECT * FROM [__mj].[vwConversations_Unfiltered ]`,
            `SELECT * FROM __mj.vwUsers WHERE Name = 'unterminated`,
            `SELECT * FROM __mj.vwUsers /* unterminated`,
            `SELECT * FROM __mj.UnknownTableNotInAllowList`,
            `MERGE INTO __mj.vwUsers USING Conversation ON 1=0 WHEN MATCHED THEN DELETE`,
            // Dynamic SQL gates (IsReadOnlyQuery inside SafetyGate):
            `EXEC ('SELECT * FROM __mj.Conversation')`,
            `EXEC sp_executesql N'SELECT * FROM __mj.Conversation'`,
        ];
        for (const sqlText of tsqlRefusals) {
            expect(() => SafetyGate.AssertSafeToExecute(sqlText, tsql, true, opts), `Expected T-SQL refusal: ${sqlText}`).toThrow();
        }

        const pgRefusals = [
            `SELECT * FROM "__mj"."vwUsers" JOIN "__mj"."vwConversations" USING ("ID"), "Conversation"`,
            `TABLE "Conversation"`,
            `SELECT * FROM "__mj"."UnknownTableNotInAllowList"`,
            `EXECUTE 'SELECT * FROM "__mj"."Conversation"'`,
        ];
        for (const sqlText of pgRefusals) {
            expect(() => SafetyGate.AssertSafeToExecute(sqlText, pg, true, opts), `Expected PG refusal: ${sqlText}`).toThrow();
        }
    });
});
