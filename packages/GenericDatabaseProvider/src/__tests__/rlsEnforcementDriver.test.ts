import { describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    EntityPermissionInfo,
    RowLevelSecurityFilterInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type { RLSFilterCatalog } from '@memberjunction/sql-parser';
import {
    BuildProtectedRLSBaseTableSet,
    BuildRLSAllowedExpression,
    BuildRLSFilterCatalogFromMetadata,
    BuildRLSFilterEntitySchema,
    ClassifyRLSFilterRecord,
    CompileRLSEntityEnforcementRules,
    ComputeRLSEntityRuleHash,
    DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS,
    DEFAULT_SCHEMA_BOUND_HELPER_VIEWS,
    EvaluateRLSEntityRollout,
    FindDependentViewsForEntity,
    GenerateEntityRLSEnforcementPlan,
    IsRLSHelperViewSourceEntity,
    RLS_HELPER_VIEW_SOURCE_ENTITIES,
    RLS_RULE_HASH_FORMAT_VERSION,
    SanitizeSQLBlockComment,
    SanitizeSQLLineComment,
    ValidateRLSRolloutAtStartup,
    type IRowLevelSecurityEnforcementDriver,
    type RLSEntityEnforcementRules,
} from '../rlsEnforcementDriver.js';
import { SafetyGate } from '../composition/safetyGate.js';
import { ClientClauseScreen } from '../clientClauseScreen.js';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider.js';
import { RenderPipeline } from '../renderPipeline.js';
import { GetDialect, type SQLServerDialect } from '@memberjunction/sql-dialect';
import type { UserInfo } from '@memberjunction/core';

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    ParentID?: string | null;
    Fields: Array<{ Name: string; IsVirtual?: boolean; IsComputed?: boolean; IsPrimaryKey?: boolean; Type?: string; Length?: number; SQLFullType?: string }>;
    Permissions?: EntityPermissionInfo[];
}): EntityInfo {
    const entity = new EntityInfo({
        ID: init.ID,
        Name: init.Name,
        SchemaName: init.SchemaName,
        BaseTable: init.BaseTable,
        BaseView: init.BaseView,
        ParentID: init.ParentID ?? null,
    });
    if (init.Permissions) {
        Object.defineProperty(entity, 'Permissions', {
            value: init.Permissions,
            configurable: true,
        });
    }
    Object.defineProperty(entity, 'Fields', {
        value: init.Fields.map(f => ({
            Name: f.Name,
            // A plain column: no declared-column record.
            DeclaredColumnRecord: { Kind: 'None' },
            IsVirtual: Boolean(f.IsVirtual),
            IsComputed: Boolean(f.IsComputed),
            IsPrimaryKey: Boolean(f.IsPrimaryKey),
            Type: f.Type ?? 'uniqueidentifier',
            ...(typeof f.Length === 'number' ? { Length: f.Length } : {}),
            ...(f.SQLFullType ? { SQLFullType: f.SQLFullType } : {}),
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

    it('unconditionally excludes all RLS_HELPER_VIEW_SOURCE_ENTITIES (bootstrap + record-access tables) across off, sensitive, all, AllowBootstrapEntities, and EntityOverrides', () => {
        for (const entityName of RLS_HELPER_VIEW_SOURCE_ENTITIES) {
            expect(IsRLSHelperViewSourceEntity(entityName)).toBe(true);
            expect(IsRLSHelperViewSourceEntity(`  ${entityName.toLowerCase()}  `)).toBe(true);

            const target = { Name: entityName };
            expect(EvaluateRLSEntityRollout(target, { Mode: 'off' }).Enabled).toBe(false);
            expect(EvaluateRLSEntityRollout(target, { Mode: 'sensitive' }).Enabled).toBe(false);
            expect(EvaluateRLSEntityRollout(target, { Mode: 'all' }).Enabled).toBe(false);
            expect(EvaluateRLSEntityRollout(target, { Mode: 'all', AllowBootstrapEntities: true }).Enabled).toBe(false);

            const overrideRes = EvaluateRLSEntityRollout(target, {
                Mode: 'all',
                AllowBootstrapEntities: true,
                EntityOverrides: { [entityName]: 'on' },
            });
            expect(overrideRes.Enabled).toBe(false);
            expect(overrideRes.Warning).toContain(entityName);
        }

        const infraEntities = Array.from(RLS_HELPER_VIEW_SOURCE_ENTITIES, (name, idx) =>
            makeEntity({
                ID: `aaaaaaaa-0000-4000-8000-00000000000${idx + 1}`,
                Name: name,
                SchemaName: '__mj',
                BaseTable: `Infra${idx + 1}`,
                BaseView: `vwInfra${idx + 1}`,
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            })
        );
        const allProtected = BuildProtectedRLSBaseTableSet([convEntity, ...infraEntities], {
            Mode: 'all',
            AllowBootstrapEntities: true,
            EntityOverrides: Object.fromEntries(Array.from(RLS_HELPER_VIEW_SOURCE_ENTITIES, n => [n, 'on' as const])),
        });
        expect(allProtected.has('conversation')).toBe(true);
        for (let idx = 0; idx < infraEntities.length; idx++) {
            expect(allProtected.has(`infra${idx + 1}`)).toBe(false);
            expect(allProtected.has(`__mj.infra${idx + 1}`)).toBe(false);

            const plan = GenerateEntityRLSEnforcementPlan(
                makeFakeDriver('postgresql'),
                infraEntities[idx],
                [],
                new Map(),
                catalog,
                { Mode: 'all', AllowBootstrapEntities: true, EntityOverrides: { [infraEntities[idx].Name]: 'on' } },
            );
            expect(plan.Enabled).toBe(false);
        }
    });

    it('registers vwUserEffectivePrincipals typed ColumnTypes in DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS and BuildRLSFilterCatalogFromMetadata', () => {
        expect(DEFAULT_SCHEMA_BOUND_HELPER_VIEWS).toContain('vwUserEffectivePrincipals');
        expect(DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS.vwusereffectiveprincipals).toEqual({
            userid: 'uuid',
            principaltype: 'text',
            principalid: 'uuid',
            maxvisibilitytier: 'numeric',
            viahierarchy: 'boolean',
        });

        const grantEntity = makeEntity({
            ID: '99999999-1111-4111-8111-111111111111',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'EntityID', Type: 'uniqueidentifier' },
                { Name: 'RecordUUID', Type: 'uniqueidentifier' },
                { Name: 'PrincipalType', Type: 'nvarchar' },
                { Name: 'PrincipalID', Type: 'uniqueidentifier' },
                { Name: 'CanRead', Type: 'bit' },
                { Name: 'MaxVisibilityTier', Type: 'tinyint' },
                { Name: 'InheritUpHierarchy', Type: 'bit' },
                { Name: 'ExpiresAt', Type: 'datetimeoffset' },
            ],
        });
        const dealEntity = makeEntity({
            ID: '99999999-2222-4222-8222-222222222222',
            Name: 'Deals',
            SchemaName: 'dbo',
            BaseTable: 'Deal',
            BaseView: 'vwDeals',
            Fields: [{ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
        });

        const builtCatalog = BuildRLSFilterCatalogFromMetadata([usersEntity, grantEntity, dealEntity]);
        const uepSpec = builtCatalog.SchemaBoundViews?.find(v => v.ViewName === 'vwUserEffectivePrincipals');
        expect(uepSpec?.ColumnTypes).toEqual(DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS.vwusereffectiveprincipals);

        const grantFilter = new RowLevelSecurityFilterInfo({
            ID: 'ffffffff-1111-4111-8111-111111111111',
            Name: 'Deal Grant Filter',
            FilterText: `(
                EXISTS (
                    SELECT 1
                    FROM [__mj].[RecordAccessGrant] AS [rag]
                    INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep]
                        ON [uep].[PrincipalType] = [rag].[PrincipalType]
                       AND [uep].[PrincipalID] = [rag].[PrincipalID]
                    WHERE [rag].[EntityID] = '99999999-2222-4222-8222-222222222222'
                      AND [rag].[RecordUUID] = [ID]
                      AND [uep].[UserID] = '{{UserID}}'
                      AND [rag].[CanRead] = 1
                      AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                      AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                      AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
                )
            )`,
            PlatformVariants: JSON.stringify({
                FilterText: {
                    postgresql: `(
                        EXISTS (
                            SELECT 1
                            FROM "__mj"."RecordAccessGrant" AS rag
                            INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep
                                ON uep."PrincipalType" = rag."PrincipalType"
                               AND uep."PrincipalID" = rag."PrincipalID"
                            WHERE rag."EntityID" = '99999999-2222-4222-8222-222222222222'
                              AND rag."RecordUUID" = "ID"
                              AND uep."UserID" = '{{UserID}}'
                              AND rag."CanRead" = TRUE
                              AND uep."MaxVisibilityTier" <= rag."MaxVisibilityTier"
                              AND (rag."InheritUpHierarchy" = TRUE OR uep."ViaHierarchy" = FALSE)
                              AND (rag."ExpiresAt" IS NULL OR rag."ExpiresAt" > NOW())
                        )
                    )`,
                },
            }),
        });

        const analysis = ClassifyRLSFilterRecord(grantFilter, [dealEntity], builtCatalog);
        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');
        expect(analysis.Platforms.sqlserver.Reasons).toEqual([]);
        expect(analysis.Platforms.postgresql.Reasons).toEqual([]);
    });

    it('blocks direct client queries against record-access substrate views in ClientClauseScreen unless explicitly allow-listed', async () => {
        const substrateSpecs: Array<{ name: string; table: string; view: string }> = [
            { name: 'MJ: Principal Group Members', table: 'PrincipalGroupMember', view: 'vwPrincipalGroupMembers' },
            { name: 'MJ: Record Hierarchy Closures', table: 'RecordHierarchyClosure', view: 'vwRecordHierarchyClosures' },
            { name: 'MJ: Record Access Grants', table: 'RecordAccessGrant', view: 'vwRecordAccessGrants' },
            { name: 'MJ: Entity Access Policies', table: 'EntityAccessPolicy', view: 'vwEntityAccessPolicies' },
        ];
        const entities = substrateSpecs.map((s, idx) => {
            const entId = `88888888-0000-4000-8000-00000000000${idx + 1}`;
            return makeEntity({
                ID: entId,
                Name: s.name,
                SchemaName: '__mj',
                BaseTable: s.table,
                BaseView: s.view,
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: entId,
                        RoleID: ROLE_UI,
                        Role: 'UI',
                        CanRead: true,
                    }),
                ],
            });
        });
        const tsql = GetDialect('sqlserver');
        const pg = GetDialect('postgresql');

        for (const s of substrateSpecs) {
            expect(() =>
                ClientClauseScreen.AssertStatementRelationsAllowListed(`SELECT ID FROM __mj.${s.view}`, entities, tsql)
            ).toThrow(/internal record-access substrate entity/);
            expect(() =>
                ClientClauseScreen.AssertStatementRelationsAllowListed(`SELECT "ID" FROM "__mj"."${s.view}"`, entities, pg)
            ).toThrow(/internal record-access substrate entity/);

            // Explicitly allow-listed server paths still permit the view
            expect(() =>
                ClientClauseScreen.AssertStatementRelationsAllowListed(`SELECT ID FROM __mj.${s.view}`, entities, tsql, {
                    AllowedRelations: new Set([`__mj.${s.view.toLowerCase()}`]),
                })
            ).not.toThrow();
        }

        // Index entities (non-policy) are also blocked in AssertClauseUsesEntityBaseViews and AssertUnscopedRead
        // for non-system callers (including Owner under mode='off'), and refused in RunView/Datasets/RunQuery.
        const ownerUser = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Owner Alice',
            Email: 'owner@example.com',
            Type: 'Owner',
            UserRoles: [{ UserID: '11111111-1111-4111-8111-111111111111', RoleID: ROLE_UI, Role: 'UI' }],
        } as unknown as UserInfo;
        const sysUser = {
            ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e',
            Name: 'System',
            Email: 'system@example.com',
            Type: 'Owner',
            UserRoles: [{ UserID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e', RoleID: ROLE_UI, Role: 'UI' }],
        } as unknown as UserInfo;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === sysUser.ID)
        );
        try {
            expect(() =>
                ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                    `ID IN (SELECT ID FROM __mj.vwRecordAccessGrants)`,
                    'ExtraFilter',
                    entities,
                    tsql,
                    ownerUser
                )
            ).toThrow(/internal record-access index entity/);

            for (const indexEntity of entities.slice(0, 3)) {
                expect(() =>
                    ClientClauseScreen.AssertUnscopedRead(indexEntity, ownerUser, 'ExtraFilter')
                ).toThrow(/internal record-access index entity/);
                expect(() =>
                    ClientClauseScreen.AssertUnscopedRead(indexEntity, sysUser, 'ExtraFilter')
                ).not.toThrow();
                expect(() =>
                    ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(
                        `SELECT ID FROM __mj.${indexEntity.BaseView}`,
                        entities,
                        tsql,
                        ownerUser,
                        'ad-hoc query'
                    )
                ).toThrow(/internal record-access/i);
            }

            const mockProv = Object.create(GenericDatabaseProvider.prototype) as unknown as {
                Entities: EntityInfo[];
                PlatformKey: string;
                Dialect: SQLServerDialect;
                CurrentUser: UserInfo;
                EntityByName: (n: string) => EntityInfo | undefined;
                ValidateUserProvidedSQLClause: () => boolean;
                RunViewCore: (params: { EntityName: string }, contextUser?: UserInfo) => Promise<{ Success: boolean; ErrorMessage?: string }>;
                readPermissionError: (entityInfo: EntityInfo, user: UserInfo) => Error | null;
                resolveDatasetItemScope: (
                    datasetName: string,
                    item: Record<string, unknown>,
                    itemFilters: unknown,
                    contextUser: UserInfo | undefined
                ) => { Refusal: string | null };
            };
            Object.defineProperties(mockProv, {
                Entities: { value: entities, configurable: true },
                PlatformKey: { value: 'sqlserver', configurable: true },
                Dialect: { value: tsql, configurable: true },
                CurrentUser: { value: ownerUser, configurable: true },
                EntityByName: { value: (n: string) => entities.find((e) => e.Name === n), configurable: true },
                ValidateUserProvidedSQLClause: { value: () => true, configurable: true },
                IsCallerInAmbientTransaction: { value: () => false, configurable: true },
                _inFlightRunViews: { value: new Map(), configurable: true },
            });
            for (const indexEntity of entities.slice(0, 3)) {
                const refusal = mockProv.resolveDatasetItemScope(
                    'CustomDataset',
                    { Code: 'IdxItem', Entity: indexEntity.Name },
                    undefined,
                    ownerUser
                );
                expect(refusal.Refusal).toMatch(/internal server-only entity/i);
                const sysRefusal = mockProv.resolveDatasetItemScope(
                    'CustomDataset',
                    { Code: 'IdxItem', Entity: indexEntity.Name },
                    undefined,
                    sysUser
                );
                expect(sysRefusal.Refusal).toBeNull();

                expect(mockProv.readPermissionError(indexEntity, ownerUser)?.message).toMatch(/internal server-only entity/i);
                expect(mockProv.readPermissionError(indexEntity, sysUser)).toBeNull();

                const runViewResult = await mockProv.RunViewCore({ EntityName: indexEntity.Name }, ownerUser);
                expect(runViewResult.Success).toBe(false);
                expect(runViewResult.ErrorMessage).toMatch(/internal server-only entity/i);
            }
        } finally {
            sysSpy.mockRestore();
        }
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

    it('B2/S1: SafetyGate refuses *_Unfiltered, enforced base tables, fn_rls_*, and missing Entities when enforcement is active on both SQL Server and PostgreSQL', () => {
        const protectedSet = BuildProtectedRLSBaseTableSet([convEntity], { Mode: 'sensitive' });
        expect(protectedSet.has('__mj.conversation')).toBe(true);
        const entities = [convEntity, usersEntity];

        for (const plat of ['sqlserver', 'postgresql'] as const) {
            const dialect = GetDialect(plat);
            expect(() => SafetyGate.AssertSafeToExecute('SELECT * FROM __mj.vwConversations_Unfiltered', dialect, true)).toThrow(/_Unfiltered/);
            expect(() => SafetyGate.AssertSafeToExecute('SELECT * FROM __mj.Conversation', dialect, true, { ProtectedBaseTables: protectedSet, Entities: entities })).toThrow(/Conversation/);
            expect(() => SafetyGate.AssertSafeToExecute('SELECT __mj.fn_rls_conversation_read(1)', dialect, true)).toThrow(/fn_rls_conversation_read/);
            // Item 7: Approved saved queries (SkipRelationAllowList: true) MUST STILL refuse *_Unfiltered,
            // fn_rls_* predicate functions, and RLS-protected base tables on both dialects.
            expect(() =>
                SafetyGate.AssertSafeToExecute('SELECT * FROM __mj.vwConversations_Unfiltered', dialect, true, {
                    ProtectedBaseTables: protectedSet,
                    Entities: entities,
                    SkipRelationAllowList: true,
                })
            ).toThrow(/_Unfiltered/);
            expect(() =>
                SafetyGate.AssertSafeToExecute('SELECT * FROM __mj.fn_rls_Conversation_read(1)', dialect, true, {
                    ProtectedBaseTables: protectedSet,
                    Entities: entities,
                    SkipRelationAllowList: true,
                })
            ).toThrow(/fn_rls_Conversation_read/i);
            expect(() =>
                SafetyGate.AssertSafeToExecute('SELECT * FROM __mj.Conversation', dialect, true, {
                    ProtectedBaseTables: protectedSet,
                    Entities: entities,
                    SkipRelationAllowList: true,
                })
            ).toThrow(/Conversation/);
            // Fail closed when ProtectedBaseTables is active but Entities is omitted:
            expect(() => SafetyGate.AssertSafeToExecute('SELECT ID FROM __mj.vwConversations', dialect, true, { ProtectedBaseTables: protectedSet })).toThrow(/entity metadata is required/);
            expect(() => SafetyGate.AssertSafeToExecute('SELECT ID FROM __mj.vwConversations', dialect, true, { ProtectedBaseTables: protectedSet, Entities: entities })).not.toThrow();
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

    it('does not enumerate entities when rollout is off with empty overrides', () => {
        const entities = [convEntity];
        const iterate = vi.spyOn(entities, Symbol.iterator);
        expect(BuildProtectedRLSBaseTableSet(entities, { Mode: 'off', EntityOverrides: {} }).size).toBe(0);
        expect(iterate).not.toHaveBeenCalled();
    });

    it('reads permissions only when they can add a table, retaining both directions of overrides', () => {
        const entity = makeEntity({
            ID: CONV_ID, Name: convEntity.Name, SchemaName: '__mj', BaseTable: 'Conversation',
            BaseView: 'vwConversations', Fields: [{ Name: 'ID', IsPrimaryKey: true }],
        });
        const permissions = vi.fn(() => [new EntityPermissionInfo({
            EntityID: CONV_ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: FILTER_OWN_ID,
        })]);
        Object.defineProperty(entity, 'Permissions', { get: permissions });
        const tables = new Set(['conversation', '__mj.conversation']);
        const enabled = { [entity.Name]: 'on' } as const;
        const disabled = { [entity.Name]: 'off' } as const;
        expect(BuildProtectedRLSBaseTableSet([entity], null).size).toBe(0);
        expect(BuildProtectedRLSBaseTableSet([entity], { Mode: 'off' }).size).toBe(0);
        expect(BuildProtectedRLSBaseTableSet([entity], { Mode: 'off', EntityOverrides: enabled })).toEqual(tables);
        expect(BuildProtectedRLSBaseTableSet([entity], { Mode: 'all', EntityOverrides: disabled }).size).toBe(0);
        expect(BuildProtectedRLSBaseTableSet([entity], { Mode: 'sensitive' }, true)).toEqual(tables);
        expect(permissions).not.toHaveBeenCalled();
        expect(BuildProtectedRLSBaseTableSet([entity], { Mode: 'off' }, true)).toEqual(tables);
        expect(BuildProtectedRLSBaseTableSet([entity], { Mode: 'all', EntityOverrides: disabled }, true)).toEqual(tables);
        expect(permissions).toHaveBeenCalledTimes(2);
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

    it('B2.2 switch-off and active-enforcement expression FROM forms: off mode performs no base-table scan, and active mode allows IS [NOT] DISTINCT FROM, EXTRACT, TRIM, and SUBSTRING on columns sharing table names', () => {
        const tsql = GetDialect('sqlserver');
        const pg = GetDialect('postgresql');
        const roleEntity = makeEntity({
            ID: '44444444-4444-4444-8444-444444444444',
            Name: 'MJ: Roles',
            SchemaName: '__mj',
            BaseTable: 'Role',
            BaseView: 'vwRoles',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'Role' }, { Name: 'Task' }, { Name: 'List' }, { Name: 'Action' }, { Name: 'Query' }],
        });
        const taskEntity = makeEntity({
            ID: '55555555-5555-4555-8555-555555555555',
            Name: 'MJ: Tasks',
            SchemaName: '__mj',
            BaseTable: 'Task',
            BaseView: 'vwTasks',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
        });
        const actionEntity = makeEntity({
            ID: '66666666-6666-4666-8666-666666666666',
            Name: 'MJ: Actions',
            SchemaName: '__mj',
            BaseTable: 'Action',
            BaseView: 'vwActions',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
        });
        const entities = [convEntity, usersEntity, roleEntity, taskEntity, actionEntity];
        const readerUser: UserInfo = {
            ID: '11111111-2222-3333-4444-555555555555',
            Email: 'reader@example.com',
            UserRoles: [{ RoleID: ROLE_UI, Role: 'UI' }],
        } as UserInfo;
        // Grant unscoped CanRead on vwRoles / vwUsers for readerUser
        Object.defineProperty(roleEntity, 'Permissions', {
            value: [new EntityPermissionInfo({ EntityID: roleEntity.ID, RoleID: ROLE_UI, CanRead: true })],
            configurable: true,
        });
        Object.defineProperty(usersEntity, 'Permissions', {
            value: [new EntityPermissionInfo({ EntityID: usersEntity.ID, RoleID: ROLE_UI, CanRead: true })],
            configurable: true,
        });

        // Switch OFF (`BuildProtectedRLSBaseTableSet` returns empty set; no derived refuse-list runs):
        const offSet = BuildProtectedRLSBaseTableSet(entities, { Mode: 'off' });
        expect(offSet.size).toBe(0);

        // Switch ON (`Mode: 'all'` includes bare names `role`, `task`, `action`, `user`, `conversation`):
        const onSet = BuildProtectedRLSBaseTableSet(entities, { Mode: 'all' });
        expect(onSet.has('role')).toBe(true);
        expect(onSet.has('task')).toBe(true);
        expect(onSet.has('action')).toBe(true);

        // PostgreSQL expression-FROM forms that parse in PostgresQL grammar (IS DISTINCT FROM, EXTRACT, TRIM)
        // pass both when switch is OFF and when switch is ON with bare protected names (`role`, `task`, `action`):
        const pgExprFromClauses = [
            `TRIM(BOTH ' ' FROM Task) = 'open'`,
            `EXTRACT(YEAR FROM Action) = 2026`,
            `Name IS DISTINCT FROM Role`,
        ];
        for (const clause of pgExprFromClauses) {
            expect(() => ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'ExtraFilter', entities, pg, readerUser)).not.toThrow();
            expect(() => ClientClauseScreen.ScreenAgentClause(clause, 'Filter', entities, pg, readerUser)).not.toThrow();
            expect(() => ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'ExtraFilter', entities, pg, readerUser, { ProtectedBaseTables: onSet })).not.toThrow();
            expect(() => ClientClauseScreen.ScreenAgentClause(clause, 'Filter', entities, pg, readerUser, onSet)).not.toThrow();
            const fullSql = `SELECT ID FROM __mj.vwRoles WHERE ${clause}`;
            expect(() => ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(fullSql, entities, pg, readerUser, 'SQL')).not.toThrow();
            expect(() => ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(fullSql, entities, pg, readerUser, 'SQL', onSet)).not.toThrow();
            expect(() => ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(fullSql, entities, pg, readerUser, 'SQL')).not.toThrow();
            expect(() => ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(fullSql, entities, pg, readerUser, 'SQL', onSet)).not.toThrow();
        }
        // SUBSTRING(... FROM ...) and IS NOT DISTINCT FROM also pass AssertNoForbiddenRLSObjects on both dialects:
        for (const dialect of [tsql, pg]) {
            expect(() => ClientClauseScreen.AssertNoForbiddenRLSObjects(`SELECT SUBSTRING(Role FROM 1 FOR 3), TRIM(BOTH ' ' FROM Task), EXTRACT(YEAR FROM Action) FROM __mj.vwRoles WHERE Name IS NOT DISTINCT FROM Role`, dialect, 'SQL', onSet)).not.toThrow();
            // Columns sharing protected table names in normal T-SQL / PG predicates pass on both OFF and ON:
            const colClause = `Role = 'Admin' AND Task = 'Open' AND Action = 'Run'`;
            expect(() => ClientClauseScreen.AssertClauseUsesEntityBaseViews(colClause, 'ExtraFilter', entities, dialect, readerUser)).not.toThrow();
            expect(() => ClientClauseScreen.AssertClauseUsesEntityBaseViews(colClause, 'ExtraFilter', entities, dialect, readerUser, { ProtectedBaseTables: onSet })).not.toThrow();
        }
    });

    it('B2.3 CTE shadowing and inner-scope isolation: refuses CTEs shadowing protected tables or *_Unfiltered views and refuses inner-scope CTE names used outside their scope on both dialects', () => {
        const tsql = GetDialect('sqlserver');
        const pg = GetDialect('postgresql');
        const protectedSet = new Set(['__mj.conversation', 'conversation']);
        const entities = [convEntity, usersEntity];
        const opts = { ProtectedBaseTables: protectedSet, Entities: entities };

        for (const dialect of [tsql, pg]) {
            const cteShadowAttacks = [
                // CTE body reads protected base table:
                `WITH Conversation AS (SELECT ID FROM __mj.Conversation) SELECT ID FROM Conversation`,
                // CTE shadows protected table name while outer query references schema-qualified physical table:
                `WITH Conversation AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM __mj.Conversation`,
                // CTE named after protected base table even when body reads an allowed view:
                `WITH Conversation AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM Conversation`,
                // CTE non-recursive self-reference matching protected table:
                `WITH Conversation AS (SELECT ID FROM Conversation) SELECT ID FROM Conversation`,
                // CTE named like *_Unfiltered view:
                `WITH vwConversations_Unfiltered AS (SELECT ID FROM __mj.vwConversations_Unfiltered) SELECT ID FROM vwConversations_Unfiltered`,
                `WITH vwConversations_Unfiltered AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM __mj.vwConversations_Unfiltered`,
                `WITH vwConversations_Unfiltered AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM vwConversations_Unfiltered`,
                // Inner-scope CTE must NOT allow-list the same unknown name outside its scope:
                `SELECT sub.ID FROM (WITH inner_secret AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM inner_secret) sub JOIN inner_secret ON sub.ID = inner_secret.ID`,
                `SELECT ID FROM __mj.vwUsers WHERE EXISTS (WITH inner_secret AS (SELECT ID FROM __mj.vwUsers) SELECT 1 FROM inner_secret) AND EXISTS (SELECT 1 FROM inner_secret)`,
                `WITH first_cte AS (WITH inner_secret AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM inner_secret), second_cte AS (SELECT ID FROM inner_secret) SELECT ID FROM second_cte`,
                `(WITH inner_secret AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM inner_secret) UNION ALL SELECT ID FROM inner_secret`,
            ];
            for (const sqlText of cteShadowAttacks) {
                expect(
                    () => ClientClauseScreen.AssertStatementRelationsAllowListed(sqlText, entities, dialect, { ProtectedBaseTables: protectedSet, Label: 'CTE-test' }),
                    `Expected allow-list refusal (${dialect.Key}): ${sqlText}`
                ).toThrow();
                expect(
                    () => SafetyGate.AssertSafeToExecute(sqlText, dialect, true, opts),
                    `Expected SafetyGate refusal (${dialect.Key}): ${sqlText}`
                ).toThrow();
            }

            // Positive control: legitimately scoped outer CTE over an entity base view passes:
            expect(() =>
                ClientClauseScreen.AssertStatementRelationsAllowListed(
                    `WITH safe_cte AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM safe_cte WHERE ID IN (SELECT ID FROM safe_cte)`,
                    entities,
                    dialect,
                    { ProtectedBaseTables: protectedSet, Label: 'CTE-test' }
                )
            ).not.toThrow();
        }

        // PostgreSQL WITH RECURSIVE smuggling attempt:
        expect(() =>
            ClientClauseScreen.AssertStatementRelationsAllowListed(
                `WITH RECURSIVE Conversation AS (SELECT "ID" FROM "__mj"."Conversation" UNION ALL SELECT "ID" FROM Conversation) SELECT "ID" FROM Conversation`,
                entities,
                pg,
                { ProtectedBaseTables: protectedSet, Label: 'CTE-test' }
            )
        ).toThrow();
    });

    it('B2.1 per-path coverage: RenderPipeline, ClientClauseScreen (clauses, ad-hoc, draft, agent, REST view clauses), and ProtectedBaseTablesOf enforce the allow-list', () => {
        const tsql = GetDialect('sqlserver');
        const pg = GetDialect('postgresql');
        const protectedSet = BuildProtectedRLSBaseTableSet([convEntity], { Mode: 'sensitive' });
        const entities = [convEntity, usersEntity];
        const readerUser: UserInfo = {
            ID: '11111111-2222-3333-4444-555555555555',
            Email: 'reader@example.com',
            UserRoles: [{ RoleID: ROLE_UI, Role: 'UI' }],
        } as UserInfo;
        Object.defineProperty(usersEntity, 'Permissions', {
            value: [new EntityPermissionInfo({ EntityID: usersEntity.ID, RoleID: ROLE_UI, CanRead: true })],
            configurable: true,
        });

        // 1. RenderPipeline.Run (used by approved stored queries, draft stored queries, ad-hoc SQL, TestQuerySQL, DataContext SQL):
        expect(() =>
            RenderPipeline.Run(`SELECT ID FROM __mj.UnknownRawTable`, {
                Platform: 'sqlserver',
                ContextUser: readerUser,
                RequireReadStatement: true,
                ProtectedBaseTables: protectedSet,
                Entities: entities,
            })
        ).toThrow();
        expect(() =>
            RenderPipeline.Run(`SELECT ID FROM __mj.Conversation`, {
                Platform: 'sqlserver',
                ContextUser: readerUser,
                RequireReadStatement: true,
                ProtectedBaseTables: protectedSet,
                Entities: entities,
            })
        ).toThrow();
        expect(() =>
            RenderPipeline.Run(`SELECT ID FROM __mj.vwConversations`, {
                Platform: 'sqlserver',
                ContextUser: readerUser,
                RequireReadStatement: true,
                ProtectedBaseTables: protectedSet,
                Entities: entities,
            })
        ).not.toThrow();

        // 2. ClientClauseScreen.ScreenViewClauses (ExtraFilter, OrderBy, OverrideExcludeFilter — GraphQL + REST view ops):
        for (const dialect of [tsql, pg]) {
            expect(() =>
                ClientClauseScreen.ScreenViewClauses(
                    { ExtraFilter: `ID IN (SELECT ID FROM __mj.Conversation)` },
                    entities,
                    dialect,
                    readerUser,
                    protectedSet
                )
            ).toThrow();
            expect(() =>
                ClientClauseScreen.ScreenViewClauses(
                    { OrderBy: `(SELECT TOP 1 ID FROM __mj.UnknownRawTable)` },
                    entities,
                    dialect,
                    readerUser,
                    protectedSet
                )
            ).toThrow();
            expect(() =>
                ClientClauseScreen.ScreenViewClauses(
                    { ExtraFilter: `ID IN (SELECT ID FROM __mj.vwUsers)`, OrderBy: `ID DESC` },
                    entities,
                    dialect,
                    readerUser,
                    protectedSet
                )
            ).not.toThrow();
        }

        // 3. ClientClauseScreen.ScreenAgentClause (Agent Filter / OrderBy):
        expect(() =>
            ClientClauseScreen.ScreenAgentClause(`ID IN (SELECT ID FROM __mj.Conversation)`, 'Filter', entities, tsql, readerUser, protectedSet)
        ).toThrow();
        expect(() =>
            ClientClauseScreen.ScreenAgentClause(`ID IN (SELECT ID FROM __mj.UnknownRawTable)`, 'Filter', entities, tsql, readerUser, protectedSet)
        ).toThrow();

        // 4. ClientClauseScreen.ProtectedBaseTablesOf helper:
        expect(ClientClauseScreen.ProtectedBaseTablesOf({ GetProtectedRLSBaseTables: () => new Set<string>() })).toBeUndefined();
        expect(ClientClauseScreen.ProtectedBaseTablesOf({ GetProtectedRLSBaseTables: () => protectedSet })).toBe(protectedSet);
        expect(ClientClauseScreen.ProtectedBaseTablesOf({})).toBeUndefined();
    });

    it('detects N-hop mutual RLS policy cycles on PostgreSQL without wrapping non-cyclic cross-table policies', () => {
        const PARENT_ID = '33333333-1111-1111-1111-111111111111';
        const CHILD_ID = '33333333-2222-2222-2222-222222222222';
        const LEAF_ID = '33333333-3333-3333-3333-333333333333';
        const F_PARENT_READ = '44444444-1111-1111-1111-111111111111';
        const F_CHILD_READ = '44444444-2222-2222-2222-222222222222';
        const F_LEAF_READ = '44444444-3333-3333-3333-333333333333';

        const parentEntity = makeEntity({
            ID: PARENT_ID,
            Name: 'Cycle Parent',
            SchemaName: '__mj',
            BaseTable: 'CycleParent',
            BaseView: 'vwCycleParents',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
        });
        const childEntity = makeEntity({
            ID: CHILD_ID,
            Name: 'Cycle Child',
            SchemaName: '__mj',
            BaseTable: 'CycleChild',
            BaseView: 'vwCycleChildren',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'ParentID' }],
        });
        const leafEntity = makeEntity({
            ID: LEAF_ID,
            Name: 'Acyclic Leaf',
            SchemaName: '__mj',
            BaseTable: 'AcyclicLeaf',
            BaseView: 'vwAcyclicLeaves',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
        });

        const parentPerm = new EntityPermissionInfo({
            EntityID: PARENT_ID,
            RoleID: ROLE_UI,
            CanRead: true,
            ReadRLSFilterID: F_PARENT_READ,
        });
        const childPerm = new EntityPermissionInfo({
            EntityID: CHILD_ID,
            RoleID: ROLE_UI,
            CanRead: true,
            ReadRLSFilterID: F_CHILD_READ,
            CanCreate: true,
            CreateRLSFilterID: F_CHILD_READ,
        });
        const leafPerm = new EntityPermissionInfo({
            EntityID: LEAF_ID,
            RoleID: ROLE_UI,
            CanRead: true,
            ReadRLSFilterID: F_LEAF_READ,
        });

        Object.defineProperty(parentEntity, 'Permissions', { value: [parentPerm], configurable: true });
        Object.defineProperty(childEntity, 'Permissions', { value: [childPerm], configurable: true });
        Object.defineProperty(leafEntity, 'Permissions', { value: [leafPerm], configurable: true });

        // Parent <-> Child forms a 2-hop mutual cycle; AcyclicLeaf -> CycleParent does NOT cycle back to AcyclicLeaf.
        const parentFilter = new RowLevelSecurityFilterInfo({
            ID: F_PARENT_READ,
            Name: 'Parent references Child',
            FilterText: `"UserID" = '{{UserID}}' OR "ID" IN (SELECT c."ParentID" FROM "__mj"."CycleChild" c)`,
        });
        const childFilter = new RowLevelSecurityFilterInfo({
            ID: F_CHILD_READ,
            Name: 'Child references Parent',
            FilterText: `"ParentID" IN (SELECT p."ID" FROM "__mj"."CycleParent" p WHERE p."UserID" = '{{UserID}}')`,
        });
        const leafFilter = new RowLevelSecurityFilterInfo({
            ID: F_LEAF_READ,
            Name: 'Leaf references Parent one-way',
            FilterText: `"UserID" IN (SELECT p."UserID" FROM "__mj"."CycleParent" p WHERE p."UserID" = '{{UserID}}')`,
        });

        const allEntities = [parentEntity, childEntity, leafEntity];
        const cycleCatalog = BuildRLSFilterCatalogFromMetadata(allEntities);
        const filtersMap = new Map<string, RowLevelSecurityFilterInfo>([
            [F_PARENT_READ, parentFilter],
            [F_CHILD_READ, childFilter],
            [F_LEAF_READ, leafFilter],
        ]);

        // PostgreSQL: both cyclic entities get SECURITY DEFINER helpers (Read + cyclic Write).
        const pgParentRules = CompileRLSEntityEnforcementRules(parentEntity, [parentPerm], filtersMap, cycleCatalog, 'postgresql', allEntities);
        expect(pgParentRules.Operations.Read.RequiresSelfReferenceHelper).toBe(true);
        expect(pgParentRules.RequiresSelfReferenceHelper).toBe(true);

        const pgChildRules = CompileRLSEntityEnforcementRules(childEntity, [childPerm], filtersMap, cycleCatalog, 'postgresql', allEntities);
        expect(pgChildRules.Operations.Read.RequiresSelfReferenceHelper).toBe(true);
        expect(pgChildRules.Operations.Create.RequiresSelfReferenceHelper).toBe(true);

        // PostgreSQL: non-cyclic AcyclicLeaf -> CycleParent stays inline (no unnecessary helper).
        const pgLeafRules = CompileRLSEntityEnforcementRules(leafEntity, [leafPerm], filtersMap, cycleCatalog, 'postgresql', allEntities);
        expect(pgLeafRules.Operations.Read.RequiresSelfReferenceHelper).toBe(false);
        expect(pgLeafRules.RequiresSelfReferenceHelper).toBe(false);

        // SQL Server: TVFs never recurse across policies, so RequiresSelfReferenceHelper remains false.
        const sqlParentRules = CompileRLSEntityEnforcementRules(parentEntity, [parentPerm], filtersMap, cycleCatalog, 'sqlserver', allEntities);
        expect(sqlParentRules.Operations.Read.RequiresSelfReferenceHelper).toBe(false);
    });

    it('excludes unbounded LOB and NVARCHAR(MAX) columns from RequiredIndexes while keeping indexable key columns', () => {
        const LOB_ENTITY_ID = '55555555-1111-1111-1111-111111111111';
        const F_LOB_ID = '66666666-1111-1111-1111-111111111111';

        const lobEntity = makeEntity({
            ID: LOB_ENTITY_ID,
            Name: 'LOB Test Entity',
            SchemaName: '__mj',
            BaseTable: 'LobTest',
            BaseView: 'vwLobTests',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'UserID', Type: 'uniqueidentifier' },
                { Name: 'AdditionalData', Type: 'nvarchar', Length: -1, SQLFullType: 'NVARCHAR(MAX)' },
                { Name: 'Notes', Type: 'text' },
            ],
        });

        const lobFilter = new RowLevelSecurityFilterInfo({
            ID: F_LOB_ID,
            Name: 'UserID + LOB filter',
            FilterText: `UserID = '{{UserID}}' AND AdditionalData LIKE '%"inherit":true%' AND Notes LIKE '%ok%'`,
        });
        const lobPerm = new EntityPermissionInfo({
            EntityID: LOB_ENTITY_ID,
            RoleID: ROLE_UI,
            CanRead: true,
            ReadRLSFilterID: F_LOB_ID,
        });
        const lobCatalog = BuildRLSFilterCatalogFromMetadata([lobEntity]);
        const rules = CompileRLSEntityEnforcementRules(
            lobEntity,
            [lobPerm],
            new Map([[F_LOB_ID, lobFilter]]),
            lobCatalog,
            'sqlserver',
            [lobEntity]
        );

        const idxCols = rules.RequiredIndexes.flatMap(i => i.Columns);
        expect(idxCols).toContain('UserID');
        expect(idxCols).not.toContain('AdditionalData');
        expect(idxCols).not.toContain('Notes');
    });

    it('SanitizeSQLBlockComment and SanitizeSQLLineComment neutralize block/line comments, newlines, control chars, and PostgreSQL dollar-quote delimiters', () => {
        const hostile = "Role */ DROP TABLE x; /* -- $$ $mj_rls_fn$ $tag$\r\nSELECT 1\x00";
        for (const fn of [SanitizeSQLBlockComment, SanitizeSQLLineComment]) {
            const cleaned = fn(hostile);
            expect(cleaned).not.toContain('/*');
            expect(cleaned).not.toContain('*/');
            expect(cleaned).not.toContain('--');
            expect(cleaned).not.toContain('$$');
            expect(cleaned).not.toContain('$mj_rls_fn$');
            expect(cleaned).not.toContain('$tag$');
            expect(cleaned).not.toMatch(/[\r\n\t\x00-\x1F\x7F]/);
            // Nested/constructed breakout patterns must also converge to fixed point
            expect(fn('/*/ *//* $$$ $a$$b$')).not.toMatch(/\/\*|\*\/|--|\$[A-Za-z0-9_]*\$/);
        }
    });

    it('ComputeRLSEntityRuleHash incorporates bumped RLS_RULE_HASH_FORMAT_VERSION so warm reconciles re-apply helper ACL hardening and compile-barrier upgrades', () => {
        expect(RLS_RULE_HASH_FORMAT_VERSION).toBe('v9-ss-inline-compact-rolematch');
        const convEntity = makeEntity({
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
            ],
        });
        const filter = new RowLevelSecurityFilterInfo({
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'Own Conversations',
            FilterText: "UserID = '{{UserID}}'",
        });
        const perm = new EntityPermissionInfo({
            EntityID: convEntity.ID,
            RoleID: ROLE_UI,
            CanRead: true,
            ReadRLSFilterID: filter.ID,
        });
        const catalog = BuildRLSFilterCatalogFromMetadata([convEntity]);
        const rules = CompileRLSEntityEnforcementRules(
            convEntity,
            [perm],
            new Map([[filter.ID, filter]]),
            catalog,
            'postgresql',
            [convEntity]
        );
        const hash = ComputeRLSEntityRuleHash(rules);
        expect(hash).toMatch(/^[a-f0-9]{16,}$/);
        // Deterministic on repeat calls
        expect(ComputeRLSEntityRuleHash(rules)).toBe(hash);
    });

    it('treats persisted/stored computed columns (IsVirtual=true, IsComputed=true) as BaseTableColumns across entity and IS-A ParentChain for Native classification', () => {
        const ragEntity = makeEntity({
            ID: '66666666-6666-4666-8666-666666666666',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'EntityID' },
                { Name: 'RecordUUID' },
                { Name: 'RecordKey', Type: 'nvarchar' },
                { Name: 'CanRead', Type: 'bit' },
            ],
        });
        const convWithComputed = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'LinkedEntityID' },
                { Name: 'LinkedRecordID', Type: 'nvarchar' },
                { Name: 'LinkedRecordUUID', IsVirtual: true, IsComputed: true, Type: 'uniqueidentifier', SQLFullType: 'UNIQUEIDENTIFIER' },
                { Name: 'User', IsVirtual: true, IsComputed: false, Type: 'nvarchar' },
            ],
        });
        const commentChild = makeEntity({
            ID: '77777777-7777-4777-8777-777777777777',
            Name: 'MJ: Comments',
            SchemaName: '__mj',
            BaseTable: 'Comment',
            BaseView: 'vwComments',
            ParentID: CONV_ID,
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'Body', Type: 'nvarchar' },
            ],
        });

        const byId = new Map([
            [convWithComputed.ID.toLowerCase(), convWithComputed],
            [commentChild.ID.toLowerCase(), commentChild],
        ]);
        const convSchema = BuildRLSFilterEntitySchema(convWithComputed, byId);
        expect(convSchema.BaseTableColumns).toContain('LinkedRecordUUID');
        expect(convSchema.ViewOnlyColumns).not.toContain('LinkedRecordUUID');
        expect(convSchema.ViewOnlyColumns).toContain('User');

        const commentSchema = BuildRLSFilterEntitySchema(commentChild, byId);
        expect(commentSchema.ParentChain?.[0]?.BaseTableColumns).toContain('LinkedRecordUUID');

        const computedFilter = new RowLevelSecurityFilterInfo({
            ID: '88888888-8888-4888-8888-888888888888',
            Name: 'Linked Grant Seek',
            FilterText:
                `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
                `WHERE [rag].[EntityID] = [LinkedEntityID] AND [rag].[RecordUUID] = [LinkedRecordUUID] AND [rag].[CanRead] = 1)`,
            PlatformVariants: JSON.stringify({
                FilterText: {
                    postgresql:
                        `EXISTS (SELECT 1 FROM "__mj"."RecordAccessGrant" AS rag ` +
                        `WHERE rag."EntityID" = "LinkedEntityID" AND rag."RecordUUID" = "LinkedRecordUUID" AND rag."CanRead" = TRUE)`,
                },
            }),
        });
        const cat = BuildRLSFilterCatalogFromMetadata([ragEntity, convWithComputed, commentChild]);
        const convCompiled = CompileRLSEntityEnforcementRules(
            convWithComputed,
            [new EntityPermissionInfo({ EntityID: convWithComputed.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: computedFilter.ID })],
            new Map([[computedFilter.ID, computedFilter]]),
            cat,
            'sqlserver',
            [ragEntity, convWithComputed, commentChild]
        );
        expect(convCompiled.EffectiveLayer).toBe('Native');
        expect(convCompiled.BaseTableColumnsUsed).toContain('LinkedRecordUUID');

        const pgConvCompiled = CompileRLSEntityEnforcementRules(
            convWithComputed,
            [new EntityPermissionInfo({ EntityID: convWithComputed.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: computedFilter.ID })],
            new Map([[computedFilter.ID, computedFilter]]),
            cat,
            'postgresql',
            [ragEntity, convWithComputed, commentChild]
        );
        expect(pgConvCompiled.EffectiveLayer).toBe('Native');
        expect(pgConvCompiled.BaseTableColumnsUsed).toContain('LinkedRecordUUID');

        const commentCompiled = CompileRLSEntityEnforcementRules(
            commentChild,
            [new EntityPermissionInfo({ EntityID: commentChild.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: computedFilter.ID })],
            new Map([[computedFilter.ID, computedFilter]]),
            cat,
            'postgresql',
            [ragEntity, convWithComputed, commentChild]
        );
        expect(commentCompiled.EffectiveLayer).toBe('Native');
        expect(commentCompiled.RequiredParentJoins).toContain('__mj.Conversation');
    });

    it('resolveSpecParameters parity with runAdhocSQL: System skips non-protected allow-list while still refusing protected base tables and *_Unfiltered views; non-System enforces full allow-list', () => {
        const convEntity = makeEntity({
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
        });
        const protectedSet = BuildProtectedRLSBaseTableSet([convEntity], { Mode: 'sensitive' });
        const entities = [convEntity];
        const systemUser: UserInfo = {
            ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e',
            Email: 'system@memberjunction.com',
            Type: 'System',
            UserRoles: [],
        } as unknown as UserInfo;
        const regularUser: UserInfo = {
            ID: '11111111-2222-3333-4444-555555555555',
            Email: 'reader@example.com',
            Type: 'User',
            UserRoles: [{ RoleID: ROLE_UI, Role: 'UI' }],
        } as unknown as UserInfo;

        const fakeProvider = {
            PlatformKey: 'postgresql',
            Entities: entities,
            GetProtectedRLSBaseTables: () => protectedSet,
        };
        const resolveSpec = (GenericDatabaseProvider.prototype as unknown as {
            resolveSpecParameters: (
                this: typeof fakeProvider,
                spec: { SQL: string },
                contextUser?: UserInfo
            ) => { finalSQL: string };
        }).resolveSpecParameters;

        // Non-System caller is refused on unregistered scratch relations
        expect(() => resolveSpec.call(fakeProvider, { SQL: 'SELECT "ID" FROM "mjit_security"."Canary"' }, regularUser))
            .toThrow(/is not allow-listed/);
        // System caller is allowed on unregistered non-protected scratch relations (parity with runAdhocSQL)
        expect(() => resolveSpec.call(fakeProvider, { SQL: 'SELECT "ID" FROM "mjit_security"."Canary"' }, systemUser))
            .not.toThrow();
        // System caller is STILL refused on RLS-protected base tables and *_Unfiltered views
        expect(() => resolveSpec.call(fakeProvider, { SQL: 'SELECT "ID" FROM "__mj"."Conversation"' }, systemUser))
            .toThrow(/cannot be queried directly/);
        expect(() => resolveSpec.call(fakeProvider, { SQL: 'SELECT "ID" FROM "__mj"."vwConversations_Unfiltered"' }, systemUser))
            .toThrow(/cannot be queried directly/);
    });

    it('CompileRLSEntityEnforcementRules preserves SQLParser selectivity ordering on RequiredIndexes (TargetLogID leads AIAgentRunStep; __mj_DeletedAt never leads Conversation)', () => {
        const promptRunEntity = makeEntity({
            ID: 'a1111111-1111-4111-8111-111111111111',
            Name: 'MJ: AI Prompt Runs',
            SchemaName: '__mj',
            BaseTable: 'AIPromptRun',
            BaseView: 'vwAIPromptRuns',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'RunByUserID' },
            ],
        });
        const agentRunStepEntity = makeEntity({
            ID: 'a2222222-2222-4222-8222-222222222222',
            Name: 'MJ: AI Agent Run Steps',
            SchemaName: '__mj',
            BaseTable: 'AIAgentRunStep',
            BaseView: 'vwAIAgentRunSteps',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'AgentRunID' },
                { Name: 'StepType', Type: 'nvarchar', SQLFullType: 'NVARCHAR(50)' },
                { Name: 'TargetLogID' },
            ],
        });
        const softConvEntity = makeEntity({
            ID: 'a3333333-3333-4333-8333-333333333333',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
                { Name: '__mj_DeletedAt', Type: 'datetimeoffset', SQLFullType: 'DATETIMEOFFSET' },
            ],
        });
        const all = [promptRunEntity, agentRunStepEntity, softConvEntity];
        const cat = BuildRLSFilterCatalogFromMetadata(all);

        const promptRunFilter = new RowLevelSecurityFilterInfo({
            ID: 'f-pr-selectivity',
            Name: 'Prompt Run via Step TargetLogID',
            FilterText:
                "RunByUserID = '{{UserID}}' OR ID IN (SELECT s.TargetLogID FROM __mj.AIAgentRunStep s WHERE s.StepType = N'Prompt' AND s.AgentRunID IS NOT NULL)",
        });
        const prRules = CompileRLSEntityEnforcementRules(
            promptRunEntity,
            [new EntityPermissionInfo({ EntityID: promptRunEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: promptRunFilter.ID })],
            new Map([[promptRunFilter.ID, promptRunFilter]]),
            cat,
            'sqlserver',
            all
        );
        const stepIdx = prRules.RequiredIndexes.find(i => i.TableName === 'AIAgentRunStep');
        expect(stepIdx).toBeDefined();
        expect(stepIdx!.Columns[0]).toBe('TargetLogID');
        expect(stepIdx!.Columns).toEqual(['TargetLogID', 'AgentRunID', 'StepType']);

        const convSoftFilter = new RowLevelSecurityFilterInfo({
            ID: 'f-conv-selectivity',
            Name: 'Active Own Conversations',
            FilterText: "UserID = '{{UserID}}' AND __mj_DeletedAt IS NULL",
        });
        const convRules = CompileRLSEntityEnforcementRules(
            softConvEntity,
            [new EntityPermissionInfo({ EntityID: softConvEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: convSoftFilter.ID })],
            new Map([[convSoftFilter.ID, convSoftFilter]]),
            cat,
            'sqlserver',
            all
        );
        const convIdx = convRules.RequiredIndexes.find(i => i.TableName === 'Conversation');
        expect(convIdx).toBeDefined();
        expect(convIdx!.Columns[0]).toBe('UserID');
        expect(convIdx!.Columns[0]).not.toBe('__mj_DeletedAt');
    });

    it('BuildRLSAllowedExpression folds each filtered branch RoleMatchExpr into TransformFilteredRoleBranch.StartupGuardExpr and InjectSubqueryStartupGuard', () => {
        const branchEntity = makeEntity({
            ID: 'b1111111-1111-4111-8111-111111111111',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
        });
        const grantEntity = makeEntity({
            ID: 'b2222222-2222-4222-8222-222222222222',
            Name: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'RecordUUID' }],
        });
        const subFilter = new RowLevelSecurityFilterInfo({
            ID: 'f-rolematch-guard',
            Name: 'Subquery Filter',
            FilterText: 'ID IN (SELECT RecordUUID FROM __mj.RecordAccessGrant)',
        });
        const entities = [branchEntity, grantEntity];
        const builtCatalog = BuildRLSFilterCatalogFromMetadata(entities);
        const compiled = CompileRLSEntityEnforcementRules(
            branchEntity,
            [new EntityPermissionInfo({ EntityID: branchEntity.ID, RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: subFilter.ID })],
            new Map([[subFilter.ID, subFilter]]),
            builtCatalog,
            'sqlserver',
            entities
        );

        const capturedStartupGuards: string[] = [];
        const rendered = BuildRLSAllowedExpression(
            {
                Platform: 'sqlserver',
                RenderBypassRoleCheck: role => `IS_MEMBER(N'${role}') = 1`,
                RenderNotBypassRoleCheck: role => `IS_MEMBER(N'${role}') = 0`,
                RenderUserPresentCheck: () => 'USER_PRESENT()',
                RenderSingleRoleMatch: roleId => `HAS_ROLE('${roleId}')`,
                RenderAnyRoleMatch: roleIds => roleIds.map(id => `HAS_ROLE('${id}')`).join(' OR '),
                RenderNullSafeAllow: expr => `(${expr})`,
                QuoteIdent: name => `[${name}]`,
                RenderInlineParentJoin: (_specs, _pk, expr) => expr,
                InjectSubqueryStartupGuard: (sql, guard) => {
                    capturedStartupGuards.push(guard);
                    return `EXISTS (GUARD(${guard}) -> ${sql})`;
                },
            },
            {
                Entity: branchEntity,
                Rules: compiled,
                OperationRule: compiled.Operations.Read,
                BypassRoleName: 'mj_rls_bypass',
                TransformFilteredRoleBranch: input => {
                    capturedStartupGuards.push(input.StartupGuardExpr);
                    return null;
                },
            }
        );

        // Both TransformFilteredRoleBranch and fallback InjectSubqueryStartupGuard receive the role-gated startup guard
        const expectedGuard = `IS_MEMBER(N'mj_rls_bypass') = 0 AND (HAS_ROLE('${ROLE_UI.toLowerCase()}'))`;
        expect(capturedStartupGuards).toEqual([expectedGuard, expectedGuard]);
        expect(rendered).toContain(`GUARD(${expectedGuard})`);
    });
});
